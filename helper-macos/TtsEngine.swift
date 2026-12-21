import AVFoundation
import Darwin
import Foundation

// MARK: - C String Arena

private final class CStringArena {
    private var pointers: [UnsafeMutablePointer<CChar>] = []

    func alloc(_ string: String) -> UnsafePointer<CChar> {
        if let dup = strdup(string) {
            pointers.append(dup)
            return UnsafePointer(dup)
        }
        let empty = UnsafeMutablePointer<CChar>.allocate(capacity: 1)
        empty.initialize(to: 0)
        pointers.append(empty)
        return UnsafePointer(empty)
    }

    func freeAll() {
        for ptr in pointers {
            free(ptr)
        }
        pointers.removeAll(keepingCapacity: false)
    }

    deinit {
        freeAll()
    }
}

// MARK: - Cancellation Context for @convention(c) Callback

private final class ProgressCancelContext {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }

    func isCancelled() -> Bool {
        lock.lock()
        let val = cancelled
        lock.unlock()
        return val
    }
}

// MARK: - Sherpa-ONNX Backend

final class SherpaTtsBackend {
    var onStateChanged: ((_ state: String, _ message: String, _ target: String) -> Void)?
    var onStatusChanged: ((_ info: SherpaStatusInfo) -> Void)?

    private static let requiredSymbols: [String] = [
        "SherpaOnnxCreateOfflineTts",
        "SherpaOnnxDestroyOfflineTts",
        "SherpaOnnxOfflineTtsSampleRate",
        "SherpaOnnxOfflineTtsNumSpeakers",
        "SherpaOnnxOfflineTtsGenerateWithProgressCallbackWithArg",
        "SherpaOnnxDestroyOfflineTtsGeneratedAudio"
    ]
    private static let optionalGenerateSymbol = "SherpaOnnxOfflineTtsGenerate"

    private let configLock = NSLock()
    private let engineLock = NSLock()
    private let playbackLock = NSLock()
    private let timerQueue = DispatchQueue(label: "sa.sherpa.idle")
    private let unloadQueue = DispatchQueue(label: "sa.sherpa.unload")
    private let speakQueue = DispatchQueue(label: "sa.sherpa.worker", qos: .userInitiated)
    private var idleTimer: DispatchSourceTimer?

    private var spec = SherpaTtsSpec()
    private var ortHandle: UnsafeMutableRawPointer?
    private var dylibHandle: UnsafeMutableRawPointer?
    private var loadedDylibPath: String = ""

    private var fnCreate: CreateOfflineTtsFn?
    private var fnDestroy: DestroyOfflineTtsFn?
    private var fnSampleRate: OfflineTtsSampleRateFn?
    private var fnNumSpeakers: OfflineTtsNumSpeakersFn?
    private var fnGenerateWithProgress: OfflineTtsGenerateWithProgressCallbackWithArgFn?
    private var fnGenerateLegacy: OfflineTtsGenerateFn?
    private var fnDestroyAudio: DestroyOfflineTtsGeneratedAudioFn?

    private var ttsHandle: OpaquePointer?
    private var loadedModelKey: String = ""
    private var loadedFlag: Bool = false
    private var loadedNumSpeakers: Int = 0
    private var loadedSampleRate: Int = 0
    private var lastError: String = ""
    private var lastUsedDate: Date = .distantPast
    private var unloadQueued: Bool = false
    private var disposed: Bool = false

    private var generationId: Int64 = 0
    private var activeCancelCtx: ProgressCancelContext?
    private var activeEngine: AVAudioEngine?
    private var activePlayer: AVAudioPlayerNode?
    private var activeDrainSemaphore: DispatchSemaphore?
    private var activeTarget: String = ""
    private var isSpeaking: Bool = false

    init() {
        let timer = DispatchSource.makeTimerSource(queue: timerQueue)
        timer.schedule(deadline: .now() + 30, repeating: 30, leeway: .seconds(2))
        timer.setEventHandler { [weak self] in
            self?.onIdleTick()
        }
        idleTimer = timer
        timer.resume()
    }

    deinit {
        dispose()
    }

    var isConfiguredAndRunnable: Bool {
        configLock.lock()
        defer { configLock.unlock() }
        return !disposed && spec.isRunnable
    }

    func getStatusSnapshot() -> SherpaStatusInfo {
        configLock.lock()
        let snapSpec = spec
        let isDisposed = disposed
        configLock.unlock()

        playbackLock.lock()
        let loaded = loadedFlag
        let speakers = loadedNumSpeakers
        let sr = loadedSampleRate
        let err = lastError
        playbackLock.unlock()

        return SherpaStatusInfo(
            ready: !isDisposed && snapSpec.isRunnable,
            loaded: loaded,
            modelId: snapSpec.modelId,
            numSpeakers: speakers,
            sampleRate: sr,
            error: err
        )
    }

    func configure(_ nextSpec: SherpaTtsSpec) {
        var shouldUnload = false
        configLock.lock()
        let prevKey = spec.computeCacheKey()
        let nextKey = nextSpec.computeCacheKey()
        spec = nextSpec
        if !nextSpec.isRunnable || prevKey != nextKey {
            shouldUnload = true
        }
        configLock.unlock()

        playbackLock.lock()
        lastError = ""
        playbackLock.unlock()

        if shouldUnload {
            stopInternal(emitIdle: true)
            queueBackgroundUnload()
        }
        emitStatus()
    }

    func unloadModel() {
        stopInternal(emitIdle: true)
        queueBackgroundUnload()
    }

    func stopSilent() {
        stopInternal(emitIdle: false)
    }

    func dispose() {
        configLock.lock()
        if disposed {
            configLock.unlock()
            return
        }
        disposed = true
        configLock.unlock()

        stopInternal(emitIdle: false)
        idleTimer?.cancel()
        idleTimer = nil

        if engineLock.try() {
            defer { engineLock.unlock() }
            destroyTtsHandleLocked()
            closeDylibsLocked()
        }
    }

    func speak(
        text: String,
        rate: Int,
        volume: Int,
        target: String,
        onFallback: @escaping (_ error: String) -> Void
    ) -> Bool {
        let normalizedTarget = target.isEmpty ? "selection" : target
        let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.isEmpty {
            stopInternal(emitIdle: true)
            emitState("idle", "", "")
            return true
        }

        configLock.lock()
        let activeSpec = spec
        let isDisposed = disposed
        configLock.unlock()
        if isDisposed || !activeSpec.isRunnable {
            return false
        }

        let capped = cleaned.count > 4000 ? String(cleaned.prefix(4000)) : cleaned
        let chunks = Self.splitIntoSentences(capped, maxChunkLen: 150)
        if chunks.isEmpty {
            emitState("idle", "", "")
            return true
        }

        let speed = Self.mapRateToSpeed(rate)
        let clampedVol = HelperUtils.clamp(volume, min: 0, max: 100)

        stopInternal(emitIdle: false)

        let cancelCtx = ProgressCancelContext()
        let myGen: Int64
        playbackLock.lock()
        generationId += 1
        myGen = generationId
        activeCancelCtx = cancelCtx
        activeTarget = normalizedTarget
        isSpeaking = true
        playbackLock.unlock()

        emitState("speaking", "", normalizedTarget)

        speakQueue.async { [weak self] in
            self?.runSpeakPipeline(
                gen: myGen,
                spec: activeSpec,
                chunks: chunks,
                speed: speed,
                volume: clampedVol,
                target: normalizedTarget,
                cancelCtx: cancelCtx,
                onFallback: onFallback
            )
        }
        return true
    }

    static func testDlopen(runtimeDir: String) -> (ok: Bool, symbols: [String], error: String) {
        let trimmed = runtimeDir.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return (false, [], "runtimeDir is empty")
        }
        let dylibPath = (trimmed as NSString).appendingPathComponent("libsherpa-onnx-c-api.dylib")
        guard FileManager.default.fileExists(atPath: dylibPath) else {
            return (false, [], "Missing libsherpa-onnx-c-api.dylib at \(dylibPath)")
        }

        var localOrt: UnsafeMutableRawPointer?
        let ortPath = (trimmed as NSString).appendingPathComponent("libonnxruntime.dylib")
        if FileManager.default.fileExists(atPath: ortPath) {
            localOrt = dlopen(ortPath, RTLD_NOW | RTLD_LOCAL)
        }

        guard let handle = dlopen(dylibPath, RTLD_NOW | RTLD_LOCAL) else {
            let errCStr = dlerror()
            let errMsg = errCStr.map { String(cString: $0) } ?? "unknown dlopen error"
            if let localOrt = localOrt {
                dlclose(localOrt)
            }
            return (false, [], "dlopen failed for libsherpa-onnx-c-api.dylib: \(errMsg)")
        }

        var found: [String] = []
        var missing: [String] = []
        for sym in requiredSymbols {
            if dlsym(handle, sym) != nil {
                found.append(sym)
            } else {
                missing.append(sym)
            }
        }
        if dlsym(handle, optionalGenerateSymbol) != nil {
            found.append(optionalGenerateSymbol)
        }

        dlclose(handle)
        if let localOrt = localOrt {
            dlclose(localOrt)
        }

        if !missing.isEmpty {
            return (false, found, "Missing required Sherpa-ONNX symbols: \(missing.joined(separator: ", "))")
        }
        return (true, found, "")
    }

    // MARK: - Internal Pipeline

    private func queueBackgroundUnload() {
        configLock.lock()
        if unloadQueued {
            configLock.unlock()
            return
        }
        unloadQueued = true
        configLock.unlock()

        unloadQueue.async { [weak self] in
            guard let self = self else { return }
            while true {
                self.configLock.lock()
                self.unloadQueued = false
                self.configLock.unlock()

                self.engineLock.lock()
                self.destroyTtsHandleLocked()
                self.engineLock.unlock()
                self.emitStatus()

                self.configLock.lock()
                let again = self.unloadQueued
                self.configLock.unlock()
                if !again { break }
            }
        }
    }

    private func stopInternal(emitIdle: Bool) {
        var cancelCtx: ProgressCancelContext?
        var player: AVAudioPlayerNode?
        var engine: AVAudioEngine?
        var drainSem: DispatchSemaphore?
        var prevTarget = ""
        var wasSpeaking = false

        playbackLock.lock()
        generationId += 1
        cancelCtx = activeCancelCtx
        activeCancelCtx = nil
        player = activePlayer
        activePlayer = nil
        engine = activeEngine
        activeEngine = nil
        drainSem = activeDrainSemaphore
        activeDrainSemaphore = nil
        prevTarget = activeTarget
        activeTarget = ""
        wasSpeaking = isSpeaking
        isSpeaking = false
        playbackLock.unlock()

        cancelCtx?.cancel()
        drainSem?.signal()
        player?.stop()
        engine?.stop()

        if emitIdle && wasSpeaking {
            emitState("idle", "", prevTarget)
        }
    }

    private func isCurrentGen(_ myGen: Int64) -> Bool {
        playbackLock.lock()
        let ok = (generationId == myGen)
        playbackLock.unlock()
        return ok
    }

    private func runSpeakPipeline(
        gen myGen: Int64,
        spec activeSpec: SherpaTtsSpec,
        chunks: [String],
        speed: Float,
        volume: Int,
        target: String,
        cancelCtx: ProgressCancelContext,
        onFallback: @escaping (_ error: String) -> Void
    ) {
        var anyAudioQueued = false
        var fatalError = ""
        var audioEngine: AVAudioEngine?
        var playerNode: AVAudioPlayerNode?
        var currentSampleRate = 0

        let pendingLock = NSLock()
        var pendingBuffers = 0
        let queueSem = DispatchSemaphore(value: 0)
        let drainSem = DispatchSemaphore(value: 0)

        playbackLock.lock()
        if generationId == myGen {
            activeDrainSemaphore = drainSem
        }
        playbackLock.unlock()

        defer {
            playerNode?.stop()
            audioEngine?.stop()

            var wasCurrent = false
            playbackLock.lock()
            if generationId == myGen {
                wasCurrent = true
                activeCancelCtx = nil
                activePlayer = nil
                activeEngine = nil
                activeDrainSemaphore = nil
                activeTarget = ""
                isSpeaking = false
            }
            playbackLock.unlock()

            if wasCurrent {
                if !fatalError.isEmpty {
                    playbackLock.lock()
                    lastError = fatalError
                    playbackLock.unlock()
                    emitStatus()
                    if !anyAudioQueued {
                        onFallback(fatalError)
                    } else {
                        emitState("error", fatalError, target)
                    }
                } else {
                    emitState("idle", "", target)
                }
            }
        }

        if cancelCtx.isCancelled() || !isCurrentGen(myGen) { return }

        var numSpeakers = 1
        var loadErr = ""
        if !ensureModelLoaded(activeSpec, numSpeakers: &numSpeakers, error: &loadErr) {
            fatalError = loadErr
            return
        }
        if cancelCtx.isCancelled() || !isCurrentGen(myGen) { return }

        for sentence in chunks {
            if cancelCtx.isCancelled() || !isCurrentGen(myGen) { break }
            let sid = Self.resolveSpeakerId(spec: activeSpec, sentence: sentence, numSpeakers: numSpeakers)

            var samples: [Float] = []
            var sr = 0
            var genErr = ""
            guard synthesizeSentence(
                sentence,
                sid: sid,
                speed: speed,
                cancelCtx: cancelCtx,
                samples: &samples,
                sampleRate: &sr,
                error: &genErr
            ) else {
                if !cancelCtx.isCancelled() && !genErr.isEmpty {
                    fatalError = genErr
                }
                break
            }

            if cancelCtx.isCancelled() || !isCurrentGen(myGen) { break }
            if samples.isEmpty || sr <= 0 { continue }

            // Initialize or reconfigure AVAudioEngine if sample rate changed
            if audioEngine == nil || playerNode == nil || currentSampleRate != sr {
                playerNode?.stop()
                audioEngine?.stop()
                guard let fmt = AVAudioFormat(standardFormatWithSampleRate: Double(sr), channels: 1) else {
                    fatalError = "无法创建音频格式 (\(sr) Hz)"
                    break
                }
                let engine = AVAudioEngine()
                let player = AVAudioPlayerNode()
                engine.attach(player)
                engine.connect(player, to: engine.mainMixerNode, format: fmt)
                player.volume = Float(volume) / 100.0
                do {
                    try engine.start()
                    player.play()
                } catch {
                    fatalError = "无法启动音频输出设备：\(error.localizedDescription)"
                    break
                }
                audioEngine = engine
                playerNode = player
                currentSampleRate = sr

                playbackLock.lock()
                if generationId != myGen || cancelCtx.isCancelled() {
                    playbackLock.unlock()
                    player.stop()
                    engine.stop()
                    break
                }
                activeEngine = engine
                activePlayer = player
                playbackLock.unlock()
            }

            guard let engine = audioEngine,
                  let player = playerNode,
                  let fmt = AVAudioFormat(standardFormatWithSampleRate: Double(sr), channels: 1),
                  let buffer = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(samples.count)),
                  let channelPtr = buffer.floatChannelData?[0] else {
                continue
            }

            if !engine.isRunning {
                do {
                    try engine.start()
                    player.play()
                } catch {
                    fatalError = "音频输出设备中断：\(error.localizedDescription)"
                    break
                }
            }

            samples.withUnsafeBufferPointer { src in
                if let base = src.baseAddress {
                    memcpy(channelPtr, base, src.count * MemoryLayout<Float>.size)
                }
            }
            buffer.frameLength = AVAudioFrameCount(samples.count)

            // Backpressure: allow at most 3 queued buffers so cancellation and memory stay tight
            while !cancelCtx.isCancelled() && isCurrentGen(myGen) {
                pendingLock.lock()
                let count = pendingBuffers
                pendingLock.unlock()
                if count < 3 { break }
                _ = queueSem.wait(timeout: .now() + 0.05)
            }
            if cancelCtx.isCancelled() || !isCurrentGen(myGen) { break }

            pendingLock.lock()
            pendingBuffers += 1
            pendingLock.unlock()

            anyAudioQueued = true
            player.scheduleBuffer(buffer) {
                pendingLock.lock()
                pendingBuffers = max(0, pendingBuffers - 1)
                let isEmpty = (pendingBuffers == 0)
                pendingLock.unlock()
                queueSem.signal()
                if isEmpty {
                    drainSem.signal()
                }
            }
        }

        // Wait for scheduled buffers to finish draining unless cancelled
        if anyAudioQueued && fatalError.isEmpty && !cancelCtx.isCancelled() && isCurrentGen(myGen) {
            while !cancelCtx.isCancelled() && isCurrentGen(myGen) {
                pendingLock.lock()
                let remaining = pendingBuffers
                pendingLock.unlock()
                if remaining == 0 { break }
                _ = drainSem.wait(timeout: .now() + 0.1)
            }
        }
    }

    private func ensureModelLoaded(
        _ activeSpec: SherpaTtsSpec,
        numSpeakers: inout Int,
        error: inout String
    ) -> Bool {
        numSpeakers = 1
        error = ""

        engineLock.lock()
        configLock.lock()
        let isDisposed = disposed
        configLock.unlock()

        if isDisposed {
            engineLock.unlock()
            error = "Sherpa TTS 已释放"
            return false
        }

        let cacheKey = activeSpec.computeCacheKey()
        if ttsHandle != nil && loadedModelKey == cacheKey {
            playbackLock.lock()
            lastUsedDate = Date()
            numSpeakers = max(1, loadedNumSpeakers)
            playbackLock.unlock()
            engineLock.unlock()
            return true
        }

        destroyTtsHandleLocked()

        var dylibErr = ""
        if !ensureDylibLoadedLocked(runtimeDir: activeSpec.runtimeDir, error: &dylibErr) {
            engineLock.unlock()
            playbackLock.lock()
            lastError = dylibErr
            playbackLock.unlock()
            error = dylibErr
            return false
        }

        var createErr = ""
        guard let handle = createNativeTtsLocked(activeSpec, error: &createErr) else {
            engineLock.unlock()
            let msg = createErr.isEmpty ? "Sherpa-ONNX 模型初始化失败（请检查模型文件是否完整）" : createErr
            playbackLock.lock()
            lastError = msg
            playbackLock.unlock()
            error = msg
            return false
        }

        // Verify spec did not change during load
        configLock.lock()
        let liveKey = spec.isRunnable ? spec.computeCacheKey() : ""
        configLock.unlock()
        if liveKey != cacheKey {
            fnDestroy?(handle)
            engineLock.unlock()
            error = "模型配置已变更"
            return false
        }

        let sr = Int(fnSampleRate?(handle) ?? 24000)
        let speakers = max(1, Int(fnNumSpeakers?(handle) ?? 1))

        ttsHandle = handle
        loadedModelKey = cacheKey
        engineLock.unlock()

        playbackLock.lock()
        loadedFlag = true
        loadedSampleRate = sr
        loadedNumSpeakers = speakers
        lastUsedDate = Date()
        lastError = ""
        playbackLock.unlock()

        numSpeakers = speakers
        emitStatus()
        return true
    }

    private func ensureDylibLoadedLocked(runtimeDir: String, error: inout String) -> Bool {
        error = ""
        let dylibPath = (runtimeDir as NSString).appendingPathComponent("libsherpa-onnx-c-api.dylib")
        guard FileManager.default.fileExists(atPath: dylibPath) else {
            error = "未找到 Sherpa-ONNX 运行时 dylib：\(dylibPath)"
            return false
        }
        if dylibHandle != nil && loadedDylibPath == dylibPath {
            return true
        }

        destroyTtsHandleLocked()
        closeDylibsLocked()

        let ortPath = (runtimeDir as NSString).appendingPathComponent("libonnxruntime.dylib")
        if FileManager.default.fileExists(atPath: ortPath) {
            ortHandle = dlopen(ortPath, RTLD_NOW | RTLD_LOCAL)
        }

        guard let handle = dlopen(dylibPath, RTLD_NOW | RTLD_LOCAL) else {
            let errCStr = dlerror()
            let errMsg = errCStr.map { String(cString: $0) } ?? "unknown error"
            closeDylibsLocked()
            error = "加载 libsherpa-onnx-c-api.dylib 失败：\(errMsg)"
            return false
        }

        guard let symCreate = dlsym(handle, "SherpaOnnxCreateOfflineTts"),
              let symDestroy = dlsym(handle, "SherpaOnnxDestroyOfflineTts"),
              let symSampleRate = dlsym(handle, "SherpaOnnxOfflineTtsSampleRate"),
              let symNumSpeakers = dlsym(handle, "SherpaOnnxOfflineTtsNumSpeakers"),
              let symGenProgress = dlsym(handle, "SherpaOnnxOfflineTtsGenerateWithProgressCallbackWithArg"),
              let symDestroyAudio = dlsym(handle, "SherpaOnnxDestroyOfflineTtsGeneratedAudio") else {
            dlclose(handle)
            closeDylibsLocked()
            error = "libsherpa-onnx-c-api.dylib 缺少必需的导出符号"
            return false
        }

        fnCreate = unsafeBitCast(symCreate, to: CreateOfflineTtsFn.self)
        fnDestroy = unsafeBitCast(symDestroy, to: DestroyOfflineTtsFn.self)
        fnSampleRate = unsafeBitCast(symSampleRate, to: OfflineTtsSampleRateFn.self)
        fnNumSpeakers = unsafeBitCast(symNumSpeakers, to: OfflineTtsNumSpeakersFn.self)
        fnGenerateWithProgress = unsafeBitCast(symGenProgress, to: OfflineTtsGenerateWithProgressCallbackWithArgFn.self)
        fnDestroyAudio = unsafeBitCast(symDestroyAudio, to: DestroyOfflineTtsGeneratedAudioFn.self)
        if let symLegacy = dlsym(handle, Self.optionalGenerateSymbol) {
            fnGenerateLegacy = unsafeBitCast(symLegacy, to: OfflineTtsGenerateFn.self)
        } else {
            fnGenerateLegacy = nil
        }

        dylibHandle = handle
        loadedDylibPath = dylibPath
        return true
    }

    private func createNativeTtsLocked(_ activeSpec: SherpaTtsSpec, error: inout String) -> OpaquePointer? {
        error = ""
        guard let fnCreate = fnCreate else {
            error = "SherpaOnnxCreateOfflineTts 未绑定"
            return nil
        }

        let arena = CStringArena()
        defer { arena.freeAll() }

        let empty = arena.alloc("")
        let vits = SherpaOnnxOfflineTtsVitsModelConfig(
            model: empty,
            lexicon: empty,
            tokens: empty,
            data_dir: empty,
            noise_scale: 0.667,
            noise_scale_w: 0.8,
            length_scale: 1.0,
            dict_dir: empty
        )
        let matcha = SherpaOnnxOfflineTtsMatchaModelConfig(
            acoustic_model: empty,
            vocoder: empty,
            lexicon: empty,
            tokens: empty,
            data_dir: empty,
            noise_scale: 0.667,
            length_scale: 1.0,
            dict_dir: empty
        )
        let kokoro = SherpaOnnxOfflineTtsKokoroModelConfig(
            model: empty,
            voices: empty,
            tokens: empty,
            data_dir: empty,
            length_scale: 1.0,
            dict_dir: empty,
            lexicon: empty,
            lang: empty
        )
        let kitten = SherpaOnnxOfflineTtsKittenModelConfig(
            model: empty,
            voices: empty,
            tokens: empty,
            data_dir: empty,
            length_scale: 1.0
        )
        let zipvoice = SherpaOnnxOfflineTtsZipvoiceModelConfig(
            tokens: empty,
            encoder: empty,
            decoder: empty,
            vocoder: empty,
            data_dir: empty,
            lexicon: empty,
            feat_scale: 0.1,
            t_shift: 0.5,
            target_rms: 0.1,
            guidance_scale: 1.0
        )
        let pocket = SherpaOnnxOfflineTtsPocketModelConfig(
            lm_flow: empty,
            lm_main: empty,
            encoder: empty,
            decoder: empty,
            text_conditioner: empty,
            vocab_json: empty,
            token_scores_json: empty,
            voice_embedding_cache_capacity: 50
        )
        let supertonic = SherpaOnnxOfflineTtsSupertonicModelConfig(
            duration_predictor: empty,
            text_encoder: empty,
            vector_estimator: empty,
            vocoder: empty,
            tts_json: empty,
            unicode_indexer: empty,
            voice_style: empty
        )

        let threads = HelperUtils.clamp(activeSpec.threads > 0 ? activeSpec.threads : 2, min: 1, max: 16)
        var modelCfg = SherpaOnnxOfflineTtsModelConfig(
            vits: vits,
            num_threads: Int32(threads),
            debug: 0,
            provider: arena.alloc("cpu"),
            matcha: matcha,
            kokoro: kokoro,
            kitten: kitten,
            zipvoice: zipvoice,
            pocket: pocket,
            supertonic: supertonic
        )

        let family = activeSpec.family.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if family == "kokoro" {
            modelCfg.kokoro.model = arena.alloc(activeSpec.modelPath)
            modelCfg.kokoro.voices = arena.alloc(activeSpec.voicesPath)
            modelCfg.kokoro.tokens = arena.alloc(activeSpec.tokensPath)
            modelCfg.kokoro.data_dir = arena.alloc(activeSpec.dataDir)
            modelCfg.kokoro.lexicon = arena.alloc(activeSpec.lexiconPath)
        } else if family == "kitten" {
            modelCfg.kitten.model = arena.alloc(activeSpec.modelPath)
            modelCfg.kitten.voices = arena.alloc(activeSpec.voicesPath)
            modelCfg.kitten.tokens = arena.alloc(activeSpec.tokensPath)
            modelCfg.kitten.data_dir = arena.alloc(activeSpec.dataDir)
        } else if family == "matcha" {
            modelCfg.matcha.acoustic_model = arena.alloc(activeSpec.modelPath)
            modelCfg.matcha.vocoder = arena.alloc(activeSpec.vocoderPath)
            modelCfg.matcha.lexicon = arena.alloc(activeSpec.lexiconPath)
            modelCfg.matcha.tokens = arena.alloc(activeSpec.tokensPath)
            modelCfg.matcha.data_dir = arena.alloc(activeSpec.dataDir)
        } else {
            modelCfg.vits.model = arena.alloc(activeSpec.modelPath)
            modelCfg.vits.lexicon = arena.alloc(activeSpec.lexiconPath)
            modelCfg.vits.tokens = arena.alloc(activeSpec.tokensPath)
            modelCfg.vits.data_dir = arena.alloc(activeSpec.dataDir)
        }

        var cfg = SherpaOnnxOfflineTtsConfig(
            model: modelCfg,
            rule_fsts: arena.alloc(activeSpec.ruleFsts),
            max_num_sentences: 1,
            rule_fars: arena.alloc(activeSpec.ruleFars),
            silence_scale: 0.2
        )

        return withUnsafePointer(to: &cfg) { cfgPtr in
            fnCreate(cfgPtr)
        }
    }

    private func synthesizeSentence(
        _ sentence: String,
        sid: Int,
        speed: Float,
        cancelCtx: ProgressCancelContext,
        samples: inout [Float],
        sampleRate: inout Int,
        error: inout String
    ) -> Bool {
        samples = []
        sampleRate = 0
        error = ""

        engineLock.lock()
        defer { engineLock.unlock() }

        configLock.lock()
        let isDisposed = disposed
        configLock.unlock()

        guard !isDisposed, let tts = ttsHandle else {
            error = "模型已卸载"
            return false
        }
        if cancelCtx.isCancelled() {
            return false
        }

        playbackLock.lock()
        lastUsedDate = Date()
        playbackLock.unlock()

        var audioPtr: UnsafePointer<SherpaOnnxGeneratedAudio>?
        defer {
            if let audioPtr = audioPtr {
                fnDestroyAudio?(audioPtr)
            }
        }

        sentence.withCString { cText in
            if let fnProgress = fnGenerateWithProgress {
                let cb: ProgressCallbackWithArgFn = { _, _, _, arg in
                    guard let arg = arg else { return 1 }
                    let ctx = Unmanaged<ProgressCancelContext>.fromOpaque(arg).takeUnretainedValue()
                    return ctx.isCancelled() ? 0 : 1
                }
                withExtendedLifetime(cancelCtx) {
                    let arg = Unmanaged.passUnretained(cancelCtx).toOpaque()
                    audioPtr = fnProgress(tts, cText, Int32(sid), speed, cb, arg)
                }
            } else if let fnLegacy = fnGenerateLegacy {
                audioPtr = fnLegacy(tts, cText, Int32(sid), speed)
            }
        }

        guard let validPtr = audioPtr else {
            if !cancelCtx.isCancelled() {
                error = "语音合成返回空音频"
            }
            return false
        }

        let audio = validPtr.pointee
        if let rawSamples = audio.samples, audio.n > 0, audio.sample_rate > 0 {
            let count = Int(audio.n)
            samples = Array(UnsafeBufferPointer(start: rawSamples, count: count))
            sampleRate = Int(audio.sample_rate)
        } else {
            samples = []
            sampleRate = Int(audio.sample_rate)
        }

        playbackLock.lock()
        lastUsedDate = Date()
        playbackLock.unlock()
        return true
    }

    private func onIdleTick() {
        configLock.lock()
        let isDisposed = disposed
        let timeoutSec = max(10, spec.idleUnloadSec > 0 ? spec.idleUnloadSec : 300)
        configLock.unlock()

        playbackLock.lock()
        let loaded = loadedFlag
        let speaking = isSpeaking
        let lastUsed = lastUsedDate
        playbackLock.unlock()

        if isDisposed || !loaded || speaking { return }
        if Date().timeIntervalSince(lastUsed) < Double(timeoutSec) { return }

        var unloaded = false
        if engineLock.try() {
            playbackLock.lock()
            let stillSpeaking = isSpeaking
            let latestUsed = lastUsedDate
            playbackLock.unlock()
            if ttsHandle != nil && !stillSpeaking &&
               Date().timeIntervalSince(latestUsed) >= Double(timeoutSec) {
                destroyTtsHandleLocked()
                unloaded = true
            }
            engineLock.unlock()
        }

        if unloaded {
            emitStatus()
        }
    }

    private func destroyTtsHandleLocked() {
        if let tts = ttsHandle {
            fnDestroy?(tts)
            ttsHandle = nil
        }
        loadedModelKey = ""
        playbackLock.lock()
        loadedFlag = false
        loadedNumSpeakers = 0
        loadedSampleRate = 0
        playbackLock.unlock()
    }

    private func closeDylibsLocked() {
        fnCreate = nil
        fnDestroy = nil
        fnSampleRate = nil
        fnNumSpeakers = nil
        fnGenerateWithProgress = nil
        fnGenerateLegacy = nil
        fnDestroyAudio = nil
        loadedDylibPath = ""
        if let h = dylibHandle {
            dlclose(h)
            dylibHandle = nil
        }
        if let o = ortHandle {
            dlclose(o)
            ortHandle = nil
        }
    }

    private func emitState(_ state: String, _ message: String, _ target: String) {
        onStateChanged?(state, message, target)
    }

    private func emitStatus() {
        onStatusChanged?(getStatusSnapshot())
    }

    private static func resolveSpeakerId(spec: SherpaTtsSpec, sentence: String, numSpeakers: Int) -> Int {
        if numSpeakers <= 1 { return 0 }
        let chosen: Int
        if spec.speakerId >= 0 {
            chosen = spec.speakerId
        } else {
            chosen = HelperUtils.containsChineseDominant(sentence) ? spec.zhSpeakerId : spec.enSpeakerId
        }
        return HelperUtils.clamp(chosen, min: 0, max: numSpeakers - 1)
    }

    private static func mapRateToSpeed(_ rate: Int) -> Float {
        return 1.0 + Float(HelperUtils.clamp(rate, min: -5, max: 5)) * 0.1
    }

    static func splitIntoSentences(_ text: String, maxChunkLen: Int) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [] }

        let cap = max(40, maxChunkLen)
        var result: [String] = []
        var current = ""
        let chars = Array(trimmed)

        func flush() {
            let s = current.trimmingCharacters(in: .whitespacesAndNewlines)
            current = ""
            if !s.isEmpty {
                result.append(s)
            }
        }

        for i in 0..<chars.count {
            let ch = chars[i]
            if ch == "\r" { continue }
            if ch == "\n" {
                flush()
                continue
            }

            current.append(ch)
            let isHardBreak = (ch == "。" || ch == "！" || ch == "？" || ch == "!" || ch == "?" || ch == "；" || ch == ";")
            let isEnglishPeriod = (ch == "." && (i + 1 >= chars.count || chars[i + 1].isWhitespace))
            let isSoftBreak = (ch == "，" || ch == "," || ch == "、" || ch == "：" || ch == ":")

            if isHardBreak || isEnglishPeriod {
                if current.count >= 8 {
                    flush()
                }
            } else if current.count >= cap && (isSoftBreak || ch.isWhitespace) {
                flush()
            } else if current.count >= cap + 40 {
                flush()
            }
        }
        flush()
        return result
    }
}

// MARK: - Unified macOS TTS Engine

final class MacTtsEngine: NSObject, AVSpeechSynthesizerDelegate {
    var onStateChanged: ((_ state: String, _ message: String, _ target: String) -> Void)?
    var onSherpaStatusChanged: ((_ info: SherpaStatusInfo) -> Void)?

    private let synth = AVSpeechSynthesizer()
    private let sherpa = SherpaTtsBackend()
    private let lock = NSLock()
    private var voices: [VoiceDescriptor] = []
    private var currentUtterance: AVSpeechUtterance?
    private var activeTarget: String = ""
    private var speakSeq: Int64 = 0
    private var disposed: Bool = false

    override init() {
        super.init()
        synth.delegate = self
        sherpa.onStateChanged = { [weak self] state, message, target in
            self?.emitState(state, message, target)
        }
        sherpa.onStatusChanged = { [weak self] info in
            self?.onSherpaStatusChanged?(info)
        }
        refreshVoices()
    }

    deinit {
        dispose()
    }

    func getVoices() -> [VoiceDescriptor] {
        lock.lock()
        defer { lock.unlock() }
        return voices
    }

    func configureSherpa(_ spec: SherpaTtsSpec) {
        sherpa.configure(spec)
    }

    func unloadSherpa() {
        sherpa.unloadModel()
    }

    func speak(text: String, preferredVoice: String, rate: Int, volume: Int, target: String) {
        let normalizedTarget = target.isEmpty ? "selection" : target
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            stop()
            return
        }
        let cleaned = trimmed.count > 4000 ? String(trimmed.prefix(4000)) : trimmed

        lock.lock()
        speakSeq += 1
        let seq = speakSeq
        lock.unlock()

        if sherpa.isConfiguredAndRunnable {
            cancelSystemSilent()
            let started = sherpa.speak(
                text: cleaned,
                rate: rate,
                volume: volume,
                target: normalizedTarget
            ) { [weak self] _ in
                guard let self = self else { return }
                self.lock.lock()
                let matches = (self.speakSeq == seq)
                self.lock.unlock()
                if matches {
                    self.speakWithSystem(
                        cleaned: cleaned,
                        preferredVoice: preferredVoice,
                        rate: rate,
                        volume: volume,
                        target: normalizedTarget,
                        expectedSeq: seq
                    )
                }
            }
            if started { return }
        }

        sherpa.stopSilent()
        speakWithSystem(
            cleaned: cleaned,
            preferredVoice: preferredVoice,
            rate: rate,
            volume: volume,
            target: normalizedTarget,
            expectedSeq: seq
        )
    }

    func stop() {
        lock.lock()
        speakSeq += 1
        lock.unlock()

        sherpa.stopSilent()
        cancelSystemSilent()
        emitState("idle", "", "")
    }

    func dispose() {
        sherpa.dispose()
        lock.lock()
        if disposed {
            lock.unlock()
            return
        }
        disposed = true
        currentUtterance = nil
        activeTarget = ""
        lock.unlock()
        synth.stopSpeaking(at: .immediate)
    }

    // MARK: - AVSpeechSynthesizerDelegate

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        lock.lock()
        let isCurrent = (currentUtterance === utterance)
        let target = activeTarget
        lock.unlock()
        if isCurrent {
            emitState("speaking", "", target)
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        lock.lock()
        let isCurrent = (currentUtterance === utterance)
        let target = activeTarget
        if isCurrent {
            currentUtterance = nil
            activeTarget = ""
        }
        lock.unlock()
        if isCurrent {
            emitState("idle", "", target)
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        lock.lock()
        let isCurrent = (currentUtterance === utterance)
        let target = activeTarget
        if isCurrent {
            currentUtterance = nil
            activeTarget = ""
        }
        lock.unlock()
        if isCurrent {
            emitState("idle", "", target)
        }
    }

    // MARK: - Helpers

    private func speakWithSystem(
        cleaned: String,
        preferredVoice: String,
        rate: Int,
        volume: Int,
        target: String,
        expectedSeq: Int64
    ) {
        lock.lock()
        if disposed || speakSeq != expectedSeq {
            lock.unlock()
            return
        }
        currentUtterance = nil
        activeTarget = target
        let voice = resolveVoice(text: cleaned, preferredVoice: preferredVoice)
        let utterance = AVSpeechUtterance(string: cleaned)
        utterance.voice = voice
        let clampedRate = HelperUtils.clamp(rate, min: -10, max: 10)
        let rawRate = AVSpeechUtteranceDefaultSpeechRate + Float(clampedRate) * 0.03
        utterance.rate = min(max(rawRate, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
        utterance.volume = Float(HelperUtils.clamp(volume, min: 0, max: 100)) / 100.0
        currentUtterance = utterance
        lock.unlock()

        synth.stopSpeaking(at: .immediate)
        synth.speak(utterance)
    }

    private func cancelSystemSilent() {
        lock.lock()
        if disposed {
            lock.unlock()
            return
        }
        currentUtterance = nil
        activeTarget = ""
        lock.unlock()
        synth.stopSpeaking(at: .immediate)
    }

    private func refreshVoices() {
        let allVoices = AVSpeechSynthesisVoice.speechVoices()
        var list: [VoiceDescriptor] = []
        list.reserveCapacity(allVoices.count)
        for v in allVoices {
            let genderStr: String
            switch v.gender {
            case .male:
                genderStr = "Male"
            case .female:
                genderStr = "Female"
            case .unspecified:
                genderStr = "Unspecified"
            @unknown default:
                genderStr = "Unspecified"
            }
            list.append(VoiceDescriptor(name: v.name, culture: v.language, gender: genderStr))
        }
        lock.lock()
        voices = list
        lock.unlock()
    }

    private func resolveVoice(text: String, preferredVoice: String) -> AVSpeechSynthesisVoice? {
        let all = AVSpeechSynthesisVoice.speechVoices()
        let trimmedPref = preferredVoice.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedPref.isEmpty && trimmedPref.caseInsensitiveCompare("auto") != .orderedSame {
            if let match = all.first(where: {
                $0.name.caseInsensitiveCompare(trimmedPref) == .orderedSame ||
                $0.identifier.caseInsensitiveCompare(trimmedPref) == .orderedSame
            }) {
                return match
            }
        }
        let targetPrefix = HelperUtils.containsChineseDominant(text) ? "zh" : "en"
        if let langMatch = all.first(where: { $0.language.lowercased().hasPrefix(targetPrefix) }) {
            return langMatch
        }
        return AVSpeechSynthesisVoice(language: targetPrefix == "zh" ? "zh-CN" : "en-US") ?? all.first
    }

    private func emitState(_ state: String, _ message: String, _ target: String) {
        onStateChanged?(state, message, target)
    }
}

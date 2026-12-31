import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Darwin
import Foundation

// MARK: - Screenshot Session

private final class ScreenshotSession {
    var tokenId: String
    var anchorCgRect: CGRect
    let sourceImage: CGImage
    var engine: String // "local_ocr" | "vision_llm"
    var ocrText: String = ""
    let blacklistedForVision: Bool
    let width: Int
    let height: Int
    var generation: Int
    var disposed: Bool = false

    init(
        tokenId: String,
        anchorCgRect: CGRect,
        sourceImage: CGImage,
        engine: String,
        blacklistedForVision: Bool,
        generation: Int = 1
    ) {
        self.tokenId = tokenId
        self.anchorCgRect = anchorCgRect
        self.sourceImage = sourceImage
        self.engine = engine
        self.blacklistedForVision = blacklistedForVision
        self.width = sourceImage.width
        self.height = sourceImage.height
        self.generation = generation
    }
}

private struct PendingObsidianProbe {
    let probeId: String
    let pid: pid_t
    let trigger: String
    let upCgPt: CGPoint
    let selectAllSeq: Int
    let createdAt: Date
}

private struct PendingGesture {
    let downCgPt: CGPoint
    let upCgPt: CGPoint
    let trigger: String // "drag" | "dblclick" | "select_all"
    let downPid: pid_t

    init(downCgPt: CGPoint, upCgPt: CGPoint, trigger: String, downPid: pid_t = 0) {
        self.downCgPt = downCgPt
        self.upCgPt = upCgPt
        self.trigger = trigger
        self.downPid = downPid
    }
}

private final class PendingDeltaBatch {
    let token: String
    var text: String

    init(token: String, text: String) {
        self.token = token
        self.text = text
    }
}

// MARK: - Helper Controller

final class HelperController {
    private static let maxLineBytes = 8 * 1024 * 1024
    private static let obsidianGestureDedupSec: TimeInterval = 0.22

    private let parentPid: pid_t
    private let obsidianPid: pid_t
    private var config = HelperConfig()
    private let engine = SelectionEngine()
    private let tts = MacTtsEngine()
    private let emitter = NdjsonEmitter()
    private let hotkeyMgr = HotkeyManager()
    private let pill: ActionPillPanel
    private let card: ResultCardPanel

    private let probeLock = NSLock()
    private var pendingObsidianProbes: [String: PendingObsidianProbe] = [:]

    private let deltaLock = NSLock()
    private var pendingDeltaBatches: [PendingDeltaBatch] = []
    private var coalescingTailBatch: PendingDeltaBatch?

    private var ocrLanguages: [String] = []
    private var ocrAvailable: Bool = false
    private var cachedAxTrusted: Bool = false
    private var lastObsidianGestureTime: TimeInterval = 0
    private var lastObsidianProbeTime: TimeInterval = 0

    // Event monitors & taps
    private var globalMouseMonitor: Any?
    private var globalKeyMonitor: Any?
    private var eventTap: CFMachPort?
    private var eventTapSource: CFRunLoopSource?
    private var swallowingAltRightClick = false

    // Mouse gesture state
    private var lButtonDown = false
    private var downCgPt: CGPoint = .zero
    private var downTime: TimeInterval = 0
    private var downInOwnOverlay = false
    private var downPid: pid_t = 0
    private var lastUpTime: TimeInterval = 0
    private var lastUpCgPt: CGPoint = .zero
    private var clickCount = 0
    private var gestureTimer: Timer?
    private var queuedGesture: PendingGesture?
    private var selectAllSeq: Int = 0

    // Timers & signals
    private var focusTimer: Timer?
    private var watchdogTimer: Timer?
    private var axTrustTimer: Timer?
    private var sigTermSource: DispatchSourceSignal?
    private var sigIntSource: DispatchSourceSignal?

    // Overlay / session state
    private var overlaySourcePid: pid_t = 0
    private var fgBlacklistedOrLocked = false
    private var lastCheckedFgPid: pid_t = 0
    private var cancelFocusGraceUntil: TimeInterval = 0
    private var previewMode = false
    private var hotkeyPaused = false
    private var captureActive = false
    private var preCapturePillSnapshot: PillRestoreSnapshot?
    private var screenshotSession: ScreenshotSession?
    private var copyInFlightToken: String = ""
    private var draggedCardToken: String = ""
    private var draggedCardAnchorCgRect: CGRect = .zero
    private var folderPickerInFlight = false
    private var shuttingDown = false

    init(parentPid: pid_t, obsidianPid: pid_t) {
        self.parentPid = parentPid
        self.obsidianPid = obsidianPid
        self.pill = ActionPillPanel(theme: config.theme)
        self.card = ResultCardPanel(theme: config.theme)
        self.card.setLanguages(config.languages)
        self.cachedAxTrusted = MacSystemGuards.isAccessibilityTrusted(prompt: false)

        wireOverlayEvents()
        wireTtsAndHotkeys()
        installEventMonitors()
        installAltRightClickTapIfTrusted()
        startTimers()
        installSignalHandlers()
        startStdinReader()

        hotkeyMgr.configure(config: config, paused: hotkeyPaused)
        emitReady()
    }

    // MARK: Wiring

    private func wireOverlayEvents() {
        pill.onTranslateClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "translate") }
        pill.onExplainClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "explain") }
        pill.onSummaryClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "summary") }
        pill.onOptimizePromptClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "optimize_prompt") }
        pill.onSpeakClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "speak") }
        pill.onStopSpeakClicked = { [weak self] in self?.tts.stop() }
        pill.onCopyClicked = { [weak self] tok in self?.handlePillAction(tokenId: tok, action: "copy") }
        pill.onScreenshotClicked = { [weak self] _ in self?.startScreenshotCapture(directTranslate: false) }
        pill.onScreenshotTranslateClicked = { [weak self] _ in self?.startScreenshotCapture(directTranslate: true) }
        pill.onCopyAutoClosed = { [weak self] in
            guard let self = self else { return }
            if !self.card.isVisible && !self.captureActive {
                self.overlaySourcePid = 0
            }
        }

        card.onRetranslateRequested = { [weak self] tok, targetCode in
            self?.emitter.emit([
                "type": "retranslate_requested",
                "token": tok,
                "targetLanguage": targetCode,
            ])
        }
        card.onReplaceRequested = { [weak self] tok, text in
            self?.handleReplaceRequest(tokenId: tok, text: text)
        }
        card.onSwitchEngineRequested = { [weak self] tok, targetEngine in
            self?.handleSwitchScreenshotEngine(tokenId: tok, targetEngine: targetEngine)
        }
        card.onRetryRequested = { [weak self] tok in
            self?.emitter.emit([
                "type": "retry_requested",
                "token": tok,
            ])
        }
        card.onOpenSettingsRequested = { [weak self] tab in
            guard let self = self else { return }
            self.previewMode = false
            self.tts.stop()
            self.disposeScreenshotSession()
            self.engine.invalidateActiveToken()
            self.overlaySourcePid = 0
            if self.obsidianPid > 0 {
                MacSystemGuards.bringAppToForeground(pid: self.obsidianPid)
            }
            self.emitter.emit([
                "type": "open_settings",
                "tab": tab.isEmpty ? "translation" : tab,
            ])
        }
        card.onRequestAccessibility = {
            MacSystemGuards.requestAccessibilityAndOpenSettings(openSystemSettings: true)
        }
        card.onSpeakSourceRequested = { [weak self] text in
            guard let self = self else { return }
            self.tts.speak(text: text, preferredVoice: self.config.ttsVoice, rate: self.config.ttsRate, volume: self.config.ttsVolume, target: "source")
        }
        card.onSpeakTranslationRequested = { [weak self] text in
            guard let self = self else { return }
            self.tts.speak(text: text, preferredVoice: self.config.ttsVoice, rate: self.config.ttsRate, volume: self.config.ttsVolume, target: "translation")
        }
        card.onStopSpeakRequested = { [weak self] in self?.tts.stop() }
        card.onCloseRequested = { [weak self] tok in
            guard let self = self else { return }
            self.previewMode = false
            if self.pill.isVisible && self.pill.activeTokenId == "preview" {
                self.pill.orderOut(nil)
            }
            self.tts.stop()
            self.disposeScreenshotSession()
            self.engine.invalidateActiveToken()
            self.overlaySourcePid = 0
            if tok != "preview" && !tok.isEmpty {
                self.emitCancelTranslation(token: tok, reason: nil)
            }
        }
        card.onFontScaleChanged = { [weak self] nextScale in
            guard let self = self else { return }
            self.config.translationFontScale = ScaleBounds.clampFont(nextScale)
            self.positionPreviewPillRelativeToCard()
            self.emitter.emit([
                "type": "ui_prefs_changed",
                "translationFontScale": self.config.translationFontScale,
            ])
        }
    }

    private func wireTtsAndHotkeys() {
        tts.onStateChanged = { [weak self] state, message, target in
            DispatchQueue.main.async {
                guard let self = self, !self.shuttingDown else { return }
                let speaking = state.lowercased() == "speaking"
                let isSelectionTarget = target.isEmpty || target == "selection"
                self.pill.setSpeakingState(speaking && isSelectionTarget)
                self.card.setTtsState(state: state, target: target, errorMessage: message)
                if !speaking && isSelectionTarget && self.pill.isVisible {
                    if let tok = self.engine.getActiveTokenSnapshot(), tok.consumedForAction {
                        self.pill.orderOut(nil)
                        self.engine.invalidateActiveToken()
                    }
                }
                self.emitter.emit([
                    "type": "tts_state",
                    "state": state,
                    "target": target,
                    "message": message,
                ])
            }
        }

        tts.onSherpaStatusChanged = { [weak self] info in
            DispatchQueue.main.async {
                guard let self = self, !self.shuttingDown else { return }
                self.emitter.emit([
                    "type": "sherpa_status",
                    "ready": info.ready,
                    "loaded": info.loaded,
                    "modelId": info.modelId,
                    "numSpeakers": info.numSpeakers,
                    "sampleRate": info.sampleRate,
                    "error": info.error,
                ])
            }
        }

        hotkeyMgr.onScreenshotHotkey = { [weak self] in
            self?.handleGlobalScreenshotHotkey()
        }
        hotkeyMgr.onScreenshotTranslateHotkey = { [weak self] in
            self?.startScreenshotCapture(directTranslate: true)
        }
    }

    // MARK: Event Monitors & Option+Right-Click Tap

    private func installEventMonitors() {
        let mouseMask: NSEvent.EventTypeMask = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .otherMouseDown, .scrollWheel]
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: mouseMask) { [weak self] event in
            DispatchQueue.main.async {
                self?.handleGlobalMouseEvent(event)
            }
        }

        globalKeyMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
            if event.keyCode == 53 { // Esc
                DispatchQueue.main.async {
                    guard let self = self, !self.shuttingDown, !self.captureActive else { return }
                    self.dismissAll(reason: "esc-key")
                }
                return
            }

            let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
            let charIgnoringMods = event.charactersIgnoringModifiers?.lowercased() ?? ""
            let isCmdA = (flags == [.command]) && (charIgnoringMods == "a" || (charIgnoringMods.isEmpty && event.keyCode == UInt16(kVK_ANSI_A)))
            if isCmdA {
                guard !event.isARepeat else { return }
                DispatchQueue.main.async { [weak self] in
                    guard let self = self, !self.shuttingDown, !self.captureActive, !self.previewMode else { return }
                    guard self.config.enabled, self.config.selectAllToolbarEnabled, !self.fgBlacklistedOrLocked else { return }
                    self.scheduleSelectAllProbe(delaySec: 0.065)
                }
                return
            }

            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.shuttingDown else { return }
                self.selectAllSeq += 1
                if self.queuedGesture?.trigger == "select_all" {
                    self.gestureTimer?.invalidate()
                    self.gestureTimer = nil
                    self.queuedGesture = nil
                }
                if !self.previewMode && self.pill.isVisible && !self.card.isVisible && self.pill.displayMode == .selectAllCompact {
                    self.dismissPillAndTokenIfNoCard()
                }
            }
        }
    }

    private func installAltRightClickTapIfTrusted() {
        guard eventTap == nil, MacSystemGuards.isAccessibilityTrusted(prompt: false) else { return }
        let mask = (1 << CGEventType.rightMouseDown.rawValue) | (1 << CGEventType.rightMouseUp.rawValue)
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: CGEventMask(mask),
            callback: { (_: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? in
                guard let refcon = refcon else {
                    return Unmanaged.passUnretained(event)
                }
                let ctrl = Unmanaged<HelperController>.fromOpaque(refcon).takeUnretainedValue()
                return ctrl.handleEventTapCallback(type: type, event: event)
            },
            userInfo: selfPtr
        ) else {
            return
        }
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        eventTap = tap
        eventTapSource = source
    }

    private func removeEventTap() {
        if let source = eventTapSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
            eventTapSource = nil
        }
        if let tap = eventTap {
            CFMachPortInvalidate(tap)
            eventTap = nil
        }
    }

    private func handleEventTapCallback(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap = eventTap {
                CGEvent.tapEnable(tap: tap, enable: true)
            }
            return Unmanaged.passUnretained(event)
        }
        if shuttingDown {
            return Unmanaged.passUnretained(event)
        }
        if type == .rightMouseUp && swallowingAltRightClick {
            swallowingAltRightClick = false
            return nil
        }
        if captureActive {
            return Unmanaged.passUnretained(event)
        }
        if type == .rightMouseDown && config.enabled && config.altRightClickToolbarEnabled && !previewMode && !fgBlacklistedOrLocked {
            let flags = event.flags
            let alt = flags.contains(.maskAlternate)
            let ctrl = flags.contains(.maskControl)
            let shift = flags.contains(.maskShift)
            let cmd = flags.contains(.maskCommand)
            if alt && !ctrl && !shift && !cmd {
                let pt = event.location
                swallowingAltRightClick = true
                DispatchQueue.main.async { [weak self] in
                    self?.showContextlessToolbarAt(cgPoint: pt, trigger: "alt_right_click")
                }
                return nil
            }
        }
        return Unmanaged.passUnretained(event)
    }

    // MARK: Timers & Signals

    private func startTimers() {
        focusTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            self?.onFocusMonitorTick()
        }
        watchdogTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.onWatchdogTick()
        }
        axTrustTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.onAxTrustWatchTick()
        }
    }

    private func installSignalHandlers() {
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)

        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSrc.setEventHandler { [weak self] in self?.shutdown() }
        termSrc.resume()
        sigTermSource = termSrc

        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSrc.setEventHandler { [weak self] in self?.shutdown() }
        intSrc.resume()
        sigIntSource = intSrc
    }

    private func onAxTrustWatchTick() {
        guard !shuttingDown else { return }
        let trusted = MacSystemGuards.isAccessibilityTrusted(prompt: false)
        if trusted && !cachedAxTrusted {
            cachedAxTrusted = true
            installAltRightClickTapIfTrusted()
            card.markAccessibilityGrantedIfShowingPrompt()
            emitReady()
        } else {
            cachedAxTrusted = trusted
        }
    }

    private func onWatchdogTick() {
        guard parentPid > 0, !shuttingDown else { return }
        if kill(parentPid, 0) != 0 && errno == ESRCH {
            shutdown()
        }
    }

    private func onFocusMonitorTick() {
        guard !shuttingDown else { return }
        let locked = MacSystemGuards.isWorkstationLocked()
        let front = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)
        if locked {
            fgBlacklistedOrLocked = true
        } else if let front = front, front.pid != lastCheckedFgPid {
            lastCheckedFgPid = front.pid
            fgBlacklistedOrLocked = MacSystemGuards.isBlacklisted(config, app: front)
        }

        if captureActive { return }
        guard pill.isVisible || card.isVisible else { return }
        if locked {
            dismissAll(reason: "workstation-locked")
            return
        }
        if screenshotSession != nil && card.isVisible {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        if cancelFocusGraceUntil > now {
            return
        }
        cancelFocusGraceUntil = 0

        if overlaySourcePid > 0, let front = front, front.pid != overlaySourcePid {
            dismissAll(reason: "window-switched")
        }
    }

    // MARK: Mouse Gestures

    private func isOwnOverlayPoint(_ appKitPt: NSPoint) -> Bool {
        if pill.containsScreenPoint(appKitPt) { return true }
        if card.containsScreenPoint(appKitPt) { return true }
        return false
    }

    private func handleGlobalMouseEvent(_ event: NSEvent) {
        guard !shuttingDown, !captureActive else { return }
        let appKitPt = NSEvent.mouseLocation
        let cgPt = ScreenCoords.appKitToCg(point: appKitPt)
        let now = ProcessInfo.processInfo.systemUptime

        switch event.type {
        case .rightMouseDown, .otherMouseDown:
            if !isOwnOverlayPoint(appKitPt) {
                selectAllSeq += 1
                gestureTimer?.invalidate()
                dismissAll(reason: "outside-click")
            }

        case .scrollWheel:
            if pill.isDragging { return }
            if !isOwnOverlayPoint(appKitPt) {
                pill.closeHoverPopup()
                if card.isVisible {
                    card.closeSpeakMenu()
                    card.closeLangPicker()
                }
                if !previewMode && pill.isVisible {
                    pill.orderOut(nil)
                    engine.invalidateActiveToken()
                }
            }

        case .leftMouseDown:
            downInOwnOverlay = isOwnOverlayPoint(appKitPt)
            if downInOwnOverlay {
                lButtonDown = false
                return
            }
            selectAllSeq += 1
            gestureTimer?.invalidate()
            if !previewMode && (pill.isVisible || card.isVisible) {
                dismissAll(reason: "outside-click")
            }
            lButtonDown = true
            downCgPt = cgPt
            downTime = now
            downPid = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)?.pid ?? 0

            let dblInterval = max(0.2, min(1.2, NSEvent.doubleClickInterval))
            let sinceLastUp = now - lastUpTime
            if sinceLastUp <= dblInterval &&
               abs(cgPt.x - lastUpCgPt.x) <= 10 &&
               abs(cgPt.y - lastUpCgPt.y) <= 10 {
                clickCount += 1
            } else {
                clickCount = 1
            }

        case .leftMouseUp:
            if downInOwnOverlay || !lButtonDown {
                downInOwnOverlay = false
                lButtonDown = false
                return
            }
            lButtonDown = false
            lastUpTime = now
            lastUpCgPt = cgPt

            guard config.enabled, !previewMode else { return }
            let dx = cgPt.x - downCgPt.x
            let dy = cgPt.y - downCgPt.y
            let dist = hypot(dx, dy)
            let heldMs = (now - downTime) * 1000.0

            if dist >= 8.0 && heldMs >= 35.0 {
                guard config.dragEnabled else { return }
                clickCount = 0
                scheduleGestureProbe(down: downCgPt, up: cgPt, trigger: "drag", delaySec: 0.07)
            } else if clickCount >= 2 && dist < 8.0 {
                guard config.dblClickEnabled else { return }
                scheduleGestureProbe(down: downCgPt, up: cgPt, trigger: "dblclick", delaySec: 0.125)
            }

        default:
            break
        }
    }

    private func scheduleGestureProbe(down: CGPoint, up: CGPoint, trigger: String, delaySec: TimeInterval) {
        queuedGesture = PendingGesture(downCgPt: down, upCgPt: up, trigger: trigger)
        gestureTimer?.invalidate()
        gestureTimer = Timer.scheduledTimer(withTimeInterval: delaySec, repeats: false) { [weak self] _ in
            self?.onGestureTimerTick()
        }
    }

    private func scheduleSelectAllProbe(delaySec: TimeInterval) {
        let curPt = ScreenCoords.appKitToCg(point: NSEvent.mouseLocation)
        let curPid = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)?.pid ?? 0
        selectAllSeq += 1
        queuedGesture = PendingGesture(downCgPt: curPt, upCgPt: curPt, trigger: "select_all", downPid: curPid)
        gestureTimer?.invalidate()
        gestureTimer = Timer.scheduledTimer(withTimeInterval: delaySec, repeats: false) { [weak self] _ in
            self?.onGestureTimerTick()
        }
    }

    private func onGestureTimerTick() {
        gestureTimer?.invalidate()
        gestureTimer = nil
        guard let g = queuedGesture else { return }
        queuedGesture = nil
        guard config.enabled, !previewMode, !shuttingDown else { return }
        if g.trigger == "select_all" && !config.selectAllToolbarEnabled { return }
        guard let app = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid) else { return }
        if g.trigger == "select_all" && g.downPid != 0 && app.pid != g.downPid {
            return
        }

        if app.isObsidian {
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastObsidianGestureTime < Self.obsidianGestureDedupSec ||
               now - lastObsidianProbeTime < Self.obsidianGestureDedupSec {
                return
            }
            emitObsidianProbe(app: app, trigger: g.trigger, upCgPt: g.upCgPt)
            return
        }

        let cfg = config
        let expectedSelectAllSeq = selectAllSeq
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let outcome: ProbeOutcome
            if g.trigger == "select_all" {
                outcome = self.engine.probeSelectAllExternalApp(
                    config: cfg,
                    app: app,
                    fallbackCursorPt: g.upCgPt
                )
            } else {
                outcome = self.engine.probeExternalApp(
                    config: cfg,
                    app: app,
                    trigger: g.trigger,
                    downCgPt: g.downCgPt,
                    upCgPt: g.upCgPt
                )
            }
            DispatchQueue.main.async {
                guard !self.shuttingDown, self.config.enabled else { return }
                if g.trigger == "select_all" && (!self.config.selectAllToolbarEnabled || expectedSelectAllSeq != self.selectAllSeq) {
                    return
                }
                if !outcome.offered {
                    self.emitter.emitDiagnostic(
                        event: "rejected",
                        reason: outcome.reason,
                        processName: outcome.processName,
                        trigger: g.trigger,
                        strategy: outcome.strategy,
                        editability: outcome.editability
                    )
                    return
                }
                guard let cur = MacSystemGuards.frontmostApp(obsidianPid: self.obsidianPid), cur.pid == outcome.pid else {
                    self.emitter.emitDiagnostic(
                        event: "rejected",
                        reason: "source-changed-during-probe",
                        processName: outcome.processName,
                        trigger: g.trigger,
                        strategy: outcome.strategy,
                        editability: outcome.editability
                    )
                    return
                }
                self.presentOffer(outcome: outcome, trigger: g.trigger, isObsidian: false, downCgPt: g.downCgPt, upCgPt: g.upCgPt)
            }
        }
    }

    private func handleObsidianGesture(_ cmd: [String: Any]) {
        guard config.enabled, !previewMode, !shuttingDown else { return }
        let trigger = HelperUtils.getString(cmd, "trigger", "drag")
        let x = CGFloat(HelperUtils.getInt(cmd, "x", 0))
        let y = CGFloat(HelperUtils.getInt(cmd, "y", 0))
        let upPt = CGPoint(x: x, y: y)
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastObsidianGestureTime < Self.obsidianGestureDedupSec ||
           now - lastObsidianProbeTime < Self.obsidianGestureDedupSec {
            return
        }
        lastObsidianGestureTime = now
        let app = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid) ?? FrontmostAppInfo(
            pid: obsidianPid,
            processName: "obsidian",
            nameVariants: ["obsidian"],
            bundleId: "md.obsidian",
            isObsidian: true
        )
        emitObsidianProbe(app: app, trigger: trigger, upCgPt: upPt)
    }

    private func emitObsidianProbe(app: FrontmostAppInfo, trigger: String, upCgPt: CGPoint) {
        if MacSystemGuards.isWorkstationLocked() {
            emitter.emitDiagnostic(event: "rejected", reason: "workstation-locked", processName: app.processName, trigger: trigger, strategy: "obsidian", editability: "unknown")
            return
        }
        if MacSystemGuards.isBlacklisted(config, app: app) {
            emitter.emitDiagnostic(event: "rejected", reason: "rejected:blacklist", processName: app.processName, trigger: trigger, strategy: "obsidian", editability: "unknown")
            return
        }
        lastObsidianProbeTime = ProcessInfo.processInfo.systemUptime
        let probeId = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        let pending = PendingObsidianProbe(probeId: probeId, pid: app.pid, trigger: trigger, upCgPt: upCgPt, selectAllSeq: selectAllSeq, createdAt: Date())
        probeLock.lock()
        pendingObsidianProbes[probeId] = pending
        probeLock.unlock()

        emitter.emit([
            "type": "obsidian_probe",
            "probeId": probeId,
            "trigger": trigger,
            "x": Int(upCgPt.x.rounded()),
            "y": Int(upCgPt.y.rounded()),
            "hwnd": formatHwnd(app.pid),
        ])
    }

    private func handleObsidianProbeResult(_ cmd: [String: Any]) {
        let probeId = HelperUtils.getString(cmd, "probeId", "")
        probeLock.lock()
        let pending = pendingObsidianProbes.removeValue(forKey: probeId)
        probeLock.unlock()
        guard let pending = pending else { return }
        guard Date().timeIntervalSince(pending.createdAt) <= 2.0 else { return }
        if pending.trigger == "select_all" && (!config.selectAllToolbarEnabled || pending.selectAllSeq != selectAllSeq) {
            return
        }

        if HelperUtils.getBool(cmd, "isPassword", false) {
            emitter.emitDiagnostic(event: "rejected", reason: "rejected:password", processName: "obsidian", trigger: pending.trigger, strategy: "obsidian", editability: "readonly")
            return
        }
        if !HelperUtils.getBool(cmd, "hasSelection", false) {
            emitter.emitDiagnostic(event: "rejected", reason: "rejected:no-selection", processName: "obsidian", trigger: pending.trigger, strategy: "obsidian", editability: "unknown")
            return
        }
        guard let front = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid), front.pid == pending.pid || front.isObsidian else {
            emitter.emitDiagnostic(event: "rejected", reason: "source-changed-during-probe", processName: "obsidian", trigger: pending.trigger, strategy: "obsidian", editability: "unknown")
            return
        }

        let isEditable = HelperUtils.getBool(cmd, "isEditable", false)
        if pending.trigger == "select_all" && !isEditable {
            emitter.emitDiagnostic(event: "rejected", reason: "rejected:not-editable", processName: "obsidian", trigger: pending.trigger, strategy: "obsidian", editability: "readonly")
            return
        }
        var outcome = ProbeOutcome()
        outcome.offered = true
        outcome.reason = "offered"
        outcome.pid = pending.pid
        outcome.processName = "obsidian"
        outcome.strategy = "obsidian"
        outcome.editability = isEditable ? "editable" : "readonly"
        outcome.anchorCgRect = CGRect(x: pending.upCgPt.x, y: pending.upCgPt.y, width: 4, height: 20)
        if pending.trigger == "select_all", let anchorDict = cmd["anchor"] as? [String: Any] {
            func finiteDouble(_ dict: [String: Any], _ key: String) -> Double? {
                guard let num = dict[key] as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
                let val = num.doubleValue
                return val.isFinite ? val : nil
            }
            if let sx = finiteDouble(anchorDict, "screenX"),
               let sy = finiteDouble(anchorDict, "screenY"),
               let sw = finiteDouble(anchorDict, "screenW"),
               let sh = finiteDouble(anchorDict, "screenH"),
               sw > 0, sh > 0 {
                outcome.anchorCgRect = CGRect(x: sx, y: sy, width: sw, height: min(sh, 40))
            }
        }
        presentOffer(outcome: outcome, trigger: pending.trigger, isObsidian: true, downCgPt: pending.upCgPt, upCgPt: pending.upCgPt)
    }

    // MARK: Offer & Pill Actions

    private func presentOffer(outcome: ProbeOutcome, trigger: String, isObsidian: Bool, downCgPt: CGPoint, upCgPt: CGPoint) {
        disposeScreenshotSession()
        let tok = engine.issueToken(probe: outcome, trigger: trigger, isObsidian: isObsidian, downCgPt: downCgPt, upCgPt: upCgPt)
        overlaySourcePid = tok.pid
        pill.showForOffer(tokenId: tok.tokenId, anchorCgRect: tok.anchorCgRect, selectAllCompact: (trigger == "select_all"))
        emitOffer(tok)
        emitter.emitDiagnostic(event: "offer", reason: "offered", processName: tok.processName, trigger: tok.trigger, strategy: tok.strategy, editability: tok.editability)
    }

    private func resolveCardAnchor(tokenId: String, fallback: CGRect) -> CGRect {
        if draggedCardToken == tokenId && !draggedCardAnchorCgRect.isEmpty {
            return draggedCardAnchorCgRect
        }
        return fallback
    }

    private func dismissPillAndTokenIfNoCard() {
        pill.orderOut(nil)
        engine.invalidateActiveToken()
        if !card.isVisible { overlaySourcePid = 0 }
    }

    private func completeCopyAction(text: String, processName: String, trigger: String, strategy: String, editability: String) {
        if MacClipboard.setPlainText(text) {
            engine.invalidateActiveToken()
            pill.showCopiedFeedbackAndAutoClose(delayMs: 500)
            emitter.emitDiagnostic(event: "copy", reason: "ok", processName: processName, trigger: trigger, strategy: strategy, editability: editability)
        } else {
            pill.clearPendingHoverCopyTarget()
            emitter.emitDiagnostic(event: "copy", reason: "clipboard-busy", processName: processName, trigger: trigger, strategy: strategy, editability: editability)
        }
    }

    private func handlePillAction(tokenId: String, action: String) {
        if tokenId == "preview" { return }
        if action == "screenshot" {
            startScreenshotCapture(directTranslate: false)
            return
        }
        if action == "screenshot_translate" {
            startScreenshotCapture(directTranslate: true)
            return
        }
        guard let snap = engine.getActiveTokenSnapshot(), snap.tokenId == tokenId else {
            pill.orderOut(nil)
            emitter.emitDiagnostic(event: "rejected", reason: "token-stale", processName: "", trigger: "none", strategy: "none", editability: "unknown")
            return
        }

        if action == "copy" {
            if copyInFlightToken == tokenId { return }
            copyInFlightToken = tokenId
        }

        let isCardAction = (action == "translate" || action == "explain" || action == "summary" || action == "optimize_prompt")
        if isCardAction {
            disposeScreenshotSession()
            if pill.isVisible && pill.hasUserMoved {
                draggedCardToken = tokenId
                let pillTopLeft = NSPoint(x: pill.frame.minX, y: pill.frame.maxY)
                let cgOrigin = ScreenCoords.appKitToCg(point: pillTopLeft)
                draggedCardAnchorCgRect = CGRect(origin: cgOrigin, size: pill.frame.size)
            } else {
                draggedCardToken = ""
                draggedCardAnchorCgRect = .zero
            }
        }

        if snap.isObsidian {
            let consume = (action != "copy")
            guard let validated = engine.validateTokenForObsidianAction(tokenId, consume: consume) else {
                if copyInFlightToken == tokenId { copyInFlightToken = "" }
                pill.orderOut(nil)
                emitter.emitDiagnostic(event: "rejected", reason: "token-invalid-or-expired", processName: "obsidian", trigger: snap.trigger, strategy: "obsidian", editability: snap.editability)
                return
            }
            if isCardAction { pill.orderOut(nil) }
            emitActionClicked(token: validated.tokenId, action: action, text: "", processName: "obsidian", pid: validated.pid, editability: validated.editability, strategy: "obsidian", isObsidian: true)
            if action != "copy" {
                emitter.emitDiagnostic(event: "action", reason: "clicked:\(action)", processName: "obsidian", trigger: validated.trigger, strategy: "obsidian", editability: validated.editability)
            }
            return
        }

        if isCardAction { pill.orderOut(nil) }
        let consumeExternal = (action != "copy")
        let cfg = config
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let read = self.engine.readExternalSelection(config: cfg, tokenId: tokenId, consume: consumeExternal)
            DispatchQueue.main.async {
                if self.copyInFlightToken == tokenId { self.copyInFlightToken = "" }
                guard !self.shuttingDown else { return }
                let curFront = MacSystemGuards.frontmostApp(obsidianPid: self.obsidianPid)
                if !self.engine.isTokenActive(tokenId) || MacSystemGuards.isWorkstationLocked() || curFront?.pid != snap.pid {
                    self.dismissPillAndTokenIfNoCard()
                    self.emitter.emitDiagnostic(event: "rejected", reason: "dismissed-during-read", processName: snap.processName, trigger: snap.trigger, strategy: read.strategy, editability: snap.editability)
                    return
                }
                if !read.ok {
                    self.dismissPillAndTokenIfNoCard()
                    self.emitter.emitDiagnostic(event: "rejected", reason: read.reason, processName: snap.processName, trigger: snap.trigger, strategy: read.strategy, editability: snap.editability)
                    if read.reason == "ax-permission-required" || read.reason == "rejected:accessibility-not-trusted" {
                        MacSystemGuards.requestAccessibilityAndOpenSettings(openSystemSettings: true)
                        self.overlaySourcePid = 0
                        let errAnchor = self.resolveCardAnchor(tokenId: tokenId, fallback: snap.anchorCgRect)
                        self.card.beginTranslation(tokenId: tokenId, anchorCgRect: errAnchor, sourceLabel: "需要辅助功能权限", targetCode: "zh-Hans", targetLabel: "简体中文", canReplace: false, sourceText: "", mode: isCardAction ? action : "translate")
                        self.card.showError(
                            tokenId: tokenId,
                            error: "跨应用划词读取（如 Chrome、终端等）需要 macOS 辅助功能权限。\n\n请在「系统设置 → 隐私与安全性 → 辅助功能」中启用 **Obsidian**（若列表中显示 **selection-helper-darwin** 也请一并开启）。\n\n授权后 1 秒内自动生效，无需重启。",
                            disableTargetPicker: true,
                            errorAction: "request_ax"
                        )
                    } else if isCardAction && read.reason == "no-selection-found" {
                        self.overlaySourcePid = snap.pid
                        let errAnchor = self.resolveCardAnchor(tokenId: tokenId, fallback: snap.anchorCgRect)
                        self.card.beginTranslation(tokenId: tokenId, anchorCgRect: errAnchor, sourceLabel: "检测失败", targetCode: "zh-Hans", targetLabel: "简体中文", canReplace: false, sourceText: "", mode: action)
                        self.card.showError(tokenId: tokenId, error: "未读取到选中的文本。请重新划选或双击文本后再试。", disableTargetPicker: true)
                    }
                    return
                }
                if action == "copy" {
                    self.completeCopyAction(text: read.text, processName: snap.processName, trigger: snap.trigger, strategy: read.strategy, editability: snap.editability)
                    return
                }
                if action == "speak" {
                    self.tts.speak(text: read.text, preferredVoice: self.config.ttsVoice, rate: self.config.ttsRate, volume: self.config.ttsVolume, target: "selection")
                }
                self.emitActionClicked(token: tokenId, action: action, text: isCardAction ? read.text : "", processName: snap.processName, pid: snap.pid, editability: read.editability, strategy: read.strategy, isObsidian: false)
                self.emitter.emitDiagnostic(event: "action", reason: "clicked:\(action)", processName: snap.processName, trigger: snap.trigger, strategy: read.strategy, editability: read.editability)
            }
        }
    }

    private func handleReplaceRequest(tokenId: String, text: String) {
        let (tokOpt, reason) = engine.tryBeginReplace(tokenId)
        guard let tok = tokOpt else {
            card.showReplaceError(reason)
            return
        }
        if tok.isObsidian {
            if MacSystemGuards.isWorkstationLocked() {
                engine.endReplace(tokenId, succeeded: false)
                card.showReplaceError("workstation-locked")
                return
            }
            let curFront = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)
            guard curFront?.pid == tok.pid || curFront?.isObsidian == true else {
                engine.endReplace(tokenId, succeeded: false)
                card.showReplaceError("source-window-changed")
                emitter.emitDiagnostic(event: "replace", reason: "source-window-changed", processName: "obsidian", trigger: tok.trigger, strategy: tok.strategy, editability: tok.editability)
                return
            }
            emitter.emit([
                "type": "replace_obsidian",
                "token": tokenId,
                "text": text,
            ])
            return
        }
        let cfg = config
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let res = self.engine.replaceInExternalApp(config: cfg, token: tok, text: text)
            DispatchQueue.main.async {
                self.engine.endReplace(tokenId, succeeded: res.ok)
                self.emitter.emit([
                    "type": "replace_result",
                    "token": tokenId,
                    "ok": res.ok,
                    "reason": res.reason,
                ])
                self.emitter.emitDiagnostic(event: "replace", reason: res.reason, processName: tok.processName, trigger: tok.trigger, strategy: tok.strategy, editability: tok.editability)
                if res.ok {
                    self.card.clearVolatileSourceAndHide()
                    self.overlaySourcePid = 0
                } else {
                    self.card.showReplaceError(res.reason)
                }
            }
        }
    }

    // MARK: Screenshot & OCR

    private func handleGlobalScreenshotHotkey() {
        guard !shuttingDown, !captureActive, config.enabled else { return }
        if config.screenshotHotkeyDirectCapture {
            startScreenshotCapture(directTranslate: false)
        } else {
            let pt = ScreenCoords.appKitToCg(point: NSEvent.mouseLocation)
            showContextlessToolbarAt(cgPoint: pt, trigger: "hotkey")
        }
    }

    private func showContextlessToolbarAt(cgPoint: CGPoint, trigger: String) {
        guard !shuttingDown, !captureActive, config.enabled else { return }
        if MacSystemGuards.isWorkstationLocked() { return }
        if let front = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid), MacSystemGuards.isBlacklisted(config, app: front) {
            emitter.emitDiagnostic(event: "rejected", reason: "rejected:blacklist", processName: front.processName, trigger: trigger, strategy: "contextless", editability: "unknown")
            return
        }
        previewMode = false
        disposeScreenshotSession()
        card.clearVolatileSourceAndHide()
        tts.stop()
        engine.invalidateActiveToken()
        overlaySourcePid = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)?.pid ?? 0
        pill.showForContextless(cgPoint: cgPoint)
        let procName = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)?.processName ?? ""
        emitter.emitDiagnostic(event: "offer", reason: "contextless-toolbar", processName: procName, trigger: trigger, strategy: "contextless", editability: "unknown")
    }

    private func disposeScreenshotSession() {
        if let s = screenshotSession {
            s.disposed = true
        }
        screenshotSession = nil
    }

    private func isEngineSwitchAllowed(session: ScreenshotSession, currentEngine: String) -> Bool {
        if currentEngine == "local_ocr" {
            return !session.blacklistedForVision
        }
        return ocrAvailable
    }

    private func startScreenshotCapture(directTranslate: Bool) {
        guard !shuttingDown, !captureActive else { return }
        if MacSystemGuards.isWorkstationLocked() {
            emitScreenshotResult(ok: false, cancelled: false, mode: "standard", savedPath: "", copiedToClipboard: false, width: 0, height: 0, reason: "workstation-locked")
            return
        }

        swallowingAltRightClick = false
        captureActive = true
        gestureTimer?.invalidate()

        let sourceApp = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)
        let blacklistedAtStart = sourceApp.map { MacSystemGuards.isBlacklisted(config, app: $0) } ?? false
        let anchorPt = ScreenCoords.appKitToCg(point: NSEvent.mouseLocation)

        preCapturePillSnapshot = pill.captureRestoreSnapshot()
        pill.closeHoverPopup()
        if pill.isVisible { pill.orderOut(nil) }
        if card.isVisible && !card.activeTokenId.isEmpty && card.activeTokenId != "preview" {
            emitCancelTranslation(token: card.activeTokenId, reason: "screenshot-started")
        }
        disposeScreenshotSession()
        card.clearVolatileSourceAndHide()
        tts.stop()

        MacCaptureEngine.captureInteractive { [weak self] result in
            guard let self = self else { return }
            self.captureActive = false
            let pillSnap = self.preCapturePillSnapshot
            self.preCapturePillSnapshot = nil

            switch result {
            case .cancelled:
                self.cancelFocusGraceUntil = ProcessInfo.processInfo.systemUptime + 0.5
                self.pill.restoreSnapshot(pillSnap)
                if let snap = pillSnap, snap.displayMode == .contextless {
                    self.overlaySourcePid = MacSystemGuards.frontmostApp(obsidianPid: self.obsidianPid)?.pid ?? 0
                }
                self.emitScreenshotResult(ok: false, cancelled: true, mode: "standard", savedPath: "", copiedToClipboard: false, width: 0, height: 0, reason: "cancelled")

            case .failed(let reason):
                self.pill.restoreSnapshot(pillSnap)
                self.emitScreenshotResult(ok: false, cancelled: false, mode: "standard", savedPath: "", copiedToClipboard: false, width: 0, height: 0, reason: reason)

            case .captured(let cgImage, let width, _):
                self.previewMode = false
                self.engine.invalidateActiveToken()
                self.overlaySourcePid = 0
                if directTranslate {
                    let anchorRect = CGRect(x: anchorPt.x, y: anchorPt.y, width: max(4, min(400, CGFloat(width))), height: 24)
                    self.handleScreenshotTranslateCapture(cgImage: cgImage, anchorCgRect: anchorRect, blacklistedForVision: blacklistedAtStart)
                } else {
                    let cfgSaveDir = self.config.screenshotSaveDir
                    DispatchQueue.global(qos: .userInitiated).async {
                        let saveOutcome = MacCaptureEngine.commitCapturedImage(cgImage, configuredSaveDir: cfgSaveDir)
                        DispatchQueue.main.async {
                            self.emitScreenshotResult(
                                ok: saveOutcome.ok,
                                cancelled: false,
                                mode: "standard",
                                savedPath: saveOutcome.savedPath,
                                copiedToClipboard: saveOutcome.copiedToClipboard,
                                width: saveOutcome.width,
                                height: saveOutcome.height,
                                reason: saveOutcome.reason
                            )
                        }
                    }
                }
            }
        }
    }

    private func handleScreenshotTranslateCapture(cgImage: CGImage, anchorCgRect: CGRect, blacklistedForVision: Bool) {
        disposeScreenshotSession()
        let initialEngine = (config.screenshotTranslateEngine == "vision_llm") ? "vision_llm" : "local_ocr"
        let tokenId = "shot-" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        let session = ScreenshotSession(
            tokenId: tokenId,
            anchorCgRect: anchorCgRect,
            sourceImage: cgImage,
            engine: initialEngine,
            blacklistedForVision: blacklistedForVision,
            generation: 1
        )
        screenshotSession = session

        if session.blacklistedForVision && session.engine == "vision_llm" {
            if ocrAvailable {
                session.engine = "local_ocr"
            } else {
                card.beginScreenshotPending(tokenId: session.tokenId, anchorCgRect: session.anchorCgRect, statusText: "安全策略拦截", engine: "vision_llm", allowEngineSwitch: false)
                card.showError(tokenId: session.tokenId, error: "安全策略：截屏区域包含受保护应用，禁止上传图像。", disableTargetPicker: true)
                emitter.emitDiagnostic(event: "rejected", reason: "rejected:blacklist-screenshot-vision", processName: "", trigger: "none", strategy: "vision_llm", editability: "readonly")
                disposeScreenshotSession()
                return
            }
        }

        let pendingStatus = session.engine == "local_ocr" ? "本地 OCR 识别中…" : "准备图像并发送视觉模型…"
        card.beginScreenshotPending(
            tokenId: session.tokenId,
            anchorCgRect: session.anchorCgRect,
            statusText: pendingStatus,
            engine: session.engine,
            allowEngineSwitch: isEngineSwitchAllowed(session: session, currentEngine: session.engine)
        )
        runScreenshotSessionWorker(session: session, allowSaveImage: true)
    }

    private func handleSwitchScreenshotEngine(tokenId: String, targetEngine: String) {
        guard !shuttingDown, let session = screenshotSession, !session.disposed, session.tokenId == tokenId else {
            card.showError(tokenId: tokenId, error: "当前截图会话已失效，请重新截屏。", disableTargetPicker: true)
            return
        }
        let normalized = (targetEngine == "vision_llm") ? "vision_llm" : "local_ocr"
        if normalized == "vision_llm" && session.blacklistedForVision {
            card.showError(tokenId: tokenId, error: "安全策略：截屏区域包含受保护应用，禁止上传图像。", disableTargetPicker: false)
            return
        }
        emitCancelTranslation(token: tokenId, reason: "switch-engine")
        session.tokenId = "shot-" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        session.engine = normalized
        if normalized == "vision_llm" {
            session.ocrText = ""
        }
        session.generation += 1

        let pendingStatus = normalized == "local_ocr" ? "本地 OCR 识别中…" : "准备图像并发送视觉模型…"
        card.beginScreenshotPending(
            tokenId: session.tokenId,
            anchorCgRect: session.anchorCgRect,
            statusText: pendingStatus,
            engine: normalized,
            allowEngineSwitch: isEngineSwitchAllowed(session: session, currentEngine: normalized),
            preserveDraggedPos: true
        )
        runScreenshotSessionWorker(session: session, allowSaveImage: false)
    }

    private func runScreenshotSessionWorker(session: ScreenshotSession, allowSaveImage: Bool) {
        let gen = session.generation
        let tokenId = session.tokenId
        let engineMode = session.engine
        let blacklistedForVision = session.blacklistedForVision
        let origW = session.width
        let origH = session.height
        let ocrLang = config.screenshotOcrLanguage
        let primaryLang = config.primaryTargetLanguage
        let secondaryLang = config.secondaryTargetLanguage
        let shouldSave = allowSaveImage && config.screenshotTranslateSaveImage
        let saveDir = config.screenshotSaveDir
        let image = session.sourceImage

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            if shouldSave {
                _ = MacCaptureEngine.saveImageOnly(image, configuredSaveDir: saveDir)
            }
            guard !session.disposed, session.generation == gen, !self.shuttingDown else { return }

            if engineMode == "local_ocr" {
                let ocr = MacVisionOcrEngine.recognize(
                    cgImage: image,
                    preferredLanguage: ocrLang,
                    primaryTarget: primaryLang,
                    secondaryTarget: secondaryLang
                )
                guard !session.disposed, session.generation == gen, !self.shuttingDown else { return }

                var msg: [String: Any] = [
                    "type": "screenshot_translate_request",
                    "token": tokenId,
                    "engine": "local_ocr",
                    "width": origW,
                    "height": origH,
                    "blockedByBlacklist": blacklistedForVision,
                ]
                if ocr.ok && !ocr.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    session.ocrText = ocr.text
                    msg["ocrText"] = ocr.text
                    msg["ocrLanguage"] = ocr.languageTag
                } else {
                    msg["error"] = ocr.error.isEmpty ? "图片中未识别到清晰文字" : ocr.error
                    if !blacklistedForVision {
                        msg["fallbackEngine"] = "vision_llm"
                    }
                }
                self.emitter.emit(msg)
            } else {
                let enc = MacCaptureEngine.encodeForVisionLlm(image)
                guard !session.disposed, session.generation == gen, !self.shuttingDown else { return }

                var msg: [String: Any] = [
                    "type": "screenshot_translate_request",
                    "token": tokenId,
                    "engine": "vision_llm",
                    "width": enc.ok ? enc.width : origW,
                    "height": enc.ok ? enc.height : origH,
                    "blockedByBlacklist": blacklistedForVision,
                ]
                if enc.ok && !enc.base64.isEmpty {
                    msg["imageBase64"] = enc.base64
                    msg["imageMimeType"] = enc.mimeType
                } else {
                    msg["error"] = "截图编码失败，请重试。"
                    if self.ocrAvailable {
                        msg["fallbackEngine"] = "local_ocr"
                    }
                }
                self.emitter.emit(msg)
            }
        }
    }

    // MARK: Stdin Reader & Command Dispatch

    private func startStdinReader() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var buffer = Data()
            var droppingOversizedLine = false
            let chunkSize = 64 * 1024
            var tmp = [UInt8](repeating: 0, count: chunkSize)

            while true {
                let n = read(STDIN_FILENO, &tmp, chunkSize)
                if n > 0 {
                    var start = 0
                    while start < n {
                        var newlineIdx: Int? = nil
                        for i in start..<n where tmp[i] == 0x0A {
                            newlineIdx = i
                            break
                        }
                        if let nl = newlineIdx {
                            if !droppingOversizedLine {
                                if buffer.count + (nl - start) <= Self.maxLineBytes {
                                    buffer.append(contentsOf: tmp[start..<nl])
                                    self?.processIncomingLine(buffer)
                                } else {
                                    self?.emitter.emitDiagnostic(event: "error", reason: "ndjson-line-overflow")
                                }
                            }
                            buffer.removeAll(keepingCapacity: true)
                            droppingOversizedLine = false
                            start = nl + 1
                        } else {
                            if !droppingOversizedLine {
                                let rem = n - start
                                if buffer.count + rem <= Self.maxLineBytes {
                                    buffer.append(contentsOf: tmp[start..<n])
                                } else {
                                    buffer.removeAll(keepingCapacity: false)
                                    droppingOversizedLine = true
                                    self?.emitter.emitDiagnostic(event: "error", reason: "ndjson-line-overflow")
                                }
                            }
                            break
                        }
                    }
                } else if n < 0 && errno == EINTR {
                    continue
                } else {
                    break
                }
            }

            DispatchQueue.main.async { [weak self] in
                self?.shutdown()
            }
        }
    }

    private func processIncomingLine(_ data: Data) {
        guard !data.isEmpty,
              let str = String(data: data, encoding: .utf8) else {
            return
        }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let rawData = trimmed.data(using: .utf8),
              let cmd = (try? JSONSerialization.jsonObject(with: rawData)) as? [String: Any] else {
            return
        }

        let msgType = HelperUtils.getString(cmd, "type", "")
        if msgType == "translation_delta" {
            enqueueCoalescedDelta(
                token: HelperUtils.getString(cmd, "token", ""),
                delta: HelperUtils.getString(cmd, "delta", "")
            )
            return
        }

        deltaLock.lock()
        coalescingTailBatch = nil
        deltaLock.unlock()

        DispatchQueue.main.async { [weak self] in
            self?.handleCommand(cmd)
        }
    }

    private func enqueueCoalescedDelta(token: String, delta: String) {
        guard !delta.isEmpty else { return }
        var needPost = false
        deltaLock.lock()
        if let tail = coalescingTailBatch, tail.token == token {
            tail.text += delta
        } else {
            let batch = PendingDeltaBatch(token: token, text: delta)
            pendingDeltaBatches.append(batch)
            coalescingTailBatch = batch
            needPost = true
        }
        deltaLock.unlock()

        if needPost {
            DispatchQueue.main.async { [weak self] in
                self?.flushNextDeltaBatch()
            }
        }
    }

    private func flushNextDeltaBatch() {
        guard !shuttingDown else { return }
        deltaLock.lock()
        let batch = pendingDeltaBatches.isEmpty ? nil : pendingDeltaBatches.removeFirst()
        if let b = batch, coalescingTailBatch === b {
            coalescingTailBatch = nil
        }
        deltaLock.unlock()
        if let b = batch {
            card.appendDelta(tokenId: b.token, delta: b.text)
        }
    }

    private func handleCommand(_ cmd: [String: Any]) {
        guard !shuttingDown else { return }
        let type = HelperUtils.getString(cmd, "type", "")
        switch type {
        case "configure":
            applyConfiguration(cmd)
        case "obsidian_probe_result":
            handleObsidianProbeResult(cmd)
        case "obsidian_gesture":
            handleObsidianGesture(cmd)
        case "request_accessibility":
            let trusted = MacSystemGuards.requestAccessibilityAndOpenSettings(openSystemSettings: true)
            let prev = cachedAxTrusted
            cachedAxTrusted = trusted
            if trusted && !prev {
                installAltRightClickTapIfTrusted()
                card.markAccessibilityGrantedIfShowingPrompt()
                emitReady()
            } else {
                emitSelfTest()
            }
        case "translation_start":
            handleTranslationStart(cmd)
        case "copy_text":
            handleCopyTextCommand(cmd)
        case "start_screenshot":
            startScreenshotCapture(directTranslate: false)
        case "start_screenshot_translate":
            startScreenshotCapture(directTranslate: true)
        case "show_quick_toolbar":
            let pt = ScreenCoords.appKitToCg(point: NSEvent.mouseLocation)
            showContextlessToolbarAt(cgPoint: pt, trigger: "hotkey")
        case "pause_hotkey":
            hotkeyPaused = HelperUtils.getBool(cmd, "paused", false)
            hotkeyMgr.configure(config: config, paused: hotkeyPaused)
        case "pick_folder":
            handlePickFolderCommand(cmd)
        case "translation_delta":
            card.appendDelta(tokenId: HelperUtils.getString(cmd, "token", ""), delta: HelperUtils.getString(cmd, "delta", ""))
        case "translation_status":
            card.setStatus(tokenId: HelperUtils.getString(cmd, "token", ""), status: HelperUtils.getString(cmd, "status", ""))
        case "translation_done":
            card.completeTranslation(
                tokenId: HelperUtils.getString(cmd, "token", ""),
                fullText: HelperUtils.getString(cmd, "text", ""),
                truncated: HelperUtils.getBool(cmd, "truncated", false)
            )
        case "translation_error":
            handleTranslationError(cmd)
        case "obsidian_replace_done":
            handleObsidianReplaceDone(cmd)
        case "speak":
            tts.speak(
                text: HelperUtils.getString(cmd, "text", ""),
                preferredVoice: HelperUtils.getString(cmd, "voice", config.ttsVoice),
                rate: HelperUtils.getInt(cmd, "rate", config.ttsRate),
                volume: HelperUtils.getInt(cmd, "volume", config.ttsVolume),
                target: HelperUtils.getString(cmd, "target", "selection")
            )
        case "stop_speak":
            tts.stop()
        case "unload_sherpa":
            tts.unloadSherpa()
        case "dismiss":
            dismissAll(reason: "host-dismiss")
        case "preview_ui":
            showUiPreview()
        case "self_test":
            emitSelfTest()
        case "shutdown":
            shutdown()
        default:
            break
        }
    }

    private func applyConfiguration(_ cmd: [String: Any]) {
        config.apply(from: cmd)
        if let rawSherpa = cmd["sherpaTts"] {
            tts.configureSherpa(SherpaTtsSpec.fromDictionary(rawSherpa as? [String: Any]))
        }
        hotkeyMgr.configure(config: config, paused: hotkeyPaused)
        card.setLanguages(config.languages)
        pill.applyConfig(config)
        card.applyScale(toolbarScale: config.toolbarScale, fontScale: config.translationFontScale)
        let palette = config.activePalette ?? ThemePalette.forTheme(config.theme)
        card.applyPalette(palette)
        positionPreviewPillRelativeToCard()
        lastCheckedFgPid = 0
        if !config.enabled {
            dismissAll(reason: "disabled")
        }
    }

    private func handleTranslationStart(_ cmd: [String: Any]) {
        let token = HelperUtils.getString(cmd, "token", "")
        let sourceText = HelperUtils.getString(cmd, "sourceText", "")
        let sourceLabel = HelperUtils.getString(cmd, "sourceLabel", "自动检测")
        let targetCode = HelperUtils.getString(cmd, "targetCode", "zh-Hans")
        let targetLabel = HelperUtils.getString(cmd, "targetLabel", "简体中文")
        let canReplace = HelperUtils.getBool(cmd, "canReplace", false)
        let mode = HelperUtils.getString(cmd, "mode", "translate")

        if let session = screenshotSession, session.tokenId == token {
            if MacSystemGuards.isWorkstationLocked() {
                disposeScreenshotSession()
                card.clearVolatileSourceAndHide()
                emitCancelTranslation(token: token, reason: "workstation-locked")
                return
            }
            var screenshotEngine = HelperUtils.getString(cmd, "screenshotEngine", session.engine)
            if screenshotEngine.isEmpty { screenshotEngine = session.engine }
            let defaultAllow = isEngineSwitchAllowed(session: session, currentEngine: screenshotEngine)
            var allowSwitch = cmd.keys.contains("allowEngineSwitch")
                ? HelperUtils.getBool(cmd, "allowEngineSwitch", defaultAllow)
                : defaultAllow
            if session.blacklistedForVision && screenshotEngine == "local_ocr" {
                allowSwitch = false
            }
            let effectiveSource = !sourceText.isEmpty
                ? sourceText
                : (screenshotEngine == "local_ocr" ? session.ocrText : "")
            overlaySourcePid = 0
            pill.orderOut(nil)
            card.beginTranslation(
                tokenId: token,
                anchorCgRect: session.anchorCgRect,
                sourceLabel: sourceLabel,
                targetCode: targetCode,
                targetLabel: targetLabel,
                canReplace: false,
                sourceText: effectiveSource,
                mode: mode,
                isScreenshot: true,
                screenshotEngine: screenshotEngine,
                allowEngineSwitch: allowSwitch
            )
            return
        }

        let curFront = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)
        guard let tok = engine.getActiveTokenSnapshot(),
              engine.isTokenActive(token),
              tok.tokenId == token,
              !MacSystemGuards.isWorkstationLocked(),
              curFront?.pid == tok.pid || (tok.isObsidian && curFront?.isObsidian == true) else {
            if card.isVisible && card.activeTokenId == token {
                card.showError(tokenId: token, error: "当前选区已失效，请重新划选。", disableTargetPicker: true, errorAction: "none")
            }
            emitCancelTranslation(token: token, reason: "stale-before-card")
            return
        }
        overlaySourcePid = tok.pid
        pill.orderOut(nil)
        let anchor = resolveCardAnchor(tokenId: token, fallback: tok.anchorCgRect)
        card.beginTranslation(tokenId: token, anchorCgRect: anchor, sourceLabel: sourceLabel, targetCode: targetCode, targetLabel: targetLabel, canReplace: canReplace, sourceText: sourceText, mode: mode)
    }

    private func handleCopyTextCommand(_ cmd: [String: Any]) {
        let token = HelperUtils.getString(cmd, "token", "")
        let text = HelperUtils.getString(cmd, "text", "")
        if copyInFlightToken == token { copyInFlightToken = "" }

        let activeTok = engine.getActiveTokenSnapshot()
        let trigger = activeTok?.trigger ?? "none"
        let editability = activeTok?.editability ?? "unknown"
        if !pill.isVisible || token != pill.activeTokenId || !engine.isTokenActive(token) || MacSystemGuards.isWorkstationLocked() {
            if pill.isVisible && token == pill.activeTokenId {
                dismissPillAndTokenIfNoCard()
            }
            emitter.emitDiagnostic(event: "rejected", reason: "stale-or-locked-copy", processName: "obsidian", trigger: trigger, strategy: "obsidian", editability: editability)
            return
        }
        if text.isEmpty {
            dismissPillAndTokenIfNoCard()
            emitter.emitDiagnostic(event: "copy", reason: "empty-selection", processName: "obsidian", trigger: trigger, strategy: "obsidian", editability: editability)
            return
        }
        completeCopyAction(text: text, processName: "obsidian", trigger: trigger, strategy: "obsidian", editability: editability)
    }

    private func handlePickFolderCommand(_ cmd: [String: Any]) {
        let reqId = HelperUtils.getString(cmd, "requestId", "")
        let initialDir = HelperUtils.getString(cmd, "initialDir", "")
        if folderPickerInFlight {
            emitFolderPicked(requestId: reqId, path: nil)
            return
        }
        folderPickerInFlight = true
        defer { folderPickerInFlight = false }
        let picked = MacCaptureEngine.pickFolderDialog(initialDir: initialDir)
        emitFolderPicked(requestId: reqId, path: picked)
    }

    private func handleTranslationError(_ cmd: [String: Any]) {
        let errToken = HelperUtils.getString(cmd, "token", "")
        let errText = HelperUtils.getString(cmd, "error", "翻译失败")
        let errMode = HelperUtils.getString(cmd, "mode", "translate")
        var errAction = HelperUtils.getString(cmd, "errorAction", "none")
        var fallbackEngine = HelperUtils.getString(cmd, "fallbackEngine", "")
        let settingsTab = HelperUtils.getString(cmd, "settingsTab", "translation")

        if let session = screenshotSession, session.tokenId == errToken {
            if MacSystemGuards.isWorkstationLocked() {
                disposeScreenshotSession()
                card.clearVolatileSourceAndHide()
                return
            }
            if session.blacklistedForVision && fallbackEngine == "vision_llm" {
                fallbackEngine = ""
                if errAction == "switch_engine" { errAction = "none" }
            }
            if !card.isVisible || card.activeTokenId != errToken {
                overlaySourcePid = 0
                pill.orderOut(nil)
                card.beginScreenshotPending(
                    tokenId: errToken,
                    anchorCgRect: session.anchorCgRect,
                    statusText: "失败",
                    engine: session.engine,
                    allowEngineSwitch: isEngineSwitchAllowed(session: session, currentEngine: session.engine)
                )
            }
            card.showError(tokenId: errToken, error: errText, disableTargetPicker: false, errorAction: errAction, fallbackEngine: fallbackEngine, settingsTab: settingsTab)
            return
        }

        if !card.isVisible || card.activeTokenId != errToken {
            if !errToken.isEmpty,
               let activeTok = engine.getActiveTokenSnapshot(),
               activeTok.tokenId == errToken,
               !MacSystemGuards.isWorkstationLocked() {
                overlaySourcePid = activeTok.pid
                pill.orderOut(nil)
                let anchor = resolveCardAnchor(tokenId: errToken, fallback: activeTok.anchorCgRect)
                card.beginTranslation(tokenId: errToken, anchorCgRect: anchor, sourceLabel: "检测失败", targetCode: "zh-Hans", targetLabel: "简体中文", canReplace: false, sourceText: "", mode: errMode)
                card.showError(tokenId: errToken, error: errText, disableTargetPicker: true, errorAction: "none", fallbackEngine: "", settingsTab: settingsTab)
                return
            }
        }
        card.showError(tokenId: errToken, error: errText, disableTargetPicker: false, errorAction: errAction, fallbackEngine: fallbackEngine, settingsTab: settingsTab)
    }

    private func handleObsidianReplaceDone(_ cmd: [String: Any]) {
        let token = HelperUtils.getString(cmd, "token", "")
        let ok = HelperUtils.getBool(cmd, "ok", false)
        engine.endReplace(token, succeeded: ok)
        if ok {
            card.clearVolatileSourceAndHide()
            overlaySourcePid = 0
        } else {
            card.showReplaceError(HelperUtils.getString(cmd, "reason", "无法替换"))
        }
    }

    private func positionPreviewPillRelativeToCard() {
        guard previewMode, pill.isVisible, card.isVisible else { return }
        pill.closeHoverPopup()
        let screen = ScreenCoords.screen(containingAppKitPoint: card.frame.origin)
        let vis = screen.visibleFrame
        let pillX = max(vis.minX + 8, min(vis.maxX - pill.frame.width - 8, card.frame.minX))
        var pillY = card.frame.maxY + 10
        if pillY + pill.frame.height > vis.maxY - 8 {
            pillY = max(vis.minY + 8, card.frame.minY - pill.frame.height - 10)
        }
        pill.showTopMostNoActivate(origin: NSPoint(x: pillX, y: pillY))
    }

    private func showUiPreview() {
        disposeScreenshotSession()
        engine.invalidateActiveToken()
        previewMode = true
        overlaySourcePid = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)?.pid ?? 0
        let cgPt = ScreenCoords.appKitToCg(point: NSEvent.mouseLocation)
        let anchor = CGRect(x: cgPt.x, y: cgPt.y, width: 4, height: 24)
        card.showPreview(anchorCgRect: anchor)
        pill.showForOffer(tokenId: "preview", anchorCgRect: anchor)
        positionPreviewPillRelativeToCard()
    }

    private func dismissAll(reason: String) {
        selectAllSeq += 1
        previewMode = false
        copyInFlightToken = ""
        draggedCardToken = ""
        draggedCardAnchorCgRect = .zero
        let activeCardTok = card.isVisible ? card.activeTokenId : ""
        pill.closeHoverPopup()
        if pill.isVisible { pill.orderOut(nil) }
        disposeScreenshotSession()
        card.clearVolatileSourceAndHide()
        tts.stop()
        engine.invalidateActiveToken()
        overlaySourcePid = 0
        if !activeCardTok.isEmpty && activeCardTok != "preview" {
            emitCancelTranslation(token: activeCardTok, reason: reason)
        }
    }

    // MARK: Emitters

    private func emitReady() {
        let voices: [[String: Any]] = tts.getVoices().map { v in
            [
                "name": v.name,
                "culture": v.culture,
                "gender": v.gender,
            ]
        }
        ocrLanguages = MacVisionOcrEngine.availableLanguages()
        ocrAvailable = !ocrLanguages.isEmpty
        let axTrusted = MacSystemGuards.isAccessibilityTrusted(prompt: false)
        let scTrusted = MacSystemGuards.isScreenCaptureTrusted()
        cachedAxTrusted = axTrusted

        emitter.emit([
            "type": "ready",
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
            "version": "2.0.0-macos",
            "mouseHookActive": true,
            "kbdHookActive": hotkeyMgr.isActive,
            "accessibilityTrusted": axTrusted,
            "screenCaptureTrusted": scTrusted,
            "defaultPicturesDir": HelperUtils.picturesFolderPath(),
            "voices": voices,
            "ocrAvailable": ocrAvailable,
            "ocrLanguages": ocrLanguages,
        ])
    }

    private func emitSelfTest() {
        let front = MacSystemGuards.frontmostApp(obsidianPid: obsidianPid)
        let procName = front?.processName ?? ""
        emitter.emit([
            "type": "self_test_result",
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
            "mouseHookActive": true,
            "kbdHookActive": hotkeyMgr.isActive,
            "accessibilityTrusted": MacSystemGuards.isAccessibilityTrusted(prompt: false),
            "screenCaptureTrusted": MacSystemGuards.isScreenCaptureTrusted(),
            "foregroundProcess": procName,
            "foregroundBlacklisted": front.map { MacSystemGuards.isBlacklisted(config, app: $0) } ?? false,
            "foregroundTerminal": front.map { MacSystemGuards.isTerminal(config, app: $0) } ?? false,
            "voiceCount": tts.getVoices().count,
            "locked": MacSystemGuards.isWorkstationLocked(),
        ])
    }

    private func emitOffer(_ tok: SelectionToken) {
        emitter.emit([
            "type": "selection_offer",
            "token": tok.tokenId,
            "trigger": tok.trigger,
            "processName": tok.processName,
            "hwnd": formatHwnd(tok.pid),
            "pid": Int(tok.pid),
            "strategy": tok.strategy,
            "editability": tok.editability,
            "isObsidian": tok.isObsidian,
            "rect": [
                "x": Int(tok.anchorCgRect.origin.x.rounded()),
                "y": Int(tok.anchorCgRect.origin.y.rounded()),
                "w": Int(tok.anchorCgRect.size.width.rounded()),
                "h": Int(tok.anchorCgRect.size.height.rounded()),
            ],
        ])
    }

    private func emitActionClicked(
        token: String,
        action: String,
        text: String,
        processName: String,
        pid: pid_t,
        editability: String,
        strategy: String,
        isObsidian: Bool
    ) {
        emitter.emit([
            "type": "action_clicked",
            "token": token,
            "action": action,
            "text": text,
            "processName": processName,
            "hwnd": formatHwnd(pid),
            "editability": editability,
            "strategy": strategy,
            "isObsidian": isObsidian,
        ])
    }

    private func emitCancelTranslation(token: String, reason: String?) {
        var msg: [String: Any] = [
            "type": "cancel_translation",
            "token": token,
        ]
        if let reason = reason, !reason.isEmpty {
            msg["reason"] = reason
        }
        emitter.emit(msg)
    }

    private func emitFolderPicked(requestId: String, path: String?) {
        emitter.emit([
            "type": "folder_picked",
            "requestId": requestId,
            "ok": !(path ?? "").isEmpty,
            "path": path ?? "",
        ])
    }

    private func emitScreenshotResult(
        ok: Bool,
        cancelled: Bool,
        mode: String,
        savedPath: String,
        copiedToClipboard: Bool,
        width: Int,
        height: Int,
        reason: String
    ) {
        emitter.emit([
            "type": "screenshot_result",
            "ok": ok,
            "cancelled": cancelled,
            "mode": mode,
            "savedPath": savedPath,
            "copiedToClipboard": copiedToClipboard,
            "width": width,
            "height": height,
            "reason": reason,
        ])
    }

    private func formatHwnd(_ pid: pid_t) -> String {
        return String(format: "0x%X", Int64(pid))
    }

    // MARK: Shutdown

    private func shutdown() {
        guard !shuttingDown else { return }
        shuttingDown = true
        gestureTimer?.invalidate()
        focusTimer?.invalidate()
        watchdogTimer?.invalidate()
        axTrustTimer?.invalidate()
        sigTermSource?.cancel()
        sigIntSource?.cancel()

        if let m = globalMouseMonitor {
            NSEvent.removeMonitor(m)
            globalMouseMonitor = nil
        }
        if let k = globalKeyMonitor {
            NSEvent.removeMonitor(k)
            globalKeyMonitor = nil
        }
        removeEventTap()
        hotkeyMgr.unregisterAll()
        disposeScreenshotSession()
        tts.dispose()
        pill.closeHoverPopup()
        pill.orderOut(nil)
        card.closeSpeakMenu()
        card.closeLangPicker()
        card.orderOut(nil)
        emitter.flushAndStop(timeoutSeconds: 0.6)
        NSApp.terminate(nil)
    }
}

// MARK: - CLI Entry Point

private func printJsonAndExit(_ dict: [String: Any], exitCode: Int32) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       var line = String(data: data, encoding: .utf8) {
        line.append("\n")
        FileHandle.standardOutput.write(Data(line.utf8))
    }
    exit(exitCode)
}

let args = CommandLine.arguments
var parentPid: pid_t = 0
var obsidianPid: pid_t = 0
var probeOnly = false
var testOcrPath: String?
var testSherpaDir: String?

var idx = 1
while idx < args.count {
    let arg = args[idx]
    if arg == "--parent-pid" && idx + 1 < args.count {
        idx += 1
        parentPid = pid_t(Int32(args[idx]) ?? 0)
    } else if arg == "--obsidian-pid" && idx + 1 < args.count {
        idx += 1
        obsidianPid = pid_t(Int32(args[idx]) ?? 0)
    } else if arg == "--check" {
        probeOnly = true
    } else if arg == "--test-ocr" && idx + 1 < args.count {
        idx += 1
        testOcrPath = args[idx]
    } else if arg == "--test-sherpa-dlopen" && idx + 1 < args.count {
        idx += 1
        testSherpaDir = args[idx]
    }
    idx += 1
}

if let ocrPath = testOcrPath {
    let res = MacVisionOcrEngine.recognizeFile(path: ocrPath, preferredLanguage: "auto")
    printJsonAndExit([
        "ok": res.ok,
        "text": res.text,
        "languageTag": res.languageTag,
        "error": res.error,
    ], exitCode: res.ok ? 0 : 1)
}

if let sherpaDir = testSherpaDir {
    let res = SherpaTtsBackend.testDlopen(runtimeDir: sherpaDir)
    printJsonAndExit([
        "ok": res.ok,
        "symbols": res.symbols,
        "error": res.error,
    ], exitCode: res.ok ? 0 : 1)
}

if probeOnly {
    let tts = MacTtsEngine()
    let ocrLangs = MacVisionOcrEngine.availableLanguages()
    let info: [String: Any] = [
        "ok": true,
        "pid": Int(ProcessInfo.processInfo.processIdentifier),
        "voiceCount": tts.getVoices().count,
        "locked": MacSystemGuards.isWorkstationLocked(),
        "accessibilityTrusted": MacSystemGuards.isAccessibilityTrusted(prompt: false),
        "screenCaptureTrusted": MacSystemGuards.isScreenCaptureTrusted(),
        "ocrAvailable": !ocrLangs.isEmpty,
    ]
    tts.dispose()
    printJsonAndExit(info, exitCode: 0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = HelperController(parentPid: parentPid, obsidianPid: obsidianPid)
withExtendedLifetime(controller) {
    app.run()
}

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace SelectionHelper
{
    internal sealed class SherpaTtsSpec
    {
        public bool Enabled;
        public string ModelId = "";
        public string RuntimeDir = "";
        public string Family = "kokoro";
        public string ModelPath = "";
        public string VoicesPath = "";
        public string TokensPath = "";
        public string DataDir = "";
        public string LexiconPath = "";
        public string VocoderPath = "";
        public string RuleFsts = "";
        public string RuleFars = "";
        public int SpeakerId = -1;
        public int ZhSpeakerId = 0;
        public int EnSpeakerId = 0;
        public int Threads = 2;
        public int IdleUnloadSec = 300;

        public bool IsRunnable()
        {
            return Enabled &&
                !string.IsNullOrEmpty(RuntimeDir) &&
                !string.IsNullOrEmpty(ModelPath) &&
                !string.IsNullOrEmpty(TokensPath) &&
                File.Exists(ModelPath) &&
                File.Exists(TokensPath);
        }

        public string ComputeCacheKey()
        {
            return string.Join("|", new string[]
            {
                RuntimeDir ?? "",
                Family ?? "",
                ModelPath ?? "",
                VoicesPath ?? "",
                TokensPath ?? "",
                DataDir ?? "",
                LexiconPath ?? "",
                VocoderPath ?? "",
                RuleFsts ?? "",
                RuleFars ?? "",
                Threads.ToString()
            });
        }
    }

    internal sealed class SherpaStatusInfo
    {
        public bool Ready;
        public bool Loaded;
        public string ModelId = "";
        public int NumSpeakers;
        public int SampleRate;
        public string Error = "";
    }

    /// <summary>
    /// 100% offline CPU neural TTS engine powered by Sherpa-ONNX v1.13.8 C API (sherpa-onnx-c-api.dll).
    /// Features:
    /// - Dynamic LoadLibraryExW loading (zero startup overhead when Sherpa is not installed)
    /// - Full UTF-8 unmanaged string marshalling (safe for Chinese paths and Chinese text under .NET 4.8)
    /// - Lazy warm model caching with automatic idle unload (default 5 minutes)
    /// - Punctuation-aware sentence chunking + producer/consumer streaming into WaveOutPlayer
    /// - Sub-10ms cancellation via generation ID + progress callback abort + waveOutReset
    /// </summary>
    internal sealed class SherpaTtsBackend : IDisposable
    {
        private const uint LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR = 0x00000100;
        private const uint LOAD_LIBRARY_SEARCH_DEFAULT_DIRS = 0x00001000;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
        private static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool FreeLibrary(IntPtr hModule);

        // ============================================================
        // Exact v1.13.8 Sherpa-ONNX C API structs (IntPtr for UTF-8 char*)
        // ============================================================

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaVitsConfig
        {
            public IntPtr Model;
            public IntPtr Lexicon;
            public IntPtr Tokens;
            public IntPtr DataDir;
            public float NoiseScale;
            public float NoiseScaleW;
            public float LengthScale;
            public IntPtr DictDir;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaMatchaConfig
        {
            public IntPtr AcousticModel;
            public IntPtr Vocoder;
            public IntPtr Lexicon;
            public IntPtr Tokens;
            public IntPtr DataDir;
            public float NoiseScale;
            public float LengthScale;
            public IntPtr DictDir;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaKokoroConfig
        {
            public IntPtr Model;
            public IntPtr Voices;
            public IntPtr Tokens;
            public IntPtr DataDir;
            public float LengthScale;
            public IntPtr DictDir;
            public IntPtr Lexicon;
            public IntPtr Lang;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaKittenConfig
        {
            public IntPtr Model;
            public IntPtr Voices;
            public IntPtr Tokens;
            public IntPtr DataDir;
            public float LengthScale;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaZipvoiceConfig
        {
            public IntPtr Tokens;
            public IntPtr Encoder;
            public IntPtr Decoder;
            public IntPtr Vocoder;
            public IntPtr DataDir;
            public IntPtr Lexicon;
            public float FeatScale;
            public float TShift;
            public float TargetRms;
            public float GuidanceScale;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaPocketConfig
        {
            public IntPtr LmFlow;
            public IntPtr LmMain;
            public IntPtr Encoder;
            public IntPtr Decoder;
            public IntPtr TextConditioner;
            public IntPtr VocabJson;
            public IntPtr TokenScoresJson;
            public int VoiceEmbeddingCacheCapacity;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaSupertonicConfig
        {
            public IntPtr DurationPredictor;
            public IntPtr TextEncoder;
            public IntPtr VectorEstimator;
            public IntPtr Vocoder;
            public IntPtr TtsJson;
            public IntPtr UnicodeIndexer;
            public IntPtr VoiceStyle;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaTtsModelConfig
        {
            public SherpaVitsConfig Vits;
            public int NumThreads;
            public int Debug;
            public IntPtr Provider;
            public SherpaMatchaConfig Matcha;
            public SherpaKokoroConfig Kokoro;
            public SherpaKittenConfig Kitten;
            public SherpaZipvoiceConfig Zipvoice;
            public SherpaPocketConfig Pocket;
            public SherpaSupertonicConfig Supertonic;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaTtsConfig
        {
            public SherpaTtsModelConfig Model;
            public IntPtr RuleFsts;
            public int MaxNumSentences;
            public IntPtr RuleFars;
            public float SilenceScale;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaGenerationConfig
        {
            public float SilenceScale;
            public float Speed;
            public int Sid;
            public IntPtr ReferenceAudio;
            public int ReferenceAudioLen;
            public int ReferenceSampleRate;
            public IntPtr ReferenceText;
            public int NumSteps;
            public IntPtr Extra;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SherpaGeneratedAudio
        {
            public IntPtr Samples;
            public int N;
            public int SampleRate;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int ProgressCallbackWithArg(IntPtr samples, int n, float progress, IntPtr arg);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate IntPtr CreateOfflineTtsFn(ref SherpaTtsConfig config);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void DestroyOfflineTtsFn(IntPtr tts);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int OfflineTtsSampleRateFn(IntPtr tts);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int OfflineTtsNumSpeakersFn(IntPtr tts);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate IntPtr OfflineTtsGenerateWithConfigFn(
            IntPtr tts,
            byte[] utf8Text,
            ref SherpaGenerationConfig config,
            ProgressCallbackWithArg callback,
            IntPtr arg);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate IntPtr OfflineTtsGenerateFn(IntPtr tts, byte[] utf8Text, int sid, float speed);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void DestroyGeneratedAudioFn(IntPtr audio);

        private sealed class Utf8Arena : IDisposable
        {
            private readonly List<IntPtr> _ptrs = new List<IntPtr>();

            public IntPtr Alloc(string s)
            {
                string val = s ?? "";
                byte[] bytes = Encoding.UTF8.GetBytes(val);
                IntPtr ptr = Marshal.AllocHGlobal(bytes.Length + 1);
                if (bytes.Length > 0)
                {
                    Marshal.Copy(bytes, 0, ptr, bytes.Length);
                }
                Marshal.WriteByte(ptr, bytes.Length, 0);
                _ptrs.Add(ptr);
                return ptr;
            }

            public void Dispose()
            {
                for (int i = 0; i < _ptrs.Count; i++)
                {
                    try { Marshal.FreeHGlobal(_ptrs[i]); } catch { }
                }
                _ptrs.Clear();
            }
        }

        private sealed class PcmChunk
        {
            public byte[] PcmBytes;
            public int SampleRate;
        }

        private readonly object _configLock = new object();
        private readonly object _engineLock = new object();
        private readonly object _playbackLock = new object();
        private readonly System.Threading.Timer _idleTimer;

        private SherpaTtsSpec _spec = new SherpaTtsSpec();
        private IntPtr _dllHandle = IntPtr.Zero;
        private string _loadedDllPath = "";
        private CreateOfflineTtsFn _fnCreate;
        private DestroyOfflineTtsFn _fnDestroy;
        private OfflineTtsSampleRateFn _fnSampleRate;
        private OfflineTtsNumSpeakersFn _fnNumSpeakers;
        private OfflineTtsGenerateWithConfigFn _fnGenerateWithConfig;
        private OfflineTtsGenerateFn _fnGenerateLegacy;
        private DestroyGeneratedAudioFn _fnDestroyAudio;

        private IntPtr _ttsHandle = IntPtr.Zero;
        private string _loadedModelKey = "";
        private volatile bool _loadedFlag;
        private volatile int _loadedNumSpeakers;
        private volatile int _loadedSampleRate;
        private volatile string _lastError = "";
        private long _lastUsedTicksUtc;
        private int _unloadQueued;

        private long _generationId;
        private CancellationTokenSource _activeCts;
        private WaveOutPlayer _activePlayer;
        private string _activeTarget = "";
        private volatile bool _isSpeaking;
        private volatile bool _disposed;

        public event Action<string, string, string> StateChanged;
        public event Action<SherpaStatusInfo> StatusChanged;

        public SherpaTtsBackend()
        {
            _idleTimer = new System.Threading.Timer(OnIdleTick, null, 30000, 30000);
        }

        public bool IsConfiguredAndRunnable
        {
            get
            {
                if (_disposed) return false;
                lock (_configLock)
                {
                    return _spec != null && _spec.IsRunnable();
                }
            }
        }

        public SherpaStatusInfo GetStatusSnapshot()
        {
            SherpaTtsSpec snapSpec;
            lock (_configLock)
            {
                snapSpec = _spec;
            }
            SherpaStatusInfo info = new SherpaStatusInfo();
            info.Ready = !_disposed && snapSpec != null && snapSpec.IsRunnable();
            info.Loaded = _loadedFlag;
            info.ModelId = (snapSpec != null && snapSpec.ModelId != null) ? snapSpec.ModelId : "";
            info.NumSpeakers = _loadedNumSpeakers;
            info.SampleRate = _loadedSampleRate;
            info.Error = _lastError ?? "";
            return info;
        }

        /// <summary>
        /// UI-thread-safe: updates config under fast _configLock and never blocks on _engineLock.
        /// Only tears down the native ONNX session asynchronously when the model cache key changes or is disabled.
        /// </summary>
        public void Configure(SherpaTtsSpec spec)
        {
            SherpaTtsSpec next = spec ?? new SherpaTtsSpec();
            bool shouldUnload = false;
            lock (_configLock)
            {
                string prevKey = _spec != null ? _spec.ComputeCacheKey() : "";
                string nextKey = next.ComputeCacheKey();
                _spec = next;
                if (!next.IsRunnable() || !string.Equals(prevKey, nextKey, StringComparison.Ordinal))
                {
                    shouldUnload = true;
                }
                _lastError = "";
            }
            if (shouldUnload)
            {
                Stop();
                QueueBackgroundUnload();
            }
            EmitStatus();
        }

        /// <summary>
        /// UI-thread-safe: cancels active synthesis immediately and unloads ONNX session on a background thread.
        /// Emits sherpa_status (loaded=false) once native handles are released.
        /// </summary>
        public void UnloadModel()
        {
            Stop();
            QueueBackgroundUnload();
        }

        private void QueueBackgroundUnload()
        {
            if (Interlocked.Exchange(ref _unloadQueued, 1) != 0) return;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    while (true)
                    {
                        Interlocked.Exchange(ref _unloadQueued, 0);
                        lock (_engineLock)
                        {
                            DestroyTtsHandleLocked();
                        }
                        EmitStatus();
                        if (Interlocked.CompareExchange(ref _unloadQueued, 0, 0) == 0) break;
                    }
                }
                catch { }
            });
        }

        public void Stop()
        {
            StopInternal(true);
        }

        public void StopSilent()
        {
            StopInternal(false);
        }

        private void StopInternal(bool emitIdle)
        {
            CancellationTokenSource oldCts = null;
            WaveOutPlayer oldPlayer = null;
            string prevTarget = "";
            bool wasSpeaking = _isSpeaking;

            lock (_playbackLock)
            {
                Interlocked.Increment(ref _generationId);
                oldCts = _activeCts;
                _activeCts = null;
                oldPlayer = _activePlayer;
                _activePlayer = null;
                prevTarget = _activeTarget;
                _activeTarget = "";
                _isSpeaking = false;
            }

            if (oldCts != null)
            {
                try { oldCts.Cancel(); } catch { }
            }
            if (oldPlayer != null)
            {
                try { oldPlayer.StopAndClose(); } catch { }
            }
            if (emitIdle && wasSpeaking)
            {
                EmitState("idle", "", prevTarget);
            }
        }

        /// <summary>
        /// Starts asynchronous neural synthesis + streaming playback.
        /// If loading/synthesis fails before any audio plays, invokes `onFallback` so caller can fall back to System.Speech.
        /// </summary>
        public bool Speak(string text, int rate, int volume, string target, Action<string> onFallback)
        {
            string normalizedTarget = string.IsNullOrEmpty(target) ? "selection" : target;
            if (string.IsNullOrWhiteSpace(text))
            {
                Stop();
                EmitState("idle", "", "");
                return true;
            }

            SherpaTtsSpec activeSpec;
            lock (_configLock)
            {
                if (_disposed || _spec == null || !_spec.IsRunnable()) return false;
                activeSpec = _spec;
            }

            string cleaned = text.Trim();
            if (cleaned.Length > 4000) cleaned = cleaned.Substring(0, 4000);
            List<string> chunks = SplitIntoSentences(cleaned, 150);
            if (chunks.Count == 0)
            {
                EmitState("idle", "", "");
                return true;
            }

            float speed = MapRateToSpeed(rate);
            int clampedVol = HelperUtils.Clamp(volume, 0, 100);

            // Cancel any previous playback cleanly before starting the new generation.
            StopInternal(false);

            CancellationTokenSource cts = new CancellationTokenSource();
            WaveOutPlayer player = new WaveOutPlayer();
            long myGen;
            lock (_playbackLock)
            {
                myGen = Interlocked.Increment(ref _generationId);
                _activeCts = cts;
                _activePlayer = player;
                _activeTarget = normalizedTarget;
                _isSpeaking = true;
            }

            EmitState("speaking", "", normalizedTarget);

            Thread worker = new Thread(delegate()
            {
                RunSpeakPipeline(myGen, activeSpec, chunks, speed, clampedVol, normalizedTarget, cts, player, onFallback);
            });
            worker.IsBackground = true;
            worker.Name = "SherpaTtsWorker";
            worker.Start();
            return true;
        }

        private void RunSpeakPipeline(
            long myGen,
            SherpaTtsSpec spec,
            List<string> chunks,
            float speed,
            int volume,
            string target,
            CancellationTokenSource cts,
            WaveOutPlayer player,
            Action<string> onFallback)
        {
            bool anyAudioQueued = false;
            string fatalError = "";
            BlockingCollection<PcmChunk> queue = new BlockingCollection<PcmChunk>(3);
            Thread playbackThread = null;

            try
            {
                if (cts.IsCancellationRequested || !IsCurrentGen(myGen)) return;

                // Ensure native DLL & ONNX model are loaded (serialized under _engineLock)
                string loadErr;
                int numSpeakers;
                if (!EnsureModelLoaded(spec, out numSpeakers, out loadErr))
                {
                    fatalError = loadErr;
                    return;
                }
                if (cts.IsCancellationRequested || !IsCurrentGen(myGen)) return;

                // Start consumer playback thread so sentence 1 plays immediately while sentence 2 synthesizes.
                playbackThread = new Thread(delegate()
                {
                    try
                    {
                        bool opened = false;
                        foreach (PcmChunk item in queue.GetConsumingEnumerable(cts.Token))
                        {
                            if (cts.IsCancellationRequested || !IsCurrentGen(myGen)) break;
                            if (!opened)
                            {
                                if (!player.Open(item.SampleRate))
                                {
                                    fatalError = "无法打开系统音频输出设备 (waveOutOpen)";
                                    try { cts.Cancel(); } catch { }
                                    break;
                                }
                                opened = true;
                            }
                            anyAudioQueued = true;
                            if (!player.EnqueueBuffer(item.PcmBytes, cts.Token.WaitHandle, 2))
                            {
                                break;
                            }
                        }
                        if (opened && !cts.IsCancellationRequested && IsCurrentGen(myGen))
                        {
                            player.Drain(cts.Token.WaitHandle);
                        }
                    }
                    catch (OperationCanceledException)
                    {
                    }
                    catch (Exception ex)
                    {
                        if (!cts.IsCancellationRequested)
                        {
                            fatalError = ex.Message;
                        }
                    }
                    finally
                    {
                        try { player.StopAndClose(); } catch { }
                    }
                });
                playbackThread.IsBackground = true;
                playbackThread.Name = "SherpaTtsPlayback";
                playbackThread.Start();

                for (int i = 0; i < chunks.Count; i++)
                {
                    if (cts.IsCancellationRequested || !IsCurrentGen(myGen)) break;
                    string sentence = chunks[i];
                    int sid = ResolveSpeakerId(spec, sentence, numSpeakers);

                    float[] samples;
                    int sr;
                    string genErr;
                    if (!SynthesizeSentence(sentence, sid, speed, cts.Token, out samples, out sr, out genErr))
                    {
                        if (!cts.IsCancellationRequested && !string.IsNullOrEmpty(genErr))
                        {
                            fatalError = genErr;
                        }
                        break;
                    }

                    if (cts.IsCancellationRequested || !IsCurrentGen(myGen)) break;
                    if (samples == null || samples.Length == 0 || sr <= 0) continue;

                    PcmChunk chunk = new PcmChunk();
                    chunk.PcmBytes = WaveOutPlayer.ConvertFloatToPcm16(samples, samples.Length, volume);
                    chunk.SampleRate = sr;
                    if (chunk.PcmBytes.Length > 0)
                    {
                        try
                        {
                            queue.Add(chunk, cts.Token);
                        }
                        catch (OperationCanceledException)
                        {
                            break;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                if (!cts.IsCancellationRequested)
                {
                    fatalError = ex.Message;
                }
            }
            finally
            {
                try { queue.CompleteAdding(); } catch { }
                if (playbackThread != null)
                {
                    try { playbackThread.Join(15000); } catch { }
                }
                HelperUtils.SafeDispose(player);
                HelperUtils.SafeDispose(queue);

                bool wasCurrent = false;
                lock (_playbackLock)
                {
                    if (Interlocked.Read(ref _generationId) == myGen)
                    {
                        wasCurrent = true;
                        _activeCts = null;
                        _activePlayer = null;
                        _activeTarget = "";
                        _isSpeaking = false;
                    }
                }
                HelperUtils.SafeDispose(cts);

                if (wasCurrent)
                {
                    if (!string.IsNullOrEmpty(fatalError))
                    {
                        _lastError = fatalError;
                        EmitStatus();
                        if (!anyAudioQueued && onFallback != null)
                        {
                            onFallback(fatalError);
                        }
                        else
                        {
                            EmitState("error", fatalError, target);
                        }
                    }
                    else
                    {
                        EmitState("idle", "", target);
                    }
                }
            }
        }

        private bool IsCurrentGen(long myGen)
        {
            return Interlocked.Read(ref _generationId) == myGen;
        }

        private bool EnsureModelLoaded(SherpaTtsSpec spec, out int numSpeakers, out string error)
        {
            numSpeakers = 1;
            error = "";

            lock (_engineLock)
            {
                if (_disposed)
                {
                    error = "Sherpa TTS 已释放";
                    return false;
                }
                string cacheKey = spec.ComputeCacheKey();
                if (_ttsHandle != IntPtr.Zero && string.Equals(_loadedModelKey, cacheKey, StringComparison.Ordinal))
                {
                    Interlocked.Exchange(ref _lastUsedTicksUtc, DateTime.UtcNow.Ticks);
                    numSpeakers = _loadedNumSpeakers;
                    return true;
                }

                DestroyTtsHandleLocked();

                string dllErr;
                if (!EnsureDllLoadedLocked(spec.RuntimeDir, out dllErr))
                {
                    _lastError = dllErr;
                    error = dllErr;
                    return false;
                }

                IntPtr handle = CreateNativeTtsLocked(spec, out error);
                if (handle == IntPtr.Zero)
                {
                    if (string.IsNullOrEmpty(error))
                    {
                        error = "Sherpa-ONNX 模型初始化失败（请检查模型文件是否完整）";
                    }
                    _lastError = error;
                    return false;
                }

                // Verify spec did not change while loading
                string liveKey;
                lock (_configLock)
                {
                    liveKey = (_spec != null && _spec.IsRunnable()) ? _spec.ComputeCacheKey() : "";
                }
                if (!string.Equals(liveKey, cacheKey, StringComparison.Ordinal))
                {
                    try { if (_fnDestroy != null) _fnDestroy(handle); } catch { }
                    error = "模型配置已变更";
                    return false;
                }

                _ttsHandle = handle;
                _loadedModelKey = cacheKey;
                _loadedSampleRate = _fnSampleRate != null ? _fnSampleRate(handle) : 24000;
                _loadedNumSpeakers = _fnNumSpeakers != null ? Math.Max(1, _fnNumSpeakers(handle)) : 1;
                _loadedFlag = true;
                Interlocked.Exchange(ref _lastUsedTicksUtc, DateTime.UtcNow.Ticks);
                _lastError = "";

                numSpeakers = _loadedNumSpeakers;
            }
            EmitStatus();
            return true;
        }

        private bool EnsureDllLoadedLocked(string runtimeDir, out string error)
        {
            error = "";
            string dllPath = Path.Combine(runtimeDir, "sherpa-onnx-c-api.dll");
            if (!File.Exists(dllPath))
            {
                error = "未找到 Sherpa-ONNX 运行时 DLL：" + dllPath;
                return false;
            }
            if (_dllHandle != IntPtr.Zero && string.Equals(_loadedDllPath, dllPath, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            // If switching runtime dirs, release previous model first (keep old DLL only if same path)
            DestroyTtsHandleLocked();
            if (_dllHandle != IntPtr.Zero)
            {
                try { FreeLibrary(_dllHandle); } catch { }
                _dllHandle = IntPtr.Zero;
                _loadedDllPath = "";
            }

            IntPtr mod = LoadLibraryExW(dllPath, IntPtr.Zero, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
            if (mod == IntPtr.Zero)
            {
                int winErr = Marshal.GetLastWin32Error();
                error = "加载 sherpa-onnx-c-api.dll 失败 (Win32 错误码 " + winErr + ")";
                return false;
            }

            try
            {
                _fnCreate = GetExport<CreateOfflineTtsFn>(mod, "SherpaOnnxCreateOfflineTts");
                _fnDestroy = GetExport<DestroyOfflineTtsFn>(mod, "SherpaOnnxDestroyOfflineTts");
                _fnSampleRate = GetExport<OfflineTtsSampleRateFn>(mod, "SherpaOnnxOfflineTtsSampleRate");
                _fnNumSpeakers = GetExport<OfflineTtsNumSpeakersFn>(mod, "SherpaOnnxOfflineTtsNumSpeakers");
                _fnGenerateWithConfig = TryGetExport<OfflineTtsGenerateWithConfigFn>(mod, "SherpaOnnxOfflineTtsGenerateWithConfig");
                _fnGenerateLegacy = TryGetExport<OfflineTtsGenerateFn>(mod, "SherpaOnnxOfflineTtsGenerate");
                _fnDestroyAudio = GetExport<DestroyGeneratedAudioFn>(mod, "SherpaOnnxDestroyOfflineTtsGeneratedAudio");

                if (_fnGenerateWithConfig == null && _fnGenerateLegacy == null)
                {
                    throw new InvalidOperationException("sherpa-onnx-c-api.dll 缺少语音合成导出函数");
                }

                _dllHandle = mod;
                _loadedDllPath = dllPath;
                return true;
            }
            catch (Exception ex)
            {
                try { FreeLibrary(mod); } catch { }
                error = "Sherpa-ONNX DLL 符号绑定失败：" + ex.Message;
                return false;
            }
        }

        private static T GetExport<T>(IntPtr module, string name) where T : class
        {
            T fn = TryGetExport<T>(module, name);
            if (fn == null) throw new EntryPointNotFoundException("Missing export: " + name);
            return fn;
        }

        private static T TryGetExport<T>(IntPtr module, string name) where T : class
        {
            IntPtr proc = GetProcAddress(module, name);
            if (proc == IntPtr.Zero) return null;
            return Marshal.GetDelegateForFunctionPointer(proc, typeof(T)) as T;
        }

        private IntPtr CreateNativeTtsLocked(SherpaTtsSpec spec, out string error)
        {
            error = "";
            using (Utf8Arena arena = new Utf8Arena())
            {
                SherpaTtsConfig cfg = new SherpaTtsConfig();
                IntPtr empty = arena.Alloc("");

                // Zero-safe defaults for every nested model family so Sherpa never dereferences null pointers
                cfg.Model.Vits.Model = empty;
                cfg.Model.Vits.Lexicon = empty;
                cfg.Model.Vits.Tokens = empty;
                cfg.Model.Vits.DataDir = empty;
                cfg.Model.Vits.NoiseScale = 0.667f;
                cfg.Model.Vits.NoiseScaleW = 0.8f;
                cfg.Model.Vits.LengthScale = 1.0f;
                cfg.Model.Vits.DictDir = empty;

                cfg.Model.Matcha.AcousticModel = empty;
                cfg.Model.Matcha.Vocoder = empty;
                cfg.Model.Matcha.Lexicon = empty;
                cfg.Model.Matcha.Tokens = empty;
                cfg.Model.Matcha.DataDir = empty;
                cfg.Model.Matcha.NoiseScale = 0.667f;
                cfg.Model.Matcha.LengthScale = 1.0f;
                cfg.Model.Matcha.DictDir = empty;

                cfg.Model.Kokoro.Model = empty;
                cfg.Model.Kokoro.Voices = empty;
                cfg.Model.Kokoro.Tokens = empty;
                cfg.Model.Kokoro.DataDir = empty;
                cfg.Model.Kokoro.LengthScale = 1.0f;
                cfg.Model.Kokoro.DictDir = empty;
                cfg.Model.Kokoro.Lexicon = empty;
                cfg.Model.Kokoro.Lang = empty;

                cfg.Model.Kitten.Model = empty;
                cfg.Model.Kitten.Voices = empty;
                cfg.Model.Kitten.Tokens = empty;
                cfg.Model.Kitten.DataDir = empty;
                cfg.Model.Kitten.LengthScale = 1.0f;

                cfg.Model.Zipvoice.Tokens = empty;
                cfg.Model.Zipvoice.Encoder = empty;
                cfg.Model.Zipvoice.Decoder = empty;
                cfg.Model.Zipvoice.Vocoder = empty;
                cfg.Model.Zipvoice.DataDir = empty;
                cfg.Model.Zipvoice.Lexicon = empty;
                cfg.Model.Zipvoice.FeatScale = 0.1f;
                cfg.Model.Zipvoice.TShift = 0.5f;
                cfg.Model.Zipvoice.TargetRms = 0.1f;
                cfg.Model.Zipvoice.GuidanceScale = 1.0f;

                cfg.Model.Pocket.LmFlow = empty;
                cfg.Model.Pocket.LmMain = empty;
                cfg.Model.Pocket.Encoder = empty;
                cfg.Model.Pocket.Decoder = empty;
                cfg.Model.Pocket.TextConditioner = empty;
                cfg.Model.Pocket.VocabJson = empty;
                cfg.Model.Pocket.TokenScoresJson = empty;
                cfg.Model.Pocket.VoiceEmbeddingCacheCapacity = 50;

                cfg.Model.Supertonic.DurationPredictor = empty;
                cfg.Model.Supertonic.TextEncoder = empty;
                cfg.Model.Supertonic.VectorEstimator = empty;
                cfg.Model.Supertonic.Vocoder = empty;
                cfg.Model.Supertonic.TtsJson = empty;
                cfg.Model.Supertonic.UnicodeIndexer = empty;
                cfg.Model.Supertonic.VoiceStyle = empty;

                int threads = spec.Threads > 0 ? spec.Threads : 2;
                cfg.Model.NumThreads = HelperUtils.Clamp(threads, 1, 16);
                cfg.Model.Debug = 0;
                cfg.Model.Provider = arena.Alloc("cpu");

                cfg.RuleFsts = arena.Alloc(spec.RuleFsts ?? "");
                cfg.MaxNumSentences = 1;
                cfg.RuleFars = arena.Alloc(spec.RuleFars ?? "");
                cfg.SilenceScale = 0.2f;

                string family = (spec.Family ?? "vits").Trim().ToLowerInvariant();
                if (family == "kokoro")
                {
                    cfg.Model.Kokoro.Model = arena.Alloc(spec.ModelPath);
                    cfg.Model.Kokoro.Voices = arena.Alloc(spec.VoicesPath);
                    cfg.Model.Kokoro.Tokens = arena.Alloc(spec.TokensPath);
                    cfg.Model.Kokoro.DataDir = arena.Alloc(spec.DataDir);
                    cfg.Model.Kokoro.Lexicon = arena.Alloc(spec.LexiconPath);
                }
                else if (family == "kitten")
                {
                    cfg.Model.Kitten.Model = arena.Alloc(spec.ModelPath);
                    cfg.Model.Kitten.Voices = arena.Alloc(spec.VoicesPath);
                    cfg.Model.Kitten.Tokens = arena.Alloc(spec.TokensPath);
                    cfg.Model.Kitten.DataDir = arena.Alloc(spec.DataDir);
                }
                else if (family == "matcha")
                {
                    cfg.Model.Matcha.AcousticModel = arena.Alloc(spec.ModelPath);
                    cfg.Model.Matcha.Vocoder = arena.Alloc(spec.VocoderPath);
                    cfg.Model.Matcha.Lexicon = arena.Alloc(spec.LexiconPath);
                    cfg.Model.Matcha.Tokens = arena.Alloc(spec.TokensPath);
                    cfg.Model.Matcha.DataDir = arena.Alloc(spec.DataDir);
                }
                else
                {
                    cfg.Model.Vits.Model = arena.Alloc(spec.ModelPath);
                    cfg.Model.Vits.Lexicon = arena.Alloc(spec.LexiconPath);
                    cfg.Model.Vits.Tokens = arena.Alloc(spec.TokensPath);
                    cfg.Model.Vits.DataDir = arena.Alloc(spec.DataDir);
                }

                try
                {
                    return _fnCreate(ref cfg);
                }
                catch (Exception ex)
                {
                    error = "创建 Sherpa-ONNX TTS 实例异常：" + ex.Message;
                    return IntPtr.Zero;
                }
            }
        }

        private bool SynthesizeSentence(
            string sentence,
            int sid,
            float speed,
            CancellationToken cancelToken,
            out float[] samples,
            out int sampleRate,
            out string error)
        {
            samples = null;
            sampleRate = 0;
            error = "";

            byte[] utf8 = Encoding.UTF8.GetBytes(sentence);
            byte[] utf8Z = new byte[utf8.Length + 1];
            Buffer.BlockCopy(utf8, 0, utf8Z, 0, utf8.Length);
            utf8Z[utf8.Length] = 0;

            lock (_engineLock)
            {
                if (_disposed || _ttsHandle == IntPtr.Zero)
                {
                    error = "模型已卸载";
                    return false;
                }
                if (cancelToken.IsCancellationRequested) return false;

                Interlocked.Exchange(ref _lastUsedTicksUtc, DateTime.UtcNow.Ticks);
                IntPtr audioPtr = IntPtr.Zero;

                try
                {
                    if (_fnGenerateWithConfig != null)
                    {
                        ProgressCallbackWithArg cb = delegate(IntPtr cbSamples, int cbN, float cbProg, IntPtr cbArg)
                        {
                            return cancelToken.IsCancellationRequested ? 0 : 1;
                        };
                        GCHandle cbPin = GCHandle.Alloc(cb);
                        try
                        {
                            SherpaGenerationConfig genCfg = new SherpaGenerationConfig();
                            genCfg.SilenceScale = 0.2f;
                            genCfg.Speed = speed;
                            genCfg.Sid = sid;
                            genCfg.ReferenceAudio = IntPtr.Zero;
                            genCfg.ReferenceAudioLen = 0;
                            genCfg.ReferenceSampleRate = 0;
                            genCfg.ReferenceText = IntPtr.Zero;
                            genCfg.NumSteps = 5;
                            genCfg.Extra = IntPtr.Zero;

                            audioPtr = _fnGenerateWithConfig(_ttsHandle, utf8Z, ref genCfg, cb, IntPtr.Zero);
                        }
                        finally
                        {
                            cbPin.Free();
                        }
                    }
                    else
                    {
                        audioPtr = _fnGenerateLegacy(_ttsHandle, utf8Z, sid, speed);
                    }

                    if (audioPtr == IntPtr.Zero)
                    {
                        if (!cancelToken.IsCancellationRequested)
                        {
                            error = "语音合成返回空音频";
                        }
                        return false;
                    }

                    SherpaGeneratedAudio audio = (SherpaGeneratedAudio)Marshal.PtrToStructure(audioPtr, typeof(SherpaGeneratedAudio));
                    if (audio.Samples != IntPtr.Zero && audio.N > 0 && audio.SampleRate > 0)
                    {
                        samples = new float[audio.N];
                        Marshal.Copy(audio.Samples, samples, 0, audio.N);
                        sampleRate = audio.SampleRate;
                    }
                    else
                    {
                        samples = new float[0];
                        sampleRate = audio.SampleRate;
                    }
                    Interlocked.Exchange(ref _lastUsedTicksUtc, DateTime.UtcNow.Ticks);
                    return true;
                }
                catch (Exception ex)
                {
                    error = "Sherpa-ONNX 推理异常：" + ex.Message;
                    return false;
                }
                finally
                {
                    if (audioPtr != IntPtr.Zero && _fnDestroyAudio != null)
                    {
                        try { _fnDestroyAudio(audioPtr); } catch { }
                    }
                }
            }
        }

        private void OnIdleTick(object state)
        {
            if (_disposed || !_loadedFlag || _isSpeaking) return;
            int timeoutSec = 300;
            lock (_configLock)
            {
                if (_spec != null && _spec.IdleUnloadSec > 0) timeoutSec = _spec.IdleUnloadSec;
            }
            long ticks = Interlocked.Read(ref _lastUsedTicksUtc);
            if (ticks <= 0) return;
            if ((DateTime.UtcNow - new DateTime(ticks, DateTimeKind.Utc)).TotalSeconds < timeoutSec) return;

            bool unloaded = false;
            if (Monitor.TryEnter(_engineLock, 0))
            {
                try
                {
                    if (!_disposed && _ttsHandle != IntPtr.Zero && !_isSpeaking)
                    {
                        long latestTicks = Interlocked.Read(ref _lastUsedTicksUtc);
                        if ((DateTime.UtcNow - new DateTime(latestTicks, DateTimeKind.Utc)).TotalSeconds >= timeoutSec)
                        {
                            DestroyTtsHandleLocked();
                            unloaded = true;
                        }
                    }
                }
                finally
                {
                    Monitor.Exit(_engineLock);
                }
            }
            if (unloaded)
            {
                EmitStatus();
            }
        }

        private void DestroyTtsHandleLocked()
        {
            if (_ttsHandle != IntPtr.Zero && _fnDestroy != null)
            {
                try { _fnDestroy(_ttsHandle); } catch { }
            }
            _ttsHandle = IntPtr.Zero;
            _loadedModelKey = "";
            _loadedFlag = false;
            _loadedNumSpeakers = 0;
            _loadedSampleRate = 0;
        }

        private static int ResolveSpeakerId(SherpaTtsSpec spec, string sentence, int numSpeakers)
        {
            if (numSpeakers <= 1) return 0;
            int chosen;
            if (spec.SpeakerId >= 0)
            {
                chosen = spec.SpeakerId;
            }
            else
            {
                chosen = HelperUtils.ContainsChineseDominant(sentence) ? spec.ZhSpeakerId : spec.EnSpeakerId;
            }
            return HelperUtils.Clamp(chosen, 0, numSpeakers - 1);
        }

        private static float MapRateToSpeed(int rate)
        {
            return 1.0f + HelperUtils.Clamp(rate, -5, 5) * 0.1f;
        }

        /// <summary>
        /// Splits long text into natural sentence chunks so the first sentence starts playing quickly.
        /// </summary>
        internal static List<string> SplitIntoSentences(string text, int maxChunkLen)
        {
            List<string> result = new List<string>();
            if (string.IsNullOrWhiteSpace(text)) return result;

            int cap = Math.Max(40, maxChunkLen);
            StringBuilder current = new StringBuilder();

            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    FlushBuilder(current, result);
                    continue;
                }

                current.Append(ch);

                bool isHardBreak = (ch == '。' || ch == '！' || ch == '？' || ch == '!' || ch == '?' || ch == '；' || ch == ';');
                bool isEnglishPeriod = (ch == '.' && (i + 1 >= text.Length || char.IsWhiteSpace(text[i + 1])));
                bool isSoftBreak = (ch == '，' || ch == ',' || ch == '、' || ch == '：' || ch == ':');

                if (isHardBreak || isEnglishPeriod)
                {
                    if (current.Length >= 8)
                    {
                        FlushBuilder(current, result);
                    }
                }
                else if (current.Length >= cap && (isSoftBreak || char.IsWhiteSpace(ch)))
                {
                    FlushBuilder(current, result);
                }
                else if (current.Length >= cap + 40)
                {
                    FlushBuilder(current, result);
                }
            }
            FlushBuilder(current, result);
            return result;
        }

        private static void FlushBuilder(StringBuilder sb, List<string> outList)
        {
            if (sb.Length == 0) return;
            string s = sb.ToString().Trim();
            sb.Length = 0;
            if (s.Length > 0) outList.Add(s);
        }

        private void EmitState(string state, string message, string target)
        {
            Action<string, string, string> handler = StateChanged;
            if (handler != null) handler(state, message ?? "", target ?? "");
        }

        private void EmitStatus()
        {
            Action<SherpaStatusInfo> handler = StatusChanged;
            if (handler != null) handler(GetStatusSnapshot());
        }

        public void Dispose()
        {
            _disposed = true;
            StopInternal(false);
            HelperUtils.SafeDispose(_idleTimer);
            // Bounded TryEnter so UI shutdown never hangs if native inference is winding down.
            if (Monitor.TryEnter(_engineLock, 600))
            {
                try
                {
                    DestroyTtsHandleLocked();
                    if (_dllHandle != IntPtr.Zero)
                    {
                        try { FreeLibrary(_dllHandle); } catch { }
                        _dllHandle = IntPtr.Zero;
                        _loadedDllPath = "";
                    }
                }
                finally
                {
                    Monitor.Exit(_engineLock);
                }
            }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Speech.Synthesis;
using System.Threading;

namespace SelectionHelper
{
    internal sealed class VoiceDescriptor
    {
        public string Name;
        public string Culture;
        public string Gender;
    }

    /// <summary>
    /// 100% local offline Windows TTS coordinator:
    /// - Uses Sherpa-ONNX CPU neural TTS when enabled and a valid runtime + model are configured.
    /// - Automatically falls back to Windows System.Speech.Synthesis when Sherpa is off, missing, or fails to load.
    /// </summary>
    internal sealed class TtsEngine : IDisposable
    {
        private readonly SpeechSynthesizer _synth;
        private readonly SherpaTtsBackend _sherpa = new SherpaTtsBackend();
        private readonly object _lock = new object();
        private readonly List<VoiceDescriptor> _voices = new List<VoiceDescriptor>();
        private Prompt _currentPrompt;
        private string _activeTarget = "";
        private long _speakSeq;
        private bool _disposed;

        public event Action<string, string, string> StateChanged;
        public event Action<SherpaStatusInfo> SherpaStatusChanged;

        public TtsEngine()
        {
            _synth = new SpeechSynthesizer();
            _synth.SetOutputToDefaultAudioDevice();
            _synth.SpeakStarted += OnSpeakStarted;
            _synth.SpeakCompleted += OnSpeakCompleted;
            _sherpa.StateChanged += EmitState;
            _sherpa.StatusChanged += OnSherpaStatusChanged;
            RefreshVoices();
        }

        public List<VoiceDescriptor> GetVoices()
        {
            lock (_lock)
            {
                return new List<VoiceDescriptor>(_voices);
            }
        }

        public void ConfigureSherpa(SherpaTtsSpec spec)
        {
            _sherpa.Configure(spec);
        }

        public void UnloadSherpa()
        {
            _sherpa.UnloadModel();
        }

        public void Speak(string text, string preferredVoice, int rate, int volume, string target)
        {
            string normalizedTarget = string.IsNullOrEmpty(target) ? "selection" : target;
            if (string.IsNullOrWhiteSpace(text))
            {
                Stop();
                return;
            }
            string cleaned = text.Trim();
            if (cleaned.Length > 4000)
            {
                cleaned = cleaned.Substring(0, 4000);
            }

            long seq = Interlocked.Increment(ref _speakSeq);

            if (_sherpa.IsConfiguredAndRunnable)
            {
                CancelSystemSilent();
                bool started = _sherpa.Speak(cleaned, rate, volume, normalizedTarget, delegate(string fallbackErr)
                {
                    if (Interlocked.Read(ref _speakSeq) != seq) return;
                    SpeakWithSystem(cleaned, preferredVoice, rate, volume, normalizedTarget, seq);
                });
                if (started) return;
            }

            _sherpa.StopSilent();
            SpeakWithSystem(cleaned, preferredVoice, rate, volume, normalizedTarget, seq);
        }

        private void SpeakWithSystem(string cleaned, string preferredVoice, int rate, int volume, string normalizedTarget, long expectedSeq)
        {
            lock (_lock)
            {
                if (_disposed || Interlocked.Read(ref _speakSeq) != expectedSeq) return;
                try
                {
                    _currentPrompt = null;
                    _activeTarget = normalizedTarget;
                    _synth.SpeakAsyncCancelAll();
                    _synth.Rate = HelperUtils.Clamp(rate, -10, 10);
                    _synth.Volume = HelperUtils.Clamp(volume, 0, 100);

                    string voiceName = ResolveVoice(cleaned, preferredVoice);
                    if (!string.IsNullOrEmpty(voiceName))
                    {
                        try
                        {
                            _synth.SelectVoice(voiceName);
                        }
                        catch
                        {
                            // Keep default voice if specific voice cannot be selected.
                        }
                    }

                    _currentPrompt = _synth.SpeakAsync(cleaned);
                }
                catch (Exception ex)
                {
                    _currentPrompt = null;
                    _activeTarget = "";
                    EmitState("error", ex.Message, normalizedTarget);
                }
            }
        }

        private void CancelSystemSilent()
        {
            lock (_lock)
            {
                if (_disposed) return;
                try
                {
                    _currentPrompt = null;
                    _activeTarget = "";
                    _synth.SpeakAsyncCancelAll();
                }
                catch { }
            }
        }

        public void Stop()
        {
            Interlocked.Increment(ref _speakSeq);
            _sherpa.StopSilent();
            CancelSystemSilent();
            EmitState("idle", "", "");
        }

        private void RefreshVoices()
        {
            lock (_lock)
            {
                _voices.Clear();
                try
                {
                    foreach (InstalledVoice v in _synth.GetInstalledVoices())
                    {
                        if (!v.Enabled || v.VoiceInfo == null) continue;
                        VoiceDescriptor d = new VoiceDescriptor();
                        d.Name = v.VoiceInfo.Name ?? "";
                        d.Culture = v.VoiceInfo.Culture != null ? v.VoiceInfo.Culture.Name : "";
                        d.Gender = v.VoiceInfo.Gender.ToString();
                        _voices.Add(d);
                    }
                }
                catch { }
            }
        }

        private string ResolveVoice(string text, string preferredVoice)
        {
            if (!string.IsNullOrEmpty(preferredVoice) && !string.Equals(preferredVoice, "auto", StringComparison.OrdinalIgnoreCase))
            {
                for (int i = 0; i < _voices.Count; i++)
                {
                    if (string.Equals(_voices[i].Name, preferredVoice, StringComparison.OrdinalIgnoreCase))
                        return _voices[i].Name;
                }
            }

            bool hasCjk = HelperUtils.ContainsChineseDominant(text);
            string targetPrefix = hasCjk ? "zh" : "en";
            for (int i = 0; i < _voices.Count; i++)
            {
                if (_voices[i].Culture.StartsWith(targetPrefix, StringComparison.OrdinalIgnoreCase))
                    return _voices[i].Name;
            }
            return _voices.Count > 0 ? _voices[0].Name : "";
        }

        private void OnSherpaStatusChanged(SherpaStatusInfo info)
        {
            Action<SherpaStatusInfo> handler = SherpaStatusChanged;
            if (handler != null) handler(info);
        }

        private void OnSpeakStarted(object sender, SpeakStartedEventArgs e)
        {
            string target = "";
            bool isCurrent;
            lock (_lock)
            {
                isCurrent = (_currentPrompt != null && e.Prompt == _currentPrompt);
                if (isCurrent) target = _activeTarget;
            }
            if (!isCurrent) return;
            EmitState("speaking", "", target);
        }

        private void OnSpeakCompleted(object sender, SpeakCompletedEventArgs e)
        {
            bool isCurrent;
            string finishedTarget = "";
            lock (_lock)
            {
                isCurrent = (_currentPrompt != null && e.Prompt == _currentPrompt);
                if (isCurrent)
                {
                    finishedTarget = _activeTarget;
                    _currentPrompt = null;
                    _activeTarget = "";
                }
            }
            if (!isCurrent) return;
            if (!e.Cancelled && e.Error != null)
                EmitState("error", e.Error.Message, finishedTarget);
            else
                EmitState("idle", "", finishedTarget);
        }

        private void EmitState(string state, string message, string target)
        {
            Action<string, string, string> handler = StateChanged;
            if (handler != null) handler(state, message, target ?? "");
        }

        public void Dispose()
        {
            HelperUtils.SafeDispose(_sherpa);
            lock (_lock)
            {
                if (_disposed) return;
                _disposed = true;
                try { _synth.SpeakAsyncCancelAll(); } catch { }
                HelperUtils.SafeDispose(_synth);
            }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace SelectionHelper
{
    /// <summary>
    /// Low-latency in-memory Win32 winmm.dll waveOut PCM16 mono audio player.
    /// Supports gapless queued sentence buffers, volume scaling in RAM, and <10ms instant Stop().
    /// </summary>
    internal sealed class WaveOutPlayer : IDisposable
    {
        private const uint WAVE_MAPPER = 0xFFFFFFFF;
        private const uint CALLBACK_EVENT = 0x00050000;
        private const ushort WAVE_FORMAT_PCM = 1;
        private const uint WHDR_DONE = 0x00000001;
        private const uint MMSYSERR_NOERROR = 0;

        [StructLayout(LayoutKind.Sequential)]
        private struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WAVEHDR
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        [DllImport("winmm.dll")]
        private static extern uint waveOutOpen(
            out IntPtr hWaveOut,
            uint uDeviceID,
            ref WAVEFORMATEX lpFormat,
            IntPtr dwCallback,
            IntPtr dwInstance,
            uint fdwOpen);

        [DllImport("winmm.dll")]
        private static extern uint waveOutPrepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);

        [DllImport("winmm.dll")]
        private static extern uint waveOutWrite(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);

        [DllImport("winmm.dll")]
        private static extern uint waveOutUnprepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);

        [DllImport("winmm.dll")]
        private static extern uint waveOutReset(IntPtr hWaveOut);

        [DllImport("winmm.dll")]
        private static extern uint waveOutClose(IntPtr hWaveOut);

        private sealed class QueuedBuffer
        {
            public byte[] PcmBytes;
            public GCHandle DataHandle;
            public IntPtr HeaderPtr;
            public bool Prepared;
        }

        private readonly object _lock = new object();
        private readonly AutoResetEvent _doneEvent = new AutoResetEvent(false);
        private readonly Queue<QueuedBuffer> _inFlight = new Queue<QueuedBuffer>();
        private IntPtr _hWaveOut = IntPtr.Zero;
        private int _sampleRate;
        private bool _disposed;

        /// <summary>
        /// Converts float[-1, 1] mono samples to 16-bit signed PCM bytes with soft-limiting and volume gain.
        /// </summary>
        public static byte[] ConvertFloatToPcm16(float[] samples, int count, int volumePercent)
        {
            if (samples == null || count <= 0) return new byte[0];
            int n = Math.Min(count, samples.Length);
            float gain = HelperUtils.Clamp(volumePercent / 100f, 0f, 1f);
            byte[] pcm = new byte[n * 2];
            for (int i = 0; i < n; i++)
            {
                float v = samples[i] * gain;
                v = (float.IsNaN(v) || float.IsInfinity(v)) ? 0f : HelperUtils.Clamp(v, -1.0f, 1.0f);
                short s = (short)Math.Round(v * 32767f);
                int idx = i * 2;
                pcm[idx] = (byte)(s & 0xFF);
                pcm[idx + 1] = (byte)((s >> 8) & 0xFF);
            }
            return pcm;
        }

        public bool Open(int sampleRate)
        {
            if (sampleRate <= 0) return false;
            lock (_lock)
            {
                if (_disposed) return false;
                if (_hWaveOut != IntPtr.Zero)
                {
                    if (_sampleRate == sampleRate) return true;
                    CloseLocked();
                }

                WAVEFORMATEX fmt = new WAVEFORMATEX();
                fmt.wFormatTag = WAVE_FORMAT_PCM;
                fmt.nChannels = 1;
                fmt.nSamplesPerSec = (uint)sampleRate;
                fmt.wBitsPerSample = 16;
                fmt.nBlockAlign = 2;
                fmt.nAvgBytesPerSec = (uint)(sampleRate * 2);
                fmt.cbSize = 0;

                IntPtr handle;
                uint rc = waveOutOpen(
                    out handle,
                    WAVE_MAPPER,
                    ref fmt,
                    _doneEvent.SafeWaitHandle.DangerousGetHandle(),
                    IntPtr.Zero,
                    CALLBACK_EVENT);
                if (rc != MMSYSERR_NOERROR || handle == IntPtr.Zero)
                {
                    return false;
                }
                _hWaveOut = handle;
                _sampleRate = sampleRate;
                return true;
            }
        }

        /// <summary>
        /// Enqueues a PCM16 buffer for playback, blocking if more than `maxQueued` buffers are currently in flight.
        /// Returns false if cancelled before enqueueing.
        /// </summary>
        public bool EnqueueBuffer(byte[] pcmBytes, WaitHandle cancelWait, int maxQueued)
        {
            if (pcmBytes == null || pcmBytes.Length == 0) return true;
            int cap = Math.Max(1, maxQueued);

            while (true)
            {
                if (cancelWait != null && cancelWait.WaitOne(0)) return false;
                bool canEnqueue;
                lock (_lock)
                {
                    if (_disposed || _hWaveOut == IntPtr.Zero) return false;
                    ReapCompletedLocked();
                    canEnqueue = _inFlight.Count < cap;
                }
                if (canEnqueue) break;
                WaitOneOrCancel(cancelWait, 100);
            }

            if (cancelWait != null && cancelWait.WaitOne(0)) return false;

            lock (_lock)
            {
                if (_disposed || _hWaveOut == IntPtr.Zero) return false;
                uint hdrSize = (uint)Marshal.SizeOf(typeof(WAVEHDR));
                QueuedBuffer qb = new QueuedBuffer();
                qb.PcmBytes = pcmBytes;
                qb.DataHandle = GCHandle.Alloc(pcmBytes, GCHandleType.Pinned);
                qb.HeaderPtr = Marshal.AllocHGlobal((int)hdrSize);
                try
                {
                    WAVEHDR hdr = new WAVEHDR();
                    hdr.lpData = qb.DataHandle.AddrOfPinnedObject();
                    hdr.dwBufferLength = (uint)pcmBytes.Length;
                    Marshal.StructureToPtr(hdr, qb.HeaderPtr, false);

                    uint prepRc = waveOutPrepareHeader(_hWaveOut, qb.HeaderPtr, hdrSize);
                    if (prepRc != MMSYSERR_NOERROR)
                    {
                        FreeBuffer(qb, false);
                        return false;
                    }
                    qb.Prepared = true;

                    uint writeRc = waveOutWrite(_hWaveOut, qb.HeaderPtr, hdrSize);
                    if (writeRc != MMSYSERR_NOERROR)
                    {
                        FreeBuffer(qb, true);
                        return false;
                    }
                    _inFlight.Enqueue(qb);
                    return true;
                }
                catch
                {
                    FreeBuffer(qb, qb.Prepared);
                    return false;
                }
            }
        }

        /// <summary>
        /// Waits until all enqueued buffers finish playing, or returns immediately if cancelWait signals.
        /// </summary>
        public void Drain(WaitHandle cancelWait)
        {
            while (true)
            {
                if (cancelWait != null && cancelWait.WaitOne(0))
                {
                    StopAndClose();
                    return;
                }
                bool empty;
                lock (_lock)
                {
                    if (_disposed || _hWaveOut == IntPtr.Zero) return;
                    ReapCompletedLocked();
                    empty = _inFlight.Count == 0;
                }
                if (empty) return;
                WaitOneOrCancel(cancelWait, 100);
            }
        }

        public void StopAndClose()
        {
            lock (_lock)
            {
                CloseLocked();
            }
        }

        private void WaitOneOrCancel(WaitHandle cancelWait, int timeoutMs)
        {
            if (cancelWait != null)
            {
                WaitHandle.WaitAny(new WaitHandle[] { _doneEvent, cancelWait }, timeoutMs);
            }
            else
            {
                _doneEvent.WaitOne(timeoutMs);
            }
        }

        private void ReapCompletedLocked()
        {
            if (_hWaveOut == IntPtr.Zero) return;
            while (_inFlight.Count > 0)
            {
                QueuedBuffer head = _inFlight.Peek();
                WAVEHDR hdr = (WAVEHDR)Marshal.PtrToStructure(head.HeaderPtr, typeof(WAVEHDR));
                if ((hdr.dwFlags & WHDR_DONE) == 0) break;
                _inFlight.Dequeue();
                FreeBuffer(head, true);
            }
        }

        private void CloseLocked()
        {
            if (_hWaveOut != IntPtr.Zero)
            {
                try { waveOutReset(_hWaveOut); } catch { }
                while (_inFlight.Count > 0)
                {
                    QueuedBuffer qb = _inFlight.Dequeue();
                    FreeBuffer(qb, true);
                }
                try { waveOutClose(_hWaveOut); } catch { }
                _hWaveOut = IntPtr.Zero;
                _sampleRate = 0;
            }
            else
            {
                while (_inFlight.Count > 0)
                {
                    QueuedBuffer qb = _inFlight.Dequeue();
                    FreeBuffer(qb, false);
                }
            }
        }

        private void FreeBuffer(QueuedBuffer qb, bool unprepare)
        {
            if (qb == null) return;
            if (unprepare && qb.Prepared && _hWaveOut != IntPtr.Zero && qb.HeaderPtr != IntPtr.Zero)
            {
                try
                {
                    waveOutUnprepareHeader(_hWaveOut, qb.HeaderPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                }
                catch { }
            }
            if (qb.HeaderPtr != IntPtr.Zero)
            {
                try { Marshal.FreeHGlobal(qb.HeaderPtr); } catch { }
                qb.HeaderPtr = IntPtr.Zero;
            }
            if (qb.DataHandle.IsAllocated)
            {
                try { qb.DataHandle.Free(); } catch { }
            }
        }

        public void Dispose()
        {
            lock (_lock)
            {
                if (_disposed) return;
                _disposed = true;
                CloseLocked();
            }
            HelperUtils.SafeDispose(_doneEvent);
        }
    }
}

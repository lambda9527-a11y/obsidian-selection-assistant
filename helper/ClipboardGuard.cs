using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace SelectionHelper
{
    /// <summary>
    /// Saves and restores standard memory-backed clipboard formats while marking transient swaps
    /// with Windows clipboard-history exclusion flags so Win+V and clipboard monitors ignore them.
    /// </summary>
    internal sealed class ClipboardGuard
    {
        private static readonly uint CfExcludeMonitor = NativeMethods.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
        private static readonly uint CfCanIncludeHistory = NativeMethods.RegisterClipboardFormat("CanIncludeInClipboardHistory");
        private static readonly uint CfCanUploadCloud = NativeMethods.RegisterClipboardFormat("CanUploadToCloudClipboard");

        // Only backup standard global-memory formats (avoid GDI handles like CF_BITMAP/CF_ENHMETAFILE which require handle duplication).
        private static readonly HashSet<uint> SafeStandardFormats = new HashSet<uint>(new uint[]
        {
            1,  // CF_TEXT
            7,  // CF_OEMTEXT
            8,  // CF_DIB
            13, // CF_UNICODETEXT
            15, // CF_HDROP
            16, // CF_LOCALE
            17  // CF_DIBV5
        });

        private sealed class SavedEntry
        {
            public uint Format;
            public byte[] Data;
        }

        private readonly List<SavedEntry> _saved = new List<SavedEntry>();
        private bool _captured;

        public bool CaptureSnapshot()
        {
            _saved.Clear();
            _captured = false;
            if (!TryOpenClipboard(120)) return false;
            try
            {
                uint fmt = 0;
                while ((fmt = NativeMethods.EnumClipboardFormats(fmt)) != 0)
                {
                    if (!IsSafeFormat(fmt)) continue;
                    IntPtr hData = NativeMethods.GetClipboardData(fmt);
                    if (hData == IntPtr.Zero) continue;
                    ulong size = NativeMethods.GlobalSize(hData).ToUInt64();
                    if (size == 0 || size > 16UL * 1024UL * 1024UL) continue;
                    IntPtr ptr = NativeMethods.GlobalLock(hData);
                    if (ptr == IntPtr.Zero) continue;
                    try
                    {
                        byte[] buf = new byte[(int)size];
                        Marshal.Copy(ptr, buf, 0, (int)size);
                        SavedEntry entry = new SavedEntry();
                        entry.Format = fmt;
                        entry.Data = buf;
                        _saved.Add(entry);
                    }
                    finally
                    {
                        NativeMethods.GlobalUnlock(hData);
                    }
                }
                _captured = true;
                return true;
            }
            finally
            {
                NativeMethods.CloseClipboard();
            }
        }

        public bool RestoreSnapshot()
        {
            if (!_captured) return false;
            if (!TryOpenClipboard(200)) return false;
            try
            {
                NativeMethods.EmptyClipboard();
                for (int i = 0; i < _saved.Count; i++)
                {
                    SavedEntry entry = _saved[i];
                    SetBytes(entry.Format, entry.Data);
                }
                if (_saved.Count > 0)
                {
                    ApplyHistoryExclusionFormats();
                }
                return true;
            }
            finally
            {
                NativeMethods.CloseClipboard();
            }
        }

        public static bool SetUnicodeText(string text, bool excludeHistory)
        {
            if (text == null) text = "";
            if (!TryOpenClipboard(450)) return false;
            try
            {
                NativeMethods.EmptyClipboard();
                byte[] bytes = Encoding.Unicode.GetBytes(text + "\0");
                bool ok = SetBytes(NativeMethods.CF_UNICODETEXT, bytes);
                if (excludeHistory)
                {
                    ApplyHistoryExclusionFormats();
                }
                return ok;
            }
            finally
            {
                NativeMethods.CloseClipboard();
            }
        }

        /// <summary>
        /// Writes a captured bitmap to the Windows clipboard on the STA UI thread as both lossless PNG
        /// and standard DIB/Bitmap (downscaling the DIB only if uncompressed size exceeds 80 MB to prevent paste crashes).
        /// </summary>
        public static bool SetImageWithPng(Bitmap bitmap)
        {
            if (bitmap == null || bitmap.Width <= 0 || bitmap.Height <= 0) return false;
            Bitmap dibCopy = null;
            MemoryStream pngStream = null;
            try
            {
                pngStream = new MemoryStream();
                bitmap.Save(pngStream, ImageFormat.Png);
                pngStream.Position = 0;

                long rawBytes = (long)bitmap.Width * bitmap.Height * 4L;
                const long MaxDibBytes = 80L * 1024L * 1024L;
                if (rawBytes > MaxDibBytes)
                {
                    double scale = Math.Sqrt((double)(32L * 1024L * 1024L) / (double)rawBytes);
                    int nw = Math.Max(1, (int)Math.Round(bitmap.Width * scale));
                    int nh = Math.Max(1, (int)Math.Round(bitmap.Height * scale));
                    dibCopy = new Bitmap(nw, nh, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(dibCopy))
                    {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        g.DrawImage(bitmap, 0, 0, nw, nh);
                    }
                }
                else
                {
                    dibCopy = new Bitmap(bitmap);
                }

                DataObject data = new DataObject();
                data.SetData(DataFormats.Bitmap, true, dibCopy);
                data.SetData("PNG", false, pngStream);

                for (int attempt = 0; attempt < 5; attempt++)
                {
                    try
                    {
                        Clipboard.SetDataObject(data, true, 4, 25);
                        return true;
                    }
                    catch
                    {
                        Thread.Sleep(25);
                    }
                }
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                HelperUtils.SafeDispose(dibCopy);
                HelperUtils.SafeDispose(pngStream);
            }
        }

        public static string ReadUnicodeText()
        {
            if (!TryOpenClipboard(160)) return "";
            try
            {
                IntPtr hData = NativeMethods.GetClipboardData(NativeMethods.CF_UNICODETEXT);
                if (hData == IntPtr.Zero) return "";
                IntPtr ptr = NativeMethods.GlobalLock(hData);
                if (ptr == IntPtr.Zero) return "";
                try
                {
                    return Marshal.PtrToStringUni(ptr) ?? "";
                }
                finally
                {
                    NativeMethods.GlobalUnlock(hData);
                }
            }
            finally
            {
                NativeMethods.CloseClipboard();
            }
        }

        public static bool WaitForModifiersReleased(int timeoutMs)
        {
            int waited = 0;
            while (waited < timeoutMs)
            {
                bool anyHeld =
                    NativeMethods.IsKeyDown(NativeMethods.VK_CONTROL) ||
                    NativeMethods.IsKeyDown(NativeMethods.VK_MENU) ||
                    NativeMethods.IsKeyDown(NativeMethods.VK_SHIFT) ||
                    NativeMethods.IsKeyDown(NativeMethods.VK_LWIN) ||
                    NativeMethods.IsKeyDown(NativeMethods.VK_RWIN);
                if (!anyHeld) return true;
                Thread.Sleep(15);
                waited += 15;
            }
            return false;
        }

        private static bool IsSafeFormat(uint fmt)
        {
            if (SafeStandardFormats.Contains(fmt)) return true;
            // Custom registered formats (>= 0xC000) such as HTML Format, Rich Text Format, etc.
            if (fmt >= 0xC000 && fmt <= 0xFFFF)
            {
                if (fmt == CfExcludeMonitor || fmt == CfCanIncludeHistory || fmt == CfCanUploadCloud) return false;
                return true;
            }
            return false;
        }

        private static bool TryOpenClipboard(int timeoutMs)
        {
            int waited = 0;
            while (waited <= timeoutMs)
            {
                if (NativeMethods.OpenClipboard(IntPtr.Zero)) return true;
                Thread.Sleep(10);
                waited += 10;
            }
            return false;
        }

        private static bool SetBytes(uint format, byte[] data)
        {
            IntPtr hMem = NativeMethods.GlobalAlloc(NativeMethods.GHND, new UIntPtr((uint)data.Length));
            if (hMem == IntPtr.Zero) return false;
            IntPtr ptr = NativeMethods.GlobalLock(hMem);
            if (ptr == IntPtr.Zero)
            {
                NativeMethods.GlobalFree(hMem);
                return false;
            }
            try
            {
                Marshal.Copy(data, 0, ptr, data.Length);
            }
            finally
            {
                NativeMethods.GlobalUnlock(hMem);
            }
            if (NativeMethods.SetClipboardData(format, hMem) == IntPtr.Zero)
            {
                NativeMethods.GlobalFree(hMem);
                return false;
            }
            return true;
        }

        private static void ApplyHistoryExclusionFormats()
        {
            byte[] zeroDword = new byte[4] { 0, 0, 0, 0 };
            if (CfExcludeMonitor != 0) SetBytes(CfExcludeMonitor, zeroDword);
            if (CfCanIncludeHistory != 0) SetBytes(CfCanIncludeHistory, zeroDword);
            if (CfCanUploadCloud != 0) SetBytes(CfCanUploadCloud, zeroDword);
        }
    }
}

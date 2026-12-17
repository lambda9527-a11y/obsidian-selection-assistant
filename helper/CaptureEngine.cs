using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;

namespace SelectionHelper
{
    internal sealed class WindowSnapItem
    {
        public IntPtr Hwnd;
        public uint Pid;
        public string ProcessName;
        public string ClassName;
        public Rectangle Bounds;
        public Rectangle ClientBounds;
        public readonly object SubRegionsLock = new object();
        public List<Rectangle> SubRegions = new List<Rectangle>();
        public bool DeepScanRequested;
    }

    internal sealed class CaptureSaveOutcome
    {
        public bool Ok;
        public bool CopiedToClipboard;
        public string SavedPath;
        public int Width;
        public int Height;
        public string Reason;
    }

    internal sealed class FrozenDesktopSnapshot : IDisposable
    {
        public readonly object BitmapLock = new object();
        private bool _disposed;
        public Rectangle VirtualBounds;
        public Bitmap DesktopBitmap;
        public List<WindowSnapItem> Windows = new List<WindowSnapItem>();

        public bool IsDisposed
        {
            get
            {
                lock (BitmapLock)
                {
                    return _disposed || DesktopBitmap == null;
                }
            }
        }

        public WindowSnapItem HitTestWindow(Point screenPt)
        {
            for (int i = 0; i < Windows.Count; i++)
            {
                WindowSnapItem item = Windows[i];
                if (item.Bounds.Contains(screenPt))
                {
                    return item;
                }
            }
            return null;
        }

        public Bitmap CropPhysicalRect(Rectangle screenRect)
        {
            lock (BitmapLock)
            {
                if (_disposed || DesktopBitmap == null) return null;
                Rectangle clipped = Rectangle.Intersect(screenRect, VirtualBounds);
                if (clipped.Width <= 0 || clipped.Height <= 0) return null;
                int srcX = clipped.X - VirtualBounds.X;
                int srcY = clipped.Y - VirtualBounds.Y;
                Rectangle src = new Rectangle(srcX, srcY, clipped.Width, clipped.Height);
                Bitmap outBmp = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb);
                using (Graphics g = Graphics.FromImage(outBmp))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.DrawImage(DesktopBitmap, new Rectangle(0, 0, src.Width, src.Height), src, GraphicsUnit.Pixel);
                }
                return outBmp;
            }
        }

        public void Dispose()
        {
            lock (BitmapLock)
            {
                if (_disposed) return;
                _disposed = true;
                HelperUtils.SafeDispose(ref DesktopBitmap);
            }
        }
    }

    /// <summary>
    /// Handles frozen multi-monitor desktop capture, Z-order window enumeration,
    /// PNG persistence into the configured/system Pictures folder, and clipboard copy.
    /// </summary>
    internal static class CaptureEngine
    {
        private static readonly HashSet<string> ShellDesktopClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
            "Windows.UI.Core.CoreWindow", "NotifyIconOverflowWindow"
        };

        public static FrozenDesktopSnapshot CaptureFrozenDesktop(HashSet<IntPtr> excludedHandles)
        {
            // Wait two compositor frames after hiding our overlays so they never appear in the captured frame.
            NativeMethods.FlushCompositorFrame();

            Rectangle virt = NativeMethods.GetVirtualScreenBounds();
            List<WindowSnapItem> windows = EnumerateVisibleWindows(excludedHandles, virt);
            Bitmap bmp = NativeMethods.CaptureScreenRegion(virt);
            if (bmp == null) return null;

            FrozenDesktopSnapshot snap = new FrozenDesktopSnapshot();
            snap.VirtualBounds = virt;
            snap.DesktopBitmap = bmp;
            snap.Windows = windows;
            return snap;
        }

        public static List<WindowSnapItem> EnumerateVisibleWindows(HashSet<IntPtr> excludedHandles, Rectangle virtualBounds)
        {
            List<WindowSnapItem> list = new List<WindowSnapItem>();
            NativeMethods.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (hwnd == IntPtr.Zero) return true;
                if (excludedHandles != null && excludedHandles.Contains(hwnd)) return true;
                if (!NativeMethods.IsWindowVisible(hwnd)) return true;
                if (NativeMethods.IsIconic(hwnd)) return true;
                if (NativeMethods.IsWindowCloaked(hwnd)) return true;
                if (NativeMethods.IsClickThroughOrInvisibleOverlay(hwnd)) return true;

                string cls = NativeMethods.GetWindowClassName(hwnd);
                if (ShellDesktopClasses.Contains(cls)) return true;

                Rectangle bounds;
                if (!NativeMethods.TryGetVisibleWindowBounds(hwnd, out bounds)) return true;
                bounds = Rectangle.Intersect(bounds, virtualBounds);
                if (bounds.Width < 40 || bounds.Height < 40) return true;

                uint pid;
                NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return true;

                Rectangle client;
                if (!NativeMethods.TryGetClientScreenBounds(hwnd, out client))
                {
                    client = bounds;
                }
                else
                {
                    client = Rectangle.Intersect(client, bounds);
                    if (client.Width < 20 || client.Height < 20) client = bounds;
                }

                WindowSnapItem item = new WindowSnapItem();
                item.Hwnd = hwnd;
                item.Pid = pid;
                item.ProcessName = NativeMethods.GetProcessNameFromPid(pid);
                item.ClassName = cls;
                item.Bounds = bounds;
                item.ClientBounds = client;
                // SubRegions (Win32 children, UIA, CV dividers) are scanned lazily off the UI thread
                // when a window is actually hovered so screenshot startup stays instant.
                list.Add(item);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        public static bool IsLikelyProtectedBlackFrame(Bitmap bmp)
        {
            if (bmp == null || bmp.Width < 32 || bmp.Height < 32) return false;
            int stepX = Math.Max(1, bmp.Width / 24);
            int stepY = Math.Max(1, bmp.Height / 18);
            int checkedCount = 0;
            int nonBlack = 0;
            for (int y = stepY / 2; y < bmp.Height; y += stepY)
            {
                for (int x = stepX / 2; x < bmp.Width; x += stepX)
                {
                    Color c = bmp.GetPixel(x, y);
                    checkedCount++;
                    if (c.R > 4 || c.G > 4 || c.B > 4)
                    {
                        nonBlack++;
                        if (nonBlack >= 3) return false;
                    }
                }
            }
            return checkedCount >= 16 && nonBlack == 0;
        }

        public static CaptureSaveOutcome CommitCapturedBitmap(Bitmap bmp, string configuredSaveDir)
        {
            CaptureSaveOutcome res = new CaptureSaveOutcome();
            if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0)
            {
                res.Ok = false;
                res.Reason = "empty-bitmap";
                return res;
            }

            res.Width = bmp.Width;
            res.Height = bmp.Height;

            // Always copy to clipboard first so even a save-path permission error never loses the user's capture.
            res.CopiedToClipboard = ClipboardGuard.SetImageWithPng(bmp);

            string saveErr;
            string savedPath = SaveBitmapToPngFile(bmp, configuredSaveDir, out saveErr);
            if (!string.IsNullOrEmpty(savedPath))
            {
                res.SavedPath = savedPath;
                res.Ok = true;
                res.Reason = res.CopiedToClipboard ? "ok" : "saved-clipboard-failed";
            }
            else
            {
                res.SavedPath = "";
                res.Ok = res.CopiedToClipboard;
                res.Reason = "save-failed:" + (saveErr ?? "unknown");
            }

            return res;
        }

        public static string SaveBitmapOnly(Bitmap bmp, string configuredSaveDir)
        {
            if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0) return "";
            string ignoreErr;
            return SaveBitmapToPngFile(bmp, configuredSaveDir, out ignoreErr);
        }

        private static string SaveBitmapToPngFile(Bitmap bmp, string configuredSaveDir, out string errorMessage)
        {
            errorMessage = "";
            string targetDir = string.IsNullOrWhiteSpace(configuredSaveDir)
                ? NativeMethods.GetPicturesFolderPath()
                : configuredSaveDir.Trim();

            try
            {
                if (!Directory.Exists(targetDir))
                {
                    Directory.CreateDirectory(targetDir);
                }

                string timestamp = DateTime.Now.ToString("yyyyMMdd_HHmmss_fff");
                string fullPath = Path.Combine(targetDir, "Screenshot_" + timestamp + ".png");
                int suffix = 1;
                while (File.Exists(fullPath) && suffix < 100)
                {
                    fullPath = Path.Combine(targetDir, "Screenshot_" + timestamp + "_" + suffix + ".png");
                    suffix++;
                }

                bmp.Save(fullPath, ImageFormat.Png);
                return fullPath;
            }
            catch (Exception ex)
            {
                errorMessage = ex.Message;
                return "";
            }
        }

        public static bool EncodeForVisionLlm(
            Bitmap sourceBmp,
            out string mimeType,
            out string base64,
            out int outW,
            out int outH)
        {
            mimeType = "image/png";
            base64 = "";
            outW = 0;
            outH = 0;
            if (sourceBmp == null || sourceBmp.Width <= 0 || sourceBmp.Height <= 0) return false;

            Bitmap scaled1568 = null;
            Bitmap scaled1280 = null;
            try
            {
                Bitmap work = sourceBmp;
                int maxEdge = Math.Max(sourceBmp.Width, sourceBmp.Height);
                if (maxEdge > 1568)
                {
                    scaled1568 = DownscaleLongestEdge(sourceBmp, 1568);
                    work = scaled1568;
                }

                outW = work.Width;
                outH = work.Height;

                byte[] pngBytes = EncodePngBytes(work);
                if (pngBytes.Length <= 250 * 1024)
                {
                    mimeType = "image/png";
                    base64 = Convert.ToBase64String(pngBytes);
                    return true;
                }

                ImageCodecInfo jpegCodec = FindEncoderByMimeType("image/jpeg");
                if (jpegCodec == null)
                {
                    mimeType = "image/png";
                    base64 = Convert.ToBase64String(pngBytes);
                    return true;
                }

                byte[] jpegBytes = EncodeJpegBytes(work, jpegCodec, 85L);
                if (jpegBytes.Length > 600 * 1024)
                {
                    jpegBytes = EncodeJpegBytes(work, jpegCodec, 75L);
                }
                if (jpegBytes.Length > 650 * 1024)
                {
                    Bitmap work1280 = work;
                    if (Math.Max(work.Width, work.Height) > 1280)
                    {
                        scaled1280 = DownscaleLongestEdge(work, 1280);
                        work1280 = scaled1280;
                    }
                    outW = work1280.Width;
                    outH = work1280.Height;
                    jpegBytes = EncodeJpegBytes(work1280, jpegCodec, 72L);
                }

                mimeType = "image/jpeg";
                base64 = Convert.ToBase64String(jpegBytes);
                return true;
            }
            finally
            {
                HelperUtils.SafeDispose(ref scaled1280);
                HelperUtils.SafeDispose(ref scaled1568);
            }
        }

        private static Bitmap DownscaleLongestEdge(Bitmap src, int maxEdge)
        {
            int curMax = Math.Max(src.Width, src.Height);
            if (curMax <= maxEdge)
            {
                return new Bitmap(src);
            }
            double ratio = (double)maxEdge / curMax;
            int dstW = Math.Max(1, (int)Math.Round(src.Width * ratio));
            int dstH = Math.Max(1, (int)Math.Round(src.Height * ratio));
            Bitmap dst = new Bitmap(dstW, dstH, PixelFormat.Format32bppArgb);
            try
            {
                using (Graphics g = Graphics.FromImage(dst))
                using (ImageAttributes attrs = new ImageAttributes())
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    attrs.SetWrapMode(WrapMode.TileFlipXY);
                    g.DrawImage(
                        src,
                        new Rectangle(0, 0, dstW, dstH),
                        0,
                        0,
                        src.Width,
                        src.Height,
                        GraphicsUnit.Pixel,
                        attrs);
                }
                return dst;
            }
            catch
            {
                HelperUtils.SafeDispose(dst);
                throw;
            }
        }

        private static byte[] EncodePngBytes(Bitmap bmp)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }

        private static byte[] EncodeJpegBytes(Bitmap bmp, ImageCodecInfo codec, long quality)
        {
            using (MemoryStream ms = new MemoryStream())
            using (EncoderParameters eps = new EncoderParameters(1))
            using (EncoderParameter ep = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality))
            {
                eps.Param[0] = ep;
                bmp.Save(ms, codec, eps);
                return ms.ToArray();
            }
        }

        private static ImageCodecInfo FindEncoderByMimeType(string mimeType)
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            if (codecs == null) return null;
            for (int i = 0; i < codecs.Length; i++)
            {
                if (string.Equals(codecs[i].MimeType, mimeType, StringComparison.OrdinalIgnoreCase))
                {
                    return codecs[i];
                }
            }
            return null;
        }

        public static string FindBlacklistedWindowInRect(
            FrozenDesktopSnapshot snap,
            Rectangle screenRect,
            HashSet<string> blacklist)
        {
            if (snap == null || snap.Windows == null || snap.Windows.Count == 0) return null;
            if (blacklist == null || blacklist.Count == 0) return null;
            if (screenRect.Width <= 0 || screenRect.Height <= 0) return null;

            List<Rectangle> occluders = new List<Rectangle>();
            for (int i = 0; i < snap.Windows.Count; i++)
            {
                WindowSnapItem win = snap.Windows[i];
                if (win == null) continue;
                Rectangle inter = Rectangle.Intersect(win.Bounds, screenRect);
                if (inter.Width <= 0 || inter.Height <= 0) continue;

                bool fullyOccluded = false;
                for (int j = 0; j < occluders.Count; j++)
                {
                    if (occluders[j].Contains(inter))
                    {
                        fullyOccluded = true;
                        break;
                    }
                }
                if (fullyOccluded) continue;

                string proc = (win.ProcessName ?? "").Trim().ToLowerInvariant();
                if (proc.EndsWith(".exe"))
                {
                    proc = proc.Substring(0, proc.Length - 4);
                }
                if (proc.Length > 0 && blacklist.Contains(proc))
                {
                    return proc;
                }

                occluders.Add(inter);
            }
            return null;
        }

        public static string PickFolderDialog(string initialDir)
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择截图默认保存目录";
                dlg.ShowNewFolderButton = true;
                if (!string.IsNullOrWhiteSpace(initialDir) && Directory.Exists(initialDir))
                {
                    dlg.SelectedPath = initialDir;
                }
                else
                {
                    dlg.SelectedPath = NativeMethods.GetPicturesFolderPath();
                }

                using (Form owner = new Form())
                {
                    owner.TopMost = true;
                    owner.StartPosition = FormStartPosition.CenterScreen;
                    owner.Opacity = 0;
                    owner.ShowInTaskbar = false;
                    owner.Size = new Size(1, 1);
                    owner.Show();
                    DialogResult dr = dlg.ShowDialog(owner);
                    owner.Close();
                    if (dr == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                    {
                        return dlg.SelectedPath;
                    }
                }
            }
            return null;
        }
    }
}

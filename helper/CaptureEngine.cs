using System;
using System.Collections.Generic;
using System.Drawing;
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
        public Rectangle VirtualBounds;
        public Bitmap DesktopBitmap;
        public List<WindowSnapItem> Windows = new List<WindowSnapItem>();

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
            if (DesktopBitmap == null) return null;
            Rectangle clipped = Rectangle.Intersect(screenRect, VirtualBounds);
            if (clipped.Width <= 0 || clipped.Height <= 0) return null;
            int srcX = clipped.X - VirtualBounds.X;
            int srcY = clipped.Y - VirtualBounds.Y;
            Rectangle src = new Rectangle(srcX, srcY, clipped.Width, clipped.Height);
            Bitmap outBmp = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(outBmp))
            {
                g.DrawImage(DesktopBitmap, new Rectangle(0, 0, src.Width, src.Height), src, GraphicsUnit.Pixel);
            }
            return outBmp;
        }

        public void Dispose()
        {
            HelperUtils.SafeDispose(ref DesktopBitmap);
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
                item.SubRegions = SubRegionScanner.CollectWin32ChildRegions(hwnd, bounds);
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
                res.SavedPath = fullPath;
                res.Ok = true;
                res.Reason = res.CopiedToClipboard ? "ok" : "saved-clipboard-failed";
            }
            catch (Exception ex)
            {
                res.SavedPath = "";
                res.Ok = res.CopiedToClipboard;
                res.Reason = "save-failed:" + ex.Message;
            }

            return res;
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

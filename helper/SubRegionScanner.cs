using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Automation;

namespace SelectionHelper
{
    /// <summary>
    /// 3-tier in-app sub-region detector for Snipaste-style screenshot auto-focus:
    /// - Layer 0: Obsidian host DOM structural blocks (sidebars, editors, images, videos, callouts)
    /// - Layer 1: Win32 EnumChildWindows visible child controls (pre-collected at freeze time)
    /// - Layer 2: Lazy per-window background MTA UI Automation BFS visual tree scan
    /// - Layer 3: Fast pixel-CV divider & visual-block splitter fallback for opaque/self-drawn apps.
    /// </summary>
    internal static class SubRegionScanner
    {
        private const int BaseMinWidth = 56;
        private const int BaseMinHeight = 44;
        private const int BaseMinArea = 4200;
        private const int BaseMinImageSize = 44;
        private const int MaxUiaNodes = 260;
        private const int MaxDocSubNodes = 240;
        private const int MaxUiaDepth = 9;
        private const int MaxDocSubDepth = 14;
        private const int UiaDeadlineMs = 360;

        private static readonly HashSet<ControlType> StructuralControlTypes = new HashSet<ControlType>
        {
            ControlType.Pane,
            ControlType.Document,
            ControlType.Group,
            ControlType.Image,
            ControlType.List,
            ControlType.ListItem,
            ControlType.Tree,
            ControlType.Edit,
            ControlType.Table,
            ControlType.Tab,
            ControlType.ToolBar,
            ControlType.Custom,
            ControlType.Window,
            ControlType.DataGrid,
            ControlType.Header,
            ControlType.Calendar
        };

        private static bool IsMeaningfulRegionSize(Rectangle r, float dpi, bool isImage = false)
        {
            float scale = Math.Max(1f, dpi);
            int minW = (int)Math.Round((isImage ? BaseMinImageSize : BaseMinWidth) * scale);
            int minH = (int)Math.Round((isImage ? BaseMinImageSize : BaseMinHeight) * scale);
            if (r.Width < minW || r.Height < minH) return false;

            long minArea = (long)Math.Round((isImage ? (BaseMinImageSize * BaseMinImageSize) : BaseMinArea) * scale * scale);
            long area = (long)r.Width * r.Height;
            if (area < minArea) return false;

            // Reject ultra-thin slivers (e.g. 24px status bars, thin dividers, skinny title strips).
            double aspect = (double)r.Width / (double)r.Height;
            if (aspect > 16.0 || aspect < 1.0 / 16.0) return false;
            return true;
        }

        /// <summary>
        /// Layer 1: Fast synchronous enumeration of visible Win32 child controls inside a top-level window.
        /// </summary>
        public static List<Rectangle> CollectWin32ChildRegions(IntPtr parentHwnd, Rectangle parentBounds)
        {
            List<Rectangle> list = new List<Rectangle>();
            if (parentHwnd == IntPtr.Zero || parentBounds.Width < BaseMinWidth || parentBounds.Height < BaseMinHeight)
            {
                return list;
            }
            float dpi = NativeMethods.GetMonitorDpiScaleAt(HelperUtils.RectCenter(parentBounds));
            try
            {
                NativeMethods.EnumChildWindows(parentHwnd, delegate(IntPtr child, IntPtr lParam)
                {
                    if (list.Count >= 160) return false;
                    if (!NativeMethods.IsWindowVisible(child)) return true;
                    if (NativeMethods.IsClickThroughOrInvisibleOverlay(child)) return true;
                    Rectangle r;
                    if (!NativeMethods.TryGetWindowRect(child, out r)) return true;
                    r = Rectangle.Intersect(r, parentBounds);
                    if (IsMeaningfulRegionSize(r, dpi, false))
                    {
                        AddIfDistinct(list, r, 8);
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
            }
            return list;
        }

        /// <summary>
        /// Triggers an asynchronous, deduplicated deep scan (Layer 0 Obsidian DOM + Layer 1 Win32 children
        /// + Layer 2 UIA tree + Layer 3 thread-safe pixel-CV divider fallback) for a hovered window
        /// completely off the UI thread so overlay painting stays silky smooth.
        /// Invokes onCompleted(win, addedRects) from the worker thread; caller marshals back to UI thread.
        /// </summary>
        public static void EnsureDeepScanAsync(
            FrozenDesktopSnapshot snap,
            WindowSnapItem win,
            uint obsidianPid,
            Func<IntPtr, Rectangle, List<Rectangle>> obsidianRegionsResolver,
            Action<WindowSnapItem, List<Rectangle>> onCompleted)
        {
            if (win == null || win.Hwnd == IntPtr.Zero) return;
            lock (win.SubRegionsLock)
            {
                if (win.DeepScanRequested) return;
                win.DeepScanRequested = true;
            }

            Thread worker = new Thread(delegate()
            {
                List<Rectangle> found = new List<Rectangle>();
                try
                {
                    if (snap != null && snap.IsDisposed) return;
                    float dpi = NativeMethods.GetMonitorDpiScaleAt(HelperUtils.RectCenter(win.Bounds));

                    // Layer 1: Win32 child controls (moved off startup path into per-hovered-window worker).
                    List<Rectangle> win32Rects = CollectWin32ChildRegions(win.Hwnd, win.Bounds);
                    for (int i = 0; i < win32Rects.Count; i++)
                    {
                        AddIfDistinct(found, win32Rects[i], 8);
                    }

                    bool isObsidian = HelperUtils.IsObsidianProcess(win.Pid, obsidianPid, win.ProcessName);
                    if (isObsidian && obsidianRegionsResolver != null)
                    {
                        List<Rectangle> obsRects = obsidianRegionsResolver(win.Hwnd, win.Bounds);
                        if (obsRects != null)
                        {
                            for (int i = 0; i < obsRects.Count; i++)
                            {
                                Rectangle clipped = Rectangle.Intersect(obsRects[i], win.Bounds);
                                if (IsMeaningfulRegionSize(clipped, dpi, false))
                                {
                                    AddIfDistinct(found, clipped, 8);
                                }
                            }
                        }
                    }

                    // Always supplement with bounded UIA tree scan (except pure GPU video players which lack inner UIA controls).
                    AppSemanticProfile profile = ContentRegionDetector.ClassifyApp(win);
                    if (profile != AppSemanticProfile.VideoPlayer && found.Count < 80)
                    {
                        List<Rectangle> uiaRects = CollectUiaSubRegions(win.Hwnd, win.Bounds, dpi);
                        for (int i = 0; i < uiaRects.Count; i++)
                        {
                            AddIfDistinct(found, uiaRects[i], 8);
                        }
                    }

                    // Layer 3: Pixel-CV divider/block fallback executed safely off the UI thread under snap.BitmapLock.
                    if (snap != null && !snap.IsDisposed && NeedsInnerContentCvFallback(win, found))
                    {
                        List<Rectangle> cvRects = SplitWindowByCvRegions(snap, win);
                        for (int i = 0; i < cvRects.Count; i++)
                        {
                            AddIfDistinct(found, cvRects[i], 8);
                        }
                    }
                }
                catch
                {
                }

                if (onCompleted != null)
                {
                    try { onCompleted(win, found); } catch { }
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        private static List<Rectangle> CollectUiaSubRegions(IntPtr hwnd, Rectangle winBounds, float dpi)
        {
            List<Rectangle> found = new List<Rectangle>();
            if (hwnd == IntPtr.Zero) return found;

            Stopwatch sw = Stopwatch.StartNew();
            AutomationElement root;
            try
            {
                root = AutomationElement.FromHandle(hwnd);
            }
            catch
            {
                return found;
            }
            if (root == null) return found;

            Queue<KeyValuePair<AutomationElement, int>> queue = new Queue<KeyValuePair<AutomationElement, int>>();
            queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));

            TreeWalker walker = TreeWalker.ControlViewWalker;
            List<AutomationElement> documentRoots = new List<AutomationElement>();
            int visited = 0;
            while (queue.Count > 0 && visited < MaxUiaNodes && sw.ElapsedMilliseconds < UiaDeadlineMs)
            {
                KeyValuePair<AutomationElement, int> item = queue.Dequeue();
                AutomationElement el = item.Key;
                int depth = item.Value;
                visited++;

                bool isDoc = false;
                if (depth > 0)
                {
                    Rectangle r = TryGetVisibleElementRect(el, winBounds, dpi);
                    if (!r.IsEmpty)
                    {
                        ControlType ct = null;
                        try { ct = el.Current.ControlType; } catch { }
                        isDoc = (ct == ControlType.Document);
                        if (isDoc && r.Width >= 300 && r.Height >= 200 && documentRoots.Count < 3)
                        {
                            documentRoots.Add(el);
                        }
                        if (ShouldIncludeUiaElement(ct, r, dpi))
                        {
                            AddIfDistinct(found, r, 8);
                        }
                    }
                }

                // Defer descending into large Document trees so browser chrome doesn't starve web content,
                // then run a dedicated deeper BFS inside each Document root below.
                if (isDoc || depth >= MaxUiaDepth) continue;
                EnqueueChildren(queue, walker, el, depth + 1, 24, sw);
            }

            // Dedicated deep dive inside discovered Document roots (webpages, Electron views, PDF canvases).
            for (int d = 0; d < documentRoots.Count && sw.ElapsedMilliseconds < UiaDeadlineMs; d++)
            {
                CollectDocumentSubTree(documentRoots[d], winBounds, dpi, walker, sw, found);
            }

            return found;
        }

        private static void CollectDocumentSubTree(
            AutomationElement docRoot,
            Rectangle winBounds,
            float dpi,
            TreeWalker walker,
            Stopwatch sw,
            List<Rectangle> found)
        {
            Queue<KeyValuePair<AutomationElement, int>> q = new Queue<KeyValuePair<AutomationElement, int>>();
            q.Enqueue(new KeyValuePair<AutomationElement, int>(docRoot, 0));
            int visited = 0;
            while (q.Count > 0 && visited < MaxDocSubNodes && sw.ElapsedMilliseconds < UiaDeadlineMs)
            {
                KeyValuePair<AutomationElement, int> item = q.Dequeue();
                AutomationElement el = item.Key;
                int depth = item.Value;
                visited++;

                if (depth > 0)
                {
                    Rectangle r = TryGetVisibleElementRect(el, winBounds, dpi);
                    if (!r.IsEmpty)
                    {
                        ControlType ct = null;
                        try { ct = el.Current.ControlType; } catch { }
                        if (ShouldIncludeUiaElement(ct, r, dpi))
                        {
                            AddIfDistinct(found, r, 8);
                        }
                    }
                }

                if (depth >= MaxDocSubDepth) continue;
                EnqueueChildren(q, walker, el, depth + 1, 20, sw);
            }
        }

        private static void EnqueueChildren(
            Queue<KeyValuePair<AutomationElement, int>> queue,
            TreeWalker walker,
            AutomationElement parent,
            int nextDepth,
            int maxChildren,
            Stopwatch sw)
        {
            try
            {
                AutomationElement child = walker.GetFirstChild(parent);
                int childCount = 0;
                while (child != null && childCount < maxChildren && sw.ElapsedMilliseconds < UiaDeadlineMs)
                {
                    queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, nextDepth));
                    child = walker.GetNextSibling(child);
                    childCount++;
                }
            }
            catch
            {
            }
        }

        private static Rectangle TryGetVisibleElementRect(AutomationElement el, Rectangle winBounds, float dpi)
        {
            try
            {
                if (el.Current.IsOffscreen) return Rectangle.Empty;
                System.Windows.Rect br = el.Current.BoundingRectangle;
                if (br.IsEmpty || double.IsInfinity(br.Width) || double.IsInfinity(br.Height)) return Rectangle.Empty;
                int floor = (int)Math.Round(BaseMinImageSize * Math.Max(1f, dpi));
                if (br.Width < floor || br.Height < floor) return Rectangle.Empty;
                Rectangle raw = new Rectangle(
                    (int)Math.Round(br.Left),
                    (int)Math.Round(br.Top),
                    (int)Math.Round(br.Width),
                    (int)Math.Round(br.Height));
                Rectangle clipped = Rectangle.Intersect(raw, winBounds);
                if (clipped.Width < floor || clipped.Height < floor) return Rectangle.Empty;
                return clipped;
            }
            catch
            {
                return Rectangle.Empty;
            }
        }

        private static bool ShouldIncludeUiaElement(ControlType ct, Rectangle r, float dpi)
        {
            if (ct == null) return false;
            if (ct == ControlType.Image)
            {
                return IsMeaningfulRegionSize(r, dpi, true);
            }
            if (StructuralControlTypes.Contains(ct))
            {
                return IsMeaningfulRegionSize(r, dpi, false);
            }
            if (ct == ControlType.Button || ct == ControlType.Text)
            {
                float s = Math.Max(1f, dpi);
                return r.Width >= (int)Math.Round(120 * s) && r.Height >= (int)Math.Round(56 * s);
            }
            return false;
        }

        /// <summary>
        /// Checks whether the large central body of a window lacks inner sub-regions
        /// (e.g. Chromium toolbar exposed UIA tabs, leaving the inner page canvas empty).
        /// </summary>
        public static bool NeedsInnerContentCvFallback(WindowSnapItem win, List<Rectangle> extraCandidates = null)
        {
            if (win == null) return false;
            Rectangle client = win.ClientBounds;
            long clientArea = (long)client.Width * client.Height;
            if (clientArea <= 0) return false;

            int bodyInnerCount = 0;
            Point center = HelperUtils.RectCenter(client);
            lock (win.SubRegionsLock)
            {
                for (int i = 0; i < win.SubRegions.Count; i++)
                {
                    Rectangle r = win.SubRegions[i];
                    long area = (long)r.Width * r.Height;
                    if (r.Contains(center) && area < (long)(clientArea * 0.78) && area >= BaseMinArea)
                    {
                        bodyInnerCount++;
                    }
                }
            }
            if (extraCandidates != null)
            {
                for (int i = 0; i < extraCandidates.Count; i++)
                {
                    Rectangle r = extraCandidates[i];
                    long area = (long)r.Width * r.Height;
                    if (r.Contains(center) && area < (long)(clientArea * 0.78) && area >= BaseMinArea)
                    {
                        bodyInnerCount++;
                    }
                }
            }
            return bodyInnerCount < 2;
        }

        /// <summary>
        /// Layer 3 (thread-safe via snap.BitmapLock): Fast pixel-CV divider & visual-block splitter for opaque / self-drawn windows
        /// (e.g. WeChat, PotPlayer, mpv, Flutter, Qt, RDP) when Win32 + UIA yield few sub-regions.
        /// </summary>
        public static List<Rectangle> SplitWindowByCvRegions(FrozenDesktopSnapshot snap, WindowSnapItem win)
        {
            List<Rectangle> outRects = new List<Rectangle>();
            if (snap == null || snap.IsDisposed || win == null) return outRects;

            Rectangle region = Rectangle.Intersect(win.ClientBounds, snap.VirtualBounds);
            if (region.Width < 160 || region.Height < 120) return outRects;

            byte[] gray;
            int gw, gh, step;
            if (!ContentRegionDetector.ExtractDownsampledLuma(snap, region, 360, 24, out gray, out gw, out gh, out step)) return outRects;
            if (gw < 48 || gh < 36) return outRects;

            // 1. Video letterbox / pillarbox inner canvas detection.
            Rectangle trimmedVideo;
            if (ContentRegionDetector.TryTrimDarkBorders(gray, gw, gh, step, region, false, 120, 90, out trimmedVideo))
            {
                AddIfDistinct(outRects, trimmedVideo, 8);
            }

            // 2. Detect strong horizontal dividers (header/toolbar/composer/status splits).
            List<int> hSplits = new List<int>();
            hSplits.Add(0);
            int lastH = 0;
            int minHGap = Math.Max(10, gh / 10);
            for (int y = minHGap; y < gh - minHGap; y++)
            {
                if (y - lastH < minHGap) continue;
                if (ContentRegionDetector.IsHorizontalDividerLine(gray, gw, y, 0.68, 0.74))
                {
                    hSplits.Add(y);
                    lastH = y;
                    if (hSplits.Count >= 5) break;
                }
            }
            hSplits.Add(gh);

            // 3. Detect strong vertical dividers (left rail / split panes / right sidebar) across the tallest band.
            int mainTop = 0;
            int mainBot = gh;
            int maxBandH = 0;
            for (int i = 0; i < hSplits.Count - 1; i++)
            {
                int bh = hSplits[i + 1] - hSplits[i];
                if (bh > maxBandH)
                {
                    maxBandH = bh;
                    mainTop = hSplits[i];
                    mainBot = hSplits[i + 1];
                }
            }

            List<int> vSplits = new List<int>();
            vSplits.Add(0);
            int lastV = 0;
            int minVGap = Math.Max(14, gw / 10);
            for (int x = minVGap; x < gw - minVGap; x++)
            {
                if (x - lastV < minVGap) continue;
                if (ContentRegionDetector.IsVerticalDividerLine(gray, gw, mainTop, mainBot - 1, x, 20, 0.68, 0.74))
                {
                    vSplits.Add(x);
                    lastV = x;
                    if (vSplits.Count >= 5) break;
                }
            }
            vSplits.Add(gw);

            float dpi = NativeMethods.GetMonitorDpiScaleAt(HelperUtils.RectCenter(region));
            // Emit horizontal bands & vertical grid sub-panels.
            for (int r = 0; r < hSplits.Count - 1; r++)
            {
                int y0 = hSplits[r];
                int y1 = hSplits[r + 1];
                Rectangle bandRect = ContentRegionDetector.ProjectGridRectToScreen(region, 0, y0, gw, y1, step);
                if (IsMeaningfulRegionSize(bandRect, dpi, false))
                {
                    AddIfDistinct(outRects, bandRect, 8);
                }

                if (y0 == mainTop && y1 == mainBot && vSplits.Count > 2)
                {
                    for (int c = 0; c < vSplits.Count - 1; c++)
                    {
                        Rectangle cellRect = ContentRegionDetector.ProjectGridRectToScreen(region, vSplits[c], y0, vSplits[c + 1], y1, step);
                        if (IsMeaningfulRegionSize(cellRect, dpi, false))
                        {
                            AddIfDistinct(outRects, cellRect, 8);
                        }
                    }
                }
            }

            // Also emit full-height vertical columns when vertical dividers span the full window.
            if (vSplits.Count > 2)
            {
                for (int c = 0; c < vSplits.Count - 1; c++)
                {
                    Rectangle colRect = ContentRegionDetector.ProjectGridRectToScreen(region, vSplits[c], 0, vSplits[c + 1], gh, step);
                    if (IsMeaningfulRegionSize(colRect, dpi, false))
                    {
                        AddIfDistinct(outRects, colRect, 8);
                    }
                }
            }

            return outRects;
        }

        /// <summary>
        /// Builds a deduplicated, nested hierarchy stack of regions containing screenPt,
        /// ordered from innermost (index 0) to outermost (window client -> window bounds -> monitor full screen).
        /// </summary>
        public static List<Rectangle> GetRegionStackAt(
            WindowSnapItem win,
            Point screenPt,
            Rectangle activeMonitorBounds)
        {
            List<Rectangle> candidates = new List<Rectangle>();
            if (win != null)
            {
                List<Rectangle> snapshotCopy;
                lock (win.SubRegionsLock)
                {
                    snapshotCopy = new List<Rectangle>(win.SubRegions);
                }

                for (int i = 0; i < snapshotCopy.Count; i++)
                {
                    Rectangle r = snapshotCopy[i];
                    if (r.Width >= BaseMinImageSize && r.Height >= BaseMinImageSize && r.Contains(screenPt))
                    {
                        candidates.Add(r);
                    }
                }
                if (win.ClientBounds.Width >= BaseMinWidth && win.ClientBounds.Height >= BaseMinHeight && win.ClientBounds.Contains(screenPt))
                {
                    candidates.Add(win.ClientBounds);
                }
                if (win.Bounds.Width >= BaseMinWidth && win.Bounds.Height >= BaseMinHeight && win.Bounds.Contains(screenPt))
                {
                    candidates.Add(win.Bounds);
                }

                // Sort smallest (innermost) first so ClientBounds/Bounds always appear in monotonic area order.
                candidates.Sort(delegate(Rectangle a, Rectangle b)
                {
                    long areaA = (long)a.Width * a.Height;
                    long areaB = (long)b.Width * b.Height;
                    return areaA.CompareTo(areaB);
                });
            }

            List<Rectangle> stack = new List<Rectangle>();
            for (int i = 0; i < candidates.Count; i++)
            {
                AddHierarchyStep(stack, candidates[i], true);
            }

            if (activeMonitorBounds.Width > 0 && activeMonitorBounds.Height > 0)
            {
                AddHierarchyStep(stack, activeMonitorBounds, false);
            }

            return stack;
        }

        public static void MergeRegionsIntoWindow(WindowSnapItem win, List<Rectangle> additions)
        {
            if (win == null || additions == null || additions.Count == 0) return;
            lock (win.SubRegionsLock)
            {
                for (int i = 0; i < additions.Count; i++)
                {
                    AddIfDistinct(win.SubRegions, additions[i], 6);
                }
            }
        }

        private static void AddHierarchyStep(List<Rectangle> stack, Rectangle candidate, bool requireNested)
        {
            if (candidate.Width < BaseMinImageSize || candidate.Height < BaseMinImageSize) return;
            if (stack.Count > 0)
            {
                Rectangle prev = stack[stack.Count - 1];
                if (AreNearlyEqual(prev, candidate, 8)) return;
                long prevArea = (long)prev.Width * prev.Height;
                long candArea = (long)candidate.Width * candidate.Height;
                if (candArea < prevArea) return;
                // Require candidate to mostly contain prev (with 8px tolerance) so Wheel/Tab never steps sideways to orthogonal strips.
                if (requireNested)
                {
                    if (candidate.Left > prev.Left + 8 ||
                        candidate.Top > prev.Top + 8 ||
                        candidate.Right < prev.Right - 8 ||
                        candidate.Bottom < prev.Bottom - 8)
                    {
                        return;
                    }
                }
                // Skip nearly identical wrappers so every wheel/Tab step makes a visibly meaningful jump.
                if (candArea < (long)(prevArea * 1.12) &&
                    Math.Abs(prev.Left - candidate.Left) <= 14 &&
                    Math.Abs(prev.Top - candidate.Top) <= 14 &&
                    Math.Abs(prev.Right - candidate.Right) <= 14 &&
                    Math.Abs(prev.Bottom - candidate.Bottom) <= 14)
                {
                    return;
                }
            }
            stack.Add(candidate);
        }

        private static void AddIfDistinct(List<Rectangle> list, Rectangle r, int tol)
        {
            for (int i = 0; i < list.Count; i++)
            {
                if (AreNearlyEqual(list[i], r, tol)) return;
            }
            list.Add(r);
        }

        private static bool AreNearlyEqual(Rectangle a, Rectangle b, int tol)
        {
            return Math.Abs(a.Left - b.Left) <= tol &&
                   Math.Abs(a.Top - b.Top) <= tol &&
                   Math.Abs(a.Right - b.Right) <= tol &&
                   Math.Abs(a.Bottom - b.Bottom) <= tol;
        }
    }
}

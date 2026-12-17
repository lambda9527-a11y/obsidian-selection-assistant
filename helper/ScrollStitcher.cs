using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace SelectionHelper
{
    internal enum ScrollFrameOutcome
    {
        Accepted,
        NoMovement,
        ScrolledBackward,
        NoOverlap,
        LimitReached
    }

    internal sealed class ScrollStepReport
    {
        public ScrollFrameOutcome Outcome;
        public int DeltaY;
        public double Confidence;
        public int TotalWidth;
        public int TotalHeight;
        public int FrameCount;
        public bool HasStaticSidebar;
        public int StickyHeaderHeight;
        public int StickyFooterHeight;
        public string DebugSummary;
    }

    /// <summary>
    /// Scrolling long-screenshot stitcher implemented in zero-dependency managed C#:
    /// - Automatic sticky header / sticky footer / scrollbar & fixed-sidebar masking
    /// - 2-stage coarse 1D row signature + fine 2D trimmed-MAD/NCC overlap matching
    /// - Strip-buffered memory layout with hard 20,000 px / 256 MB safety limits.
    /// </summary>
    internal sealed class ScrollStitcher : IDisposable
    {
        public const int MaxStitchedHeight = 20000;
        public const long MaxRawMemoryBytes = 256L * 1024L * 1024L;

        private sealed class FrameLuma
        {
            public int Width;
            public int Height;
            public int SubWidth;
            public int StepX;
            public byte[] Luma; // SubWidth * Height
            public float[] RowMean; // Height
            public float[] RowGrad; // Height
        }

        private readonly List<Bitmap> _strips = new List<Bitmap>();
        private Bitmap _frame0;
        private Bitmap _lastFrame;
        private FrameLuma _lastLuma;
        private bool _initialized;
        private bool _stickyAnalyzed;
        private int _stickyTop;
        private int _stickyBottom;
        private bool _hasStaticSidebar;
        private int _width;
        private int _stitchedBodyHeight;
        private int _acceptedFrames;
        private bool _disposed;

        public int Width { get { return _width; } }
        public int CurrentTotalHeight
        {
            get
            {
                if (!_initialized) return 0;
                if (_strips.Count == 0 && _frame0 != null) return _frame0.Height;
                return _stitchedBodyHeight + _stickyBottom;
            }
        }
        public int AcceptedFrames { get { return _acceptedFrames; } }
        public bool HasStaticSidebar { get { return _hasStaticSidebar; } }
        public int ActiveBandHeight
        {
            get
            {
                if (_lastLuma == null) return 0;
                return Math.Max(1, _lastLuma.Height - _stickyTop - _stickyBottom);
            }
        }

        /// <summary>
        /// Fast subsampled frame-to-frame luminance change detector (~0.4ms) used by auto-scroll
        /// to confirm smooth-scroll animation has settled. Reflects active local motion even when
        /// narrow centered text sits inside ultrawide margins (e.g. 5120x1440).
        /// </summary>
        public static double ComputeQuickFrameMad(Bitmap a, Bitmap b)
        {
            if (a == null || b == null || a.Width != b.Width || a.Height != b.Height || a.Width < 4 || a.Height < 4)
            {
                return 255.0;
            }

            int w = a.Width;
            int h = a.Height;
            int stepX = Math.Max(4, w / 128);
            int stepY = Math.Max(4, h / 96);
            BitmapData bdA = null;
            BitmapData bdB = null;
            try
            {
                Rectangle rect = new Rectangle(0, 0, w, h);
                bdA = a.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                bdB = b.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                int strideA = bdA.Stride;
                int strideB = bdB.Stride;
                int absStrideA = Math.Abs(strideA);
                int absStrideB = Math.Abs(strideB);
                byte[] rowA = new byte[absStrideA];
                byte[] rowB = new byte[absStrideB];

                long totalDiff = 0;
                long totalSamples = 0;
                long changedSamples = 0;
                long changedDiff = 0;
                for (int y = 0; y < h; y += stepY)
                {
                    Marshal.Copy(IntPtr.Add(bdA.Scan0, y * strideA), rowA, 0, absStrideA);
                    Marshal.Copy(IntPtr.Add(bdB.Scan0, y * strideB), rowB, 0, absStrideB);
                    for (int x = 0; x < w; x += stepX)
                    {
                        int off = x * 4;
                        int lA = (rowA[off + 2] * 77 + rowA[off + 1] * 150 + rowA[off] * 29) >> 8;
                        int lB = (rowB[off + 2] * 77 + rowB[off + 1] * 150 + rowB[off] * 29) >> 8;
                        int d = Math.Abs(lA - lB);
                        totalDiff += d;
                        totalSamples++;
                        if (d >= 4)
                        {
                            changedDiff += d;
                            changedSamples++;
                        }
                    }
                }
                if (totalSamples == 0) return 0.0;
                double globalMad = (double)totalDiff / totalSamples;
                if (changedSamples >= Math.Max(12, totalSamples / 65))
                {
                    double localBoost = (double)changedDiff / Math.Max(1, totalSamples / 8);
                    return Math.Max(globalMad, localBoost);
                }
                return globalMad;
            }
            catch
            {
                return 255.0;
            }
            finally
            {
                if (bdA != null) { try { a.UnlockBits(bdA); } catch { } }
                if (bdB != null) { try { b.UnlockBits(bdB); } catch { } }
            }
        }

        private ScrollStepReport CreateReport(ScrollFrameOutcome outcome)
        {
            return CreateReport(outcome, 0, 0.0, "");
        }

        private ScrollStepReport CreateReport(ScrollFrameOutcome outcome, int deltaY, double confidence, string debugSummary = "")
        {
            ScrollStepReport rep = new ScrollStepReport();
            rep.Outcome = outcome;
            rep.DeltaY = deltaY;
            rep.Confidence = confidence;
            rep.TotalWidth = _width;
            rep.TotalHeight = CurrentTotalHeight;
            rep.FrameCount = _acceptedFrames;
            rep.HasStaticSidebar = _hasStaticSidebar;
            rep.StickyHeaderHeight = _stickyTop;
            rep.StickyFooterHeight = _stickyBottom;
            rep.DebugSummary = debugSummary ?? "";
            return rep;
        }

        public ScrollStepReport PushFrame(Bitmap capturedFrame)
        {
            if (_disposed || capturedFrame == null || capturedFrame.Width <= 0 || capturedFrame.Height <= 0)
            {
                ScrollStepReport invalid = new ScrollStepReport();
                invalid.Outcome = ScrollFrameOutcome.NoOverlap;
                return invalid;
            }

            if (!_initialized)
            {
                _width = capturedFrame.Width;
                _frame0 = CloneBitmap(capturedFrame);
                _lastFrame = CloneBitmap(capturedFrame);
                _lastLuma = ExtractFrameLuma(capturedFrame);
                _initialized = true;
                _acceptedFrames = 1;
                return CreateReport(ScrollFrameOutcome.Accepted);
            }

            if (capturedFrame.Width != _width || capturedFrame.Height != _lastLuma.Height)
            {
                return CreateReport(ScrollFrameOutcome.NoOverlap);
            }

            FrameLuma curLuma = ExtractFrameLuma(capturedFrame);
            if (curLuma == null)
            {
                return CreateReport(ScrollFrameOutcome.NoOverlap);
            }

            // Detect no-movement quickly using both global MAD and local changed-pixel coverage
            // so narrow centered content on ultrawide monitors (e.g. 5120x1440) is never misread as static.
            if (IsNearlyIdenticalPair(_lastLuma, curLuma, 0, curLuma.Height, null))
            {
                return CreateReport(ScrollFrameOutcome.NoMovement);
            }

            // Compute fresh per-pair active masks so delayed sticky headers, fixed sidebars, right outlines,
            // and wide margins never corrupt matching even if they appear mid-scroll.
            int pairStickyTop, pairStickyBottom;
            bool[] pairActiveCols;
            bool pairStaticSidebar;
            int activeColCount;
            ComputePairActiveMasks(
                _lastLuma,
                curLuma,
                out pairStickyTop,
                out pairStickyBottom,
                out pairActiveCols,
                out pairStaticSidebar,
                out activeColCount);

            int matchTop = _stickyAnalyzed ? Math.Max(_stickyTop, pairStickyTop) : pairStickyTop;
            int matchBottom = curLuma.Height - (_stickyAnalyzed ? Math.Max(_stickyBottom, pairStickyBottom) : pairStickyBottom);
            if (matchBottom - matchTop < 48)
            {
                matchTop = _stickyAnalyzed ? _stickyTop : 0;
                matchBottom = curLuma.Height - (_stickyAnalyzed ? _stickyBottom : 0);
            }

            if (IsNearlyIdenticalPair(_lastLuma, curLuma, matchTop, matchBottom, pairActiveCols))
            {
                return CreateReport(ScrollFrameOutcome.NoMovement);
            }

            int dy;
            double ncc;
            string matchDiag;
            if (!EstimateVerticalShift(_lastLuma, curLuma, matchTop, matchBottom, pairActiveCols, out dy, out ncc, out matchDiag))
            {
                // Detect upward/backward scroll above _lastFrame so auto-backtrack never overshoots further upward.
                int revDy;
                double revNcc;
                string revDiag;
                bool scrolledUp = EstimateVerticalShift(curLuma, _lastLuma, matchTop, matchBottom, pairActiveCols, out revDy, out revNcc, out revDiag);
                string dbg = string.Format("roi={0}x{1} band={2}..{3} cols={4}/{5} {6}",
                    curLuma.Width, curLuma.Height, matchTop, matchBottom, activeColCount, curLuma.SubWidth, matchDiag);
                return scrolledUp
                    ? CreateReport(ScrollFrameOutcome.ScrolledBackward, -revDy, revNcc, dbg)
                    : CreateReport(ScrollFrameOutcome.NoOverlap, 0, 0.0, dbg);
            }

            if (!_stickyAnalyzed)
            {
                _stickyTop = pairStickyTop;
                _stickyBottom = pairStickyBottom;
                _hasStaticSidebar = pairStaticSidebar;
                _stickyAnalyzed = true;

                // Commit initial frame minus sticky footer (footer will be appended from the final frame).
                int baseBodyH = Math.Max(1, _frame0.Height - _stickyBottom);
                Bitmap firstStrip = CropVerticalStrip(_frame0, 0, baseBodyH);
                _strips.Add(firstStrip);
                _stitchedBodyHeight = firstStrip.Height;
            }
            else if (pairStickyTop > _stickyTop && pairStickyTop <= (int)(curLuma.Height * 0.30))
            {
                // Safe to absorb a delayed sticky header that appeared after scrolling started.
                _stickyTop = pairStickyTop;
            }

            int stitchBottom = curLuma.Height - _stickyBottom;
            int stitchTop = Math.Min(_stickyTop, Math.Max(0, stitchBottom - 16));

            // Enforce hard height and RAM safety caps before appending.
            int nextTotalH = _stitchedBodyHeight + dy + _stickyBottom;
            long nextRawBytes = (long)_width * (long)nextTotalH * 4L;
            if (nextTotalH > MaxStitchedHeight || nextRawBytes > MaxRawMemoryBytes)
            {
                return CreateReport(ScrollFrameOutcome.LimitReached);
            }

            int stripStartY = Math.Max(stitchTop, stitchBottom - dy);
            int stripH = stitchBottom - stripStartY;
            if (stripH <= 0)
            {
                return CreateReport(ScrollFrameOutcome.NoMovement);
            }

            Bitmap newStrip = CropVerticalStrip(capturedFrame, stripStartY, stripH);
            _strips.Add(newStrip);
            _stitchedBodyHeight += newStrip.Height;
            _acceptedFrames++;

            HelperUtils.SafeDispose(_lastFrame);
            _lastFrame = CloneBitmap(capturedFrame);
            _lastLuma = curLuma;

            return CreateReport(ScrollFrameOutcome.Accepted, dy, ncc, matchDiag);
        }

        public Bitmap FinalizeBitmap()
        {
            if (!_initialized || _frame0 == null) return null;
            if (_strips.Count == 0)
            {
                return CloneBitmap(_frame0);
            }

            int footerH = (_stickyBottom > 0 && _lastFrame != null && _stickyBottom < _lastFrame.Height) ? _stickyBottom : 0;
            int totalH = _stitchedBodyHeight + footerH;
            if (totalH <= 0 || _width <= 0) return CloneBitmap(_frame0);

            Bitmap result = new Bitmap(_width, totalH, PixelFormat.Format32bppArgb);
            try
            {
                using (Graphics g = Graphics.FromImage(result))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.InterpolationMode = InterpolationMode.NearestNeighbor;
                    int y = 0;
                    for (int i = 0; i < _strips.Count; i++)
                    {
                        Bitmap s = _strips[i];
                        g.DrawImageUnscaled(s, 0, y);
                        y += s.Height;
                        // Release each strip immediately after blitting to avoid 2x peak RAM on tall captures.
                        HelperUtils.SafeDispose(s);
                        _strips[i] = null;
                    }
                    _strips.Clear();
                    if (footerH > 0 && _lastFrame != null)
                    {
                        Rectangle srcFooter = new Rectangle(0, _lastFrame.Height - footerH, _width, footerH);
                        g.DrawImage(_lastFrame, new Rectangle(0, y, _width, footerH), srcFooter, GraphicsUnit.Pixel);
                    }
                }
                return result;
            }
            catch
            {
                HelperUtils.SafeDispose(result);
                throw;
            }
        }

        public Bitmap RenderPreviewThumbnail(int maxThumbW, int maxThumbH)
        {
            if (!_initialized || _frame0 == null) return null;
            int totalH = CurrentTotalHeight;
            if (totalH <= 0 || _width <= 0) return null;

            // Show the bottom-most portion when very tall so the user sees live stitching progress.
            int windowH = Math.Min(totalH, Math.Max(_frame0.Height * 3, 2400));
            double scale = Math.Min((double)maxThumbW / _width, (double)maxThumbH / windowH);
            int tw = Math.Max(24, (int)Math.Round(_width * scale));
            int th = Math.Max(24, (int)Math.Round(windowH * scale));

            Bitmap thumb = new Bitmap(tw, th, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(thumb))
            {
                g.Clear(Color.FromArgb(20, 22, 28));
                g.InterpolationMode = InterpolationMode.Bilinear;
                if (_strips.Count == 0)
                {
                    g.DrawImage(_frame0, new Rectangle(0, 0, tw, th));
                    return thumb;
                }

                int viewStartY = Math.Max(0, _stitchedBodyHeight - windowH);
                int curY = 0;
                for (int i = 0; i < _strips.Count; i++)
                {
                    Bitmap s = _strips[i];
                    int sEnd = curY + s.Height;
                    if (sEnd > viewStartY)
                    {
                        int srcY = Math.Max(0, viewStartY - curY);
                        int srcH = s.Height - srcY;
                        float dstY = (float)((curY + srcY - viewStartY) * scale);
                        float dstH = Math.Max(1f, (float)(srcH * scale));
                        g.DrawImage(s, new RectangleF(0, dstY, tw, dstH), new RectangleF(0, srcY, s.Width, srcH), GraphicsUnit.Pixel);
                    }
                    curY = sEnd;
                }
            }
            return thumb;
        }

        private static bool IsNearlyIdenticalPair(FrameLuma a, FrameLuma b, int yStart, int yEnd, bool[] activeCols)
        {
            int sw = a.SubWidth;
            long sum = 0;
            long count = 0;
            long changed = 0;
            for (int y = yStart; y < yEnd; y += 2)
            {
                int off = y * sw;
                for (int x = 0; x < sw; x++)
                {
                    if (activeCols != null && !activeCols[x]) continue;
                    int d = Math.Abs(a.Luma[off + x] - b.Luma[off + x]);
                    sum += d;
                    count++;
                    if (d >= 5) changed++;
                }
            }
            if (count == 0) return true;
            double mad = (double)sum / count;
            double changedRatio = (double)changed / count;
            return mad < 1.2 && changedRatio < 0.015;
        }

        private static void ComputePairActiveMasks(
            FrameLuma prev,
            FrameLuma cur,
            out int stickyTop,
            out int stickyBottom,
            out bool[] activeCols,
            out bool hasStaticSidebar,
            out int activeCount)
        {
            int h = prev.Height;
            int sw = prev.SubWidth;
            int maxTop = (int)(h * 0.30);
            int maxBot = (int)(h * 0.25);

            // Detect top sticky header rows (contiguous static band from y=0 with actual UI structure, not blank margins).
            int top = 0;
            for (int y = 0; y < maxTop; y++)
            {
                if (ComputeRowStaticRatio(prev, cur, y) >= 0.95)
                {
                    top = y + 1;
                }
                else
                {
                    break;
                }
            }
            if (top >= 12 && BandHasStickyVisualStructure(prev, 0, top, h))
            {
                stickyTop = Math.Min(maxTop, top + 2);
            }
            else
            {
                stickyTop = 0;
            }

            // Detect bottom sticky footer rows (must contain real UI structure or distinct bar background, not blank padding).
            int bot = 0;
            for (int y = h - 1; y >= h - maxBot; y--)
            {
                if (ComputeRowStaticRatio(prev, cur, y) >= 0.95)
                {
                    bot = h - y;
                }
                else
                {
                    break;
                }
            }
            if (bot >= 12 && BandHasStickyVisualStructure(prev, h - bot, h, h))
            {
                stickyBottom = Math.Min(maxBot, bot + 2);
            }
            else
            {
                stickyBottom = 0;
            }

            // Detect static vertical columns per frame pair (right scrollbar, fixed left/right sidebars, wide blank margins).
            activeCols = new bool[sw];
            int bandTop = stickyTop;
            int bandBot = Math.Max(bandTop + 10, h - stickyBottom);
            activeCount = 0;
            int leftStaticRun = 0;
            bool leftCounting = true;

            for (int x = 0; x < sw; x++)
            {
                double colDiff = 0;
                int changedRows = 0;
                int rows = 0;
                for (int y = bandTop; y < bandBot; y += 2)
                {
                    int d = Math.Abs(prev.Luma[y * sw + x] - cur.Luma[y * sw + x]);
                    colDiff += d;
                    if (d >= 5) changedRows++;
                    rows++;
                }
                double mean = rows > 0 ? colDiff / rows : 0;
                double changedFrac = rows > 0 ? (double)changedRows / rows : 0;
                bool inScrollbarZone = (sw - 1 - x) * prev.StepX <= 28;
                bool active = (mean >= 1.2 || changedFrac >= 0.03) && !inScrollbarZone;
                activeCols[x] = active;
                if (active)
                {
                    activeCount++;
                    leftCounting = false;
                }
                else if (leftCounting)
                {
                    leftStaticRun++;
                }
            }

            // Flag fixed sidebar only when left static region actually contains UI structure (not plain blank margin).
            hasStaticSidebar = false;
            if (leftStaticRun >= (int)(sw * 0.14))
            {
                int structuredCols = 0;
                for (int x = 1; x < leftStaticRun; x++)
                {
                    double grad = 0;
                    int rows = 0;
                    for (int y = bandTop; y < bandBot; y += 4)
                    {
                        grad += Math.Abs(prev.Luma[y * sw + x] - prev.Luma[y * sw + x - 1]);
                        rows++;
                    }
                    if (rows > 0 && (grad / rows) >= 1.2) structuredCols++;
                }
                hasStaticSidebar = structuredCols >= Math.Max(6, Math.Min(18, leftStaticRun / 6));
            }

            // Keep narrow centered columns (down to 6% width, min 12 sub-cols) instead of re-enabling static sidebars.
            if (activeCount < Math.Min(16, Math.Max(8, sw / 16)))
            {
                activeCount = 0;
                for (int x = 0; x < sw; x++)
                {
                    bool ok = (sw - 1 - x) * prev.StepX > 28;
                    activeCols[x] = ok;
                    if (ok) activeCount++;
                }
            }
        }

        private static bool BandHasStickyVisualStructure(FrameLuma frame, int yStart, int yEnd, int totalH)
        {
            if (yEnd <= yStart) return false;
            // Sample typical body background luminance near vertical center for contrast comparison.
            int midY = HelperUtils.Clamp(totalH / 2, 0, totalH - 1);
            float bodyRefMean = frame.RowMean[midY];

            int structuredRows = 0;
            int distinctBgRows = 0;
            for (int y = yStart; y < yEnd; y++)
            {
                if (frame.RowGrad[y] >= 1.2f) structuredRows++;
                if (Math.Abs(frame.RowMean[y] - bodyRefMean) >= 8.0f) distinctBgRows++;
            }
            int span = yEnd - yStart;
            return structuredRows >= 3 || distinctBgRows >= Math.Max(4, span / 2);
        }

        private static double ComputeRowStaticRatio(FrameLuma a, FrameLuma b, int y)
        {
            int sw = a.SubWidth;
            int off = y * sw;
            int staticCount = 0;
            for (int x = 0; x < sw; x++)
            {
                if (Math.Abs(a.Luma[off + x] - b.Luma[off + x]) <= 6) staticCount++;
            }
            return sw > 0 ? (double)staticCount / sw : 0;
        }

        private static int[] PickActiveProbeColumns(bool[] activeCols, int sw, int maxProbes)
        {
            List<int> allActive = new List<int>(sw);
            for (int x = 0; x < sw; x++)
            {
                if (activeCols == null || activeCols[x]) allActive.Add(x);
            }
            if (allActive.Count == 0) return new int[0];
            if (allActive.Count <= maxProbes) return allActive.ToArray();

            int[] probes = new int[maxProbes];
            for (int i = 0; i < maxProbes; i++)
            {
                int idx = (int)((long)i * (allActive.Count - 1) / Math.Max(1, maxProbes - 1));
                probes[i] = allActive[idx];
            }
            return probes;
        }

        private static bool EstimateVerticalShift(
            FrameLuma prev,
            FrameLuma cur,
            int activeTop,
            int activeBottom,
            bool[] activeCols,
            out int bestDy,
            out double bestNcc,
            out string diag)
        {
            bestDy = 0;
            bestNcc = -1.0;
            diag = "";

            int activeH = activeBottom - activeTop;
            if (activeH < 48)
            {
                diag = "activeH<48";
                return false;
            }

            int[] probeCols = PickActiveProbeColumns(activeCols, prev.SubWidth, 28);
            if (probeCols.Length < 4)
            {
                diag = "probeCols<4";
                return false;
            }

            int stripH = HelperUtils.Clamp(activeH / 4, 28, 72);
            int searchBottom = activeBottom - stripH - 4;
            int primarySearchTop = Math.Max(activeTop + 4, activeBottom - stripH - Math.Max(48, activeH / 4));
            int expandedSearchTop = Math.Max(activeTop + 4, activeTop + activeH / 3);

            // Probe 1: lowest sufficiently textured strip near bottom of prev (catches up to ~82% viewport jumps).
            int t1 = PickTemplateStripY(prev, primarySearchTop, searchBottom, stripH, activeCols, expandedSearchTop);
            string d1;
            if (EstimateVerticalShiftWithTemplate(prev, cur, activeTop, activeBottom, activeCols, probeCols, t1, stripH, out bestDy, out bestNcc, out d1))
            {
                diag = "t1:" + d1;
                return true;
            }

            // Probe 2: lower-mid body strip (survives bottom overlays, floating FABs, tooltips, or blank gaps).
            int midBottom = Math.Max(activeTop + 4, activeTop + (activeH * 2) / 3 - stripH);
            int midTop = Math.Max(activeTop + 4, activeTop + activeH / 4);
            string d2 = "";
            if (midBottom >= midTop)
            {
                int t2 = PickTemplateStripY(prev, midTop, midBottom, stripH, activeCols, midTop);
                if (Math.Abs(t2 - t1) >= 16 &&
                    EstimateVerticalShiftWithTemplate(prev, cur, activeTop, activeBottom, activeCols, probeCols, t2, stripH, out bestDy, out bestNcc, out d2))
                {
                    diag = "t2:" + d2;
                    return true;
                }
            }

            // Probe 3: upper-mid body strip (survives large dynamic video/image/card in lower half on moderate scroll steps).
            int upperBottom = Math.Max(activeTop + 4, activeTop + (activeH * 45) / 100 - stripH / 2);
            int upperTop = Math.Max(activeTop + 4, activeTop + activeH / 6);
            string d3 = "";
            if (upperBottom >= upperTop)
            {
                int t3 = PickTemplateStripY(prev, upperTop, upperBottom, stripH, activeCols, upperTop);
                if (Math.Abs(t3 - t1) >= 16 &&
                    EstimateVerticalShiftWithTemplate(prev, cur, activeTop, activeBottom, activeCols, probeCols, t3, stripH, out bestDy, out bestNcc, out d3))
                {
                    diag = "t3:" + d3;
                    return true;
                }
            }

            diag = "fail(" + d1 + (d2.Length > 0 ? ";" + d2 : "") + (d3.Length > 0 ? ";" + d3 : "") + ")";
            return false;
        }

        private static int PickTemplateStripY(
            FrameLuma prev,
            int preferredSearchTop,
            int searchBottom,
            int stripH,
            bool[] activeCols,
            int expandedSearchTop)
        {
            int fallbackY = Math.Max(0, searchBottom);
            if (searchBottom < preferredSearchTop) return fallbackY;

            int activeColCount = 0;
            for (int x = 0; x < prev.SubWidth; x++)
            {
                if (activeCols == null || activeCols[x]) activeColCount++;
            }
            double minMeaningfulEnergy = Math.Max(100.0, (stripH / 2.0) * Math.Max(12, activeColCount) * 0.35);

            int chosenY;
            double maxEnergy = ScanTemplateWindow(prev, preferredSearchTop, searchBottom, stripH, activeCols, out chosenY);
            if (maxEnergy >= minMeaningfulEnergy || expandedSearchTop >= preferredSearchTop)
            {
                return chosenY;
            }

            int expandedChosenY;
            double expandedMax = ScanTemplateWindow(prev, expandedSearchTop, searchBottom, stripH, activeCols, out expandedChosenY);
            return expandedMax > maxEnergy * 1.25 ? expandedChosenY : chosenY;
        }

        private static double ScanTemplateWindow(
            FrameLuma prev,
            int searchTop,
            int searchBottom,
            int stripH,
            bool[] activeCols,
            out int chosenY)
        {
            chosenY = searchBottom;
            if (searchBottom < searchTop) return 0.0;
            int sampleCount = (searchBottom - searchTop) / 8 + 1;
            double[] energies = new double[sampleCount];
            double maxEnergy = 0.0;
            for (int idx = 0, y = searchBottom; idx < sampleCount; idx++, y -= 8)
            {
                double v = ComputeStripTextureEnergy(prev, y, stripH, activeCols);
                energies[idx] = v;
                if (v > maxEnergy) maxEnergy = v;
            }
            double minAcceptEnergy = maxEnergy * 0.38;
            for (int idx = 0, y = searchBottom; idx < sampleCount; idx++, y -= 8)
            {
                if (energies[idx] >= minAcceptEnergy && energies[idx] > 0)
                {
                    chosenY = y;
                    break;
                }
            }
            return maxEnergy;
        }

        private static bool EstimateVerticalShiftWithTemplate(
            FrameLuma prev,
            FrameLuma cur,
            int activeTop,
            int activeBottom,
            bool[] activeCols,
            int[] probeCols,
            int templateY,
            int stripH,
            out int bestDy,
            out double bestNcc,
            out string diag)
        {
            bestDy = 0;
            bestNcc = -1.0;
            diag = "";

            int activeH = activeBottom - activeTop;
            int minDy = 4;
            int maxDy = templateY - activeTop;
            if (maxDy < minDy)
            {
                diag = "maxDy<minDy";
                return false;
            }

            // Stage 1: Direct 2D sparse-column coarse SAD strictly over active scrolling columns
            // (immune to static left/right sidebars and preserves full horizontal layout signatures).
            const int TopK = 12;
            int[] candDy = new int[TopK];
            long[] candErr = new long[TopK];
            for (int i = 0; i < TopK; i++)
            {
                candDy[i] = -1;
                candErr[i] = long.MaxValue;
            }

            int sw = prev.SubWidth;
            byte[] prevLuma = prev.Luma;
            byte[] curLuma = cur.Luma;
            int pCount = probeCols.Length;
            int rowStride = stripH >= 48 ? 4 : 2;

            for (int dy = minDy; dy <= maxDy; dy += 2)
            {
                int curY = templateY - dy;
                long err = 0;
                for (int r = 0; r < stripH; r += rowStride)
                {
                    int offP = (templateY + r) * sw;
                    int offC = (curY + r) * sw;
                    for (int p = 0; p < pCount; p++)
                    {
                        int col = probeCols[p];
                        err += Math.Abs(prevLuma[offP + col] - curLuma[offC + col]);
                    }
                }

                bool merged = false;
                for (int k = 0; k < TopK; k++)
                {
                    if (candDy[k] >= 0 && Math.Abs(candDy[k] - dy) < 4)
                    {
                        if (err < candErr[k])
                        {
                            candDy[k] = dy;
                            candErr[k] = err;
                        }
                        merged = true;
                        break;
                    }
                }
                if (merged) continue;
                int worstIdx = 0;
                for (int k = 1; k < TopK; k++)
                {
                    if (candErr[k] > candErr[worstIdx]) worstIdx = k;
                }
                if (err < candErr[worstIdx])
                {
                    candDy[worstIdx] = dy;
                    candErr[worstIdx] = err;
                }
            }

            // Stage 2: Fine 2D NCC + MAD refinement on template strip, followed by outlier-proof
            // Multi-Band Trimmed Consensus across the full vertical overlap.
            double bestScore = -1.0;
            double bestMad = 255.0;
            double secondPeakScore = -1.0;
            int bestCandidate = -1;
            int bestBandsUsed = 0;

            int minOverlapH = Math.Min(activeH / 2, Math.Max(40, Math.Min(80, activeH / 6)));

            for (int k = 0; k < TopK; k++)
            {
                if (candDy[k] < minDy) continue;
                int localBestDy = candDy[k];
                double localStripNcc = -1.0;
                double localStripMad = 255.0;

                for (int d = Math.Max(minDy, candDy[k] - 2); d <= Math.Min(maxDy, candDy[k] + 2); d++)
                {
                    double mad;
                    bool isFlat;
                    double ncc = ComputeStripNccAndMad(prev, cur, templateY, templateY - d, stripH, activeCols, 2, out mad, out isFlat);
                    if (isFlat) continue;
                    if (ncc > localStripNcc || (Math.Abs(ncc - localStripNcc) < 0.002 && mad < localStripMad))
                    {
                        localStripNcc = ncc;
                        localStripMad = mad;
                        localBestDy = d;
                    }
                }

                if (localStripNcc < 0.60 || localStripMad > 30.0) continue;

                int overlapH = activeH - localBestDy;
                if (overlapH < minOverlapH) continue;

                double consScore;
                double consMad;
                int usedBands;
                if (!ComputeTrimmedMultiBandConsensus(
                    prev, cur, activeTop + localBestDy, activeTop, overlapH, activeCols, out consScore, out consMad, out usedBands))
                {
                    continue;
                }

                if (consScore > bestScore || (Math.Abs(consScore - bestScore) < 0.002 && consMad < bestMad))
                {
                    if (bestCandidate >= 0 && Math.Abs(bestCandidate - localBestDy) >= 8)
                    {
                        secondPeakScore = Math.Max(secondPeakScore, bestScore);
                    }
                    bestScore = consScore;
                    bestMad = consMad;
                    bestCandidate = localBestDy;
                    bestBandsUsed = usedBands;
                }
                else if (bestCandidate >= 0 && Math.Abs(bestCandidate - localBestDy) >= 8)
                {
                    secondPeakScore = Math.Max(secondPeakScore, consScore);
                }
            }

            diag = string.Format("dy={0} ncc={1:F3} mad={2:F1} s2={3:F3} b={4}", bestCandidate, bestScore, bestMad, secondPeakScore, bestBandsUsed);
            if (bestCandidate < minDy) return false;
            bool uniqueEnough = (bestScore >= 0.96) || (secondPeakScore < 0) || ((bestScore - secondPeakScore) >= 0.025);
            if (bestScore >= 0.86 && bestMad <= 14.5 && uniqueEnough)
            {
                bestDy = bestCandidate;
                bestNcc = bestScore;
                return true;
            }
            return false;
        }

        private static bool ComputeTrimmedMultiBandConsensus(
            FrameLuma prev,
            FrameLuma cur,
            int prevOverlapTop,
            int curOverlapTop,
            int overlapH,
            bool[] activeCols,
            out double consensusNcc,
            out double consensusMad,
            out int texturedBandsUsed)
        {
            consensusNcc = -1.0;
            consensusMad = 255.0;
            texturedBandsUsed = 0;

            int bandCount = HelperUtils.Clamp(overlapH / 48, 1, 8);
            int bandH = overlapH / bandCount;
            if (bandH < 24)
            {
                bandCount = 1;
                bandH = overlapH;
            }

            List<double> texNccs = new List<double>(bandCount);
            List<double> texMads = new List<double>(bandCount);
            int mismatchFlatBands = 0;

            for (int b = 0; b < bandCount; b++)
            {
                int yOff = b * bandH;
                int h = (b == bandCount - 1) ? (overlapH - yOff) : bandH;
                int rowStep = Math.Max(2, h / 24);
                double mad;
                bool isFlat;
                double ncc = ComputeStripNccAndMad(prev, cur, prevOverlapTop + yOff, curOverlapTop + yOff, h, activeCols, rowStep, out mad, out isFlat);

                if (isFlat)
                {
                    if (mad > 3.5)
                    {
                        mismatchFlatBands++;
                        texNccs.Add(-0.5);
                        texMads.Add(mad);
                    }
                    continue;
                }

                texNccs.Add(ncc);
                texMads.Add(mad);
            }

            if (texNccs.Count == 0 || texNccs.Count == mismatchFlatBands)
            {
                return false;
            }

            int n = texNccs.Count;
            int[] order = new int[n];
            for (int i = 0; i < n; i++) order[i] = i;
            Array.Sort(order, delegate(int a, int b) { return texNccs[b].CompareTo(texNccs[a]); });

            int dropCount = n >= 4 ? (n / 4) : (n == 3 ? 1 : 0);
            int keepCount = Math.Max(1, n - dropCount);
            if (keepCount < (n + 1) / 2) keepCount = (n + 1) / 2;

            double sumNcc = 0.0;
            double sumMad = 0.0;
            for (int i = 0; i < keepCount; i++)
            {
                int idx = order[i];
                sumNcc += texNccs[idx];
                sumMad += texMads[idx];
            }

            consensusNcc = sumNcc / keepCount;
            consensusMad = sumMad / keepCount;
            texturedBandsUsed = keepCount;
            return true;
        }

        private static double ComputeStripTextureEnergy(FrameLuma f, int yStart, int stripH, bool[] activeCols)
        {
            int sw = f.SubWidth;
            double energy = 0;
            for (int r = 0; r < stripH; r += 2)
            {
                int off = (yStart + r) * sw;
                for (int x = 1; x < sw; x++)
                {
                    if (activeCols != null && !activeCols[x]) continue;
                    energy += Math.Abs(f.Luma[off + x] - f.Luma[off + x - 1]);
                }
                if (r > 0)
                {
                    energy += Math.Abs(f.RowMean[yStart + r] - f.RowMean[yStart + r - 2]) * 12.0;
                }
            }
            return energy;
        }

        private static double ComputeStripNccAndMad(
            FrameLuma prev,
            FrameLuma cur,
            int prevY,
            int curY,
            int stripH,
            bool[] activeCols,
            int rowStep,
            out double mad,
            out bool isFlat)
        {
            isFlat = false;
            int sw = prev.SubWidth;
            int step = Math.Max(1, rowStep);
            double sumA = 0, sumB = 0;
            int n = 0;
            for (int r = 0; r < stripH; r += step)
            {
                int offA = (prevY + r) * sw;
                int offB = (curY + r) * sw;
                for (int x = 0; x < sw; x++)
                {
                    if (activeCols != null && !activeCols[x]) continue;
                    sumA += prev.Luma[offA + x];
                    sumB += cur.Luma[offB + x];
                    n++;
                }
            }
            if (n < 24)
            {
                mad = 255.0;
                isFlat = true;
                return -1.0;
            }

            double meanA = sumA / n;
            double meanB = sumB / n;
            double num = 0, denA = 0, denB = 0, absSum = 0;
            for (int r = 0; r < stripH; r += step)
            {
                int offA = (prevY + r) * sw;
                int offB = (curY + r) * sw;
                for (int x = 0; x < sw; x++)
                {
                    if (activeCols != null && !activeCols[x]) continue;
                    double a = prev.Luma[offA + x];
                    double b = cur.Luma[offB + x];
                    double da = a - meanA;
                    double db = b - meanB;
                    num += da * db;
                    denA += da * da;
                    denB += db * db;
                    absSum += Math.Abs(a - b);
                }
            }
            mad = absSum / n;
            double varA = denA / n;
            double varB = denB / n;
            if (varA < 6.0 && varB < 6.0)
            {
                isFlat = true;
                return mad < 2.5 ? 1.0 : -1.0;
            }
            double denom = Math.Sqrt(denA * denB);
            if (denom < 1e-3)
            {
                isFlat = true;
                return mad < 2.5 ? 1.0 : -1.0;
            }
            return num / denom;
        }

        private static FrameLuma ExtractFrameLuma(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            int stepX = Math.Max(1, w / 360);
            int sw = Math.Max(1, w / stepX);
            int halfStep = stepX >= 2 ? (stepX / 2) : 0;

            BitmapData bd = null;
            try
            {
                bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                int stride = bd.Stride;
                int absStride = Math.Abs(stride);
                byte[] rowBuf = new byte[absStride];

                byte[] luma = new byte[sw * h];
                float[] rowMean = new float[h];
                float[] rowGrad = new float[h];

                for (int y = 0; y < h; y++)
                {
                    Marshal.Copy(IntPtr.Add(bd.Scan0, y * stride), rowBuf, 0, absStride);
                    int dstRow = y * sw;
                    int sum = 0;
                    int gradSum = 0;
                    byte prevPx = 0;
                    for (int x = 0; x < sw; x++)
                    {
                        int px = x * stepX;
                        int off = px * 4;
                        int lv1 = (rowBuf[off + 2] * 77 + rowBuf[off + 1] * 150 + rowBuf[off] * 29) >> 8;
                        byte lv;
                        if (halfStep > 0 && px + halfStep < w)
                        {
                            int off2 = (px + halfStep) * 4;
                            int lv2 = (rowBuf[off2 + 2] * 77 + rowBuf[off2 + 1] * 150 + rowBuf[off2] * 29) >> 8;
                            lv = (byte)((lv1 + lv2) >> 1);
                        }
                        else
                        {
                            lv = (byte)lv1;
                        }
                        luma[dstRow + x] = lv;
                        sum += lv;
                        if (x > 0) gradSum += Math.Abs(lv - prevPx);
                        prevPx = lv;
                    }
                    rowMean[y] = (float)sum / sw;
                    rowGrad[y] = sw > 1 ? (float)gradSum / (sw - 1) : 0f;
                }

                FrameLuma fl = new FrameLuma();
                fl.Width = w;
                fl.Height = h;
                fl.SubWidth = sw;
                fl.StepX = stepX;
                fl.Luma = luma;
                fl.RowMean = rowMean;
                fl.RowGrad = rowGrad;
                return fl;
            }
            catch
            {
                return null;
            }
            finally
            {
                if (bd != null)
                {
                    try { bmp.UnlockBits(bd); } catch { }
                }
            }
        }

        private static Bitmap CropVerticalStrip(Bitmap src, int yStart, int height)
        {
            Bitmap strip = new Bitmap(src.Width, height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(strip))
            {
                g.CompositingMode = CompositingMode.SourceCopy;
                g.DrawImage(src, new Rectangle(0, 0, src.Width, height), new Rectangle(0, yStart, src.Width, height), GraphicsUnit.Pixel);
            }
            return strip;
        }

        private static Bitmap CloneBitmap(Bitmap src)
        {
            Bitmap copy = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(copy))
            {
                g.CompositingMode = CompositingMode.SourceCopy;
                g.DrawImageUnscaled(src, 0, 0);
            }
            return copy;
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            for (int i = 0; i < _strips.Count; i++)
            {
                HelperUtils.SafeDispose(_strips[i]);
            }
            _strips.Clear();
            HelperUtils.SafeDispose(ref _frame0);
            HelperUtils.SafeDispose(ref _lastFrame);
        }
    }
}

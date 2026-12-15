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
        private bool[] _activeCols;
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

        private ScrollStepReport CreateReport(ScrollFrameOutcome outcome)
        {
            return CreateReport(outcome, 0, 0.0);
        }

        private ScrollStepReport CreateReport(ScrollFrameOutcome outcome, int deltaY, double confidence)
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

            // Detect no-movement quickly before analyzing sticky bands.
            double zeroDiff = ComputeBandMad(_lastLuma, curLuma, 0, curLuma.Height, _activeCols);
            if (zeroDiff < 1.8)
            {
                return CreateReport(ScrollFrameOutcome.NoMovement);
            }

            if (!_stickyAnalyzed)
            {
                AnalyzeStaticMasks(_lastLuma, curLuma);
                _stickyAnalyzed = true;

                // Commit initial frame minus sticky footer (footer will be appended from the final frame).
                int baseBodyH = Math.Max(1, _frame0.Height - _stickyBottom);
                Bitmap firstStrip = CropVerticalStrip(_frame0, 0, baseBodyH);
                _strips.Add(firstStrip);
                _stitchedBodyHeight = firstStrip.Height;
            }

            // Check static no-movement specifically inside the active scrolling band.
            int activeTop = _stickyTop;
            int activeBottom = curLuma.Height - _stickyBottom;
            double activeZeroDiff = ComputeBandMad(_lastLuma, curLuma, activeTop, activeBottom, _activeCols);
            if (activeZeroDiff < 1.8)
            {
                return CreateReport(ScrollFrameOutcome.NoMovement);
            }

            int dy;
            double ncc;
            if (!EstimateVerticalShift(_lastLuma, curLuma, activeTop, activeBottom, _activeCols, out dy, out ncc))
            {
                return CreateReport(ScrollFrameOutcome.NoOverlap);
            }

            // Enforce hard height and RAM safety caps before appending.
            int nextTotalH = _stitchedBodyHeight + dy + _stickyBottom;
            long nextRawBytes = (long)_width * (long)nextTotalH * 4L;
            if (nextTotalH > MaxStitchedHeight || nextRawBytes > MaxRawMemoryBytes)
            {
                return CreateReport(ScrollFrameOutcome.LimitReached);
            }

            int stripStartY = Math.Max(activeTop, activeBottom - dy);
            int stripH = activeBottom - stripStartY;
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

            return CreateReport(ScrollFrameOutcome.Accepted, dy, ncc);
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

        private void AnalyzeStaticMasks(FrameLuma prev, FrameLuma cur)
        {
            int h = prev.Height;
            int sw = prev.SubWidth;
            int maxTop = (int)(h * 0.30);
            int maxBot = (int)(h * 0.25);

            // Detect top sticky header rows (contiguous static band from y=0 with actual UI structure, not blank margins).
            int top = 0;
            for (int y = 0; y < maxTop; y++)
            {
                if (ComputeRowStaticRatio(prev, cur, y) >= 0.94)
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
                _stickyTop = Math.Min(maxTop, top + 2);
            }
            else
            {
                _stickyTop = 0;
            }

            // Detect bottom sticky footer rows (must contain real UI structure or distinct bar background, not blank padding).
            int bot = 0;
            for (int y = h - 1; y >= h - maxBot; y--)
            {
                if (ComputeRowStaticRatio(prev, cur, y) >= 0.94)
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
                _stickyBottom = Math.Min(maxBot, bot + 2);
            }
            else
            {
                _stickyBottom = 0;
            }

            // Detect static vertical columns (right scrollbar / uncropped fixed sidebar).
            _activeCols = new bool[sw];
            int bandTop = _stickyTop;
            int bandBot = Math.Max(bandTop + 10, h - _stickyBottom);
            int activeCount = 0;
            int leftStaticRun = 0;
            bool leftCounting = true;

            for (int x = 0; x < sw; x++)
            {
                double colDiff = 0;
                int rows = 0;
                for (int y = bandTop; y < bandBot; y += 2)
                {
                    colDiff += Math.Abs(prev.Luma[y * sw + x] - cur.Luma[y * sw + x]);
                    rows++;
                }
                double mean = rows > 0 ? colDiff / rows : 0;
                // Exclude rightmost ~24px scrollbar strip and static sidebar columns.
                bool inScrollbarZone = (sw - 1 - x) * prev.StepX <= 26;
                bool active = mean >= 2.0 && !inScrollbarZone;
                _activeCols[x] = active;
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

            _hasStaticSidebar = leftStaticRun >= (int)(sw * 0.14);

            // If almost all columns looked low-diff (e.g. very sparse white page), fall back to all non-scrollbar cols.
            if (activeCount < sw / 5)
            {
                for (int x = 0; x < sw; x++)
                {
                    _activeCols[x] = (sw - 1 - x) * prev.StepX > 24;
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

        private static double ComputeBandMad(FrameLuma a, FrameLuma b, int yStart, int yEnd, bool[] activeCols)
        {
            int sw = a.SubWidth;
            long sum = 0;
            long count = 0;
            for (int y = yStart; y < yEnd; y += 2)
            {
                int off = y * sw;
                for (int x = 0; x < sw; x++)
                {
                    if (activeCols != null && !activeCols[x]) continue;
                    sum += Math.Abs(a.Luma[off + x] - b.Luma[off + x]);
                    count++;
                }
            }
            return count > 0 ? (double)sum / count : 0;
        }

        private static bool EstimateVerticalShift(
            FrameLuma prev,
            FrameLuma cur,
            int activeTop,
            int activeBottom,
            bool[] activeCols,
            out int bestDy,
            out double bestNcc)
        {
            bestDy = 0;
            bestNcc = -1.0;

            int activeH = activeBottom - activeTop;
            if (activeH < 64) return false;

            int stripH = HelperUtils.Clamp(activeH / 4, 32, 72);

            // Choose a high-texture template strip as close to the bottom of prev's active band as possible
            // so large scroll steps (up to ~78% of activeH) still keep the template inside cur's viewport.
            int searchBottom = activeBottom - stripH - 4;
            int searchTop = Math.Max(activeTop + 4, activeBottom - stripH - Math.Max(40, activeH / 5));

            int templateY = Math.Max(activeTop + 4, searchBottom);
            if (searchBottom >= searchTop)
            {
                int sampleCount = (searchBottom - searchTop) / 8 + 1;
                double[] energies = new double[sampleCount];
                double maxEnergy = 0.0;
                for (int idx = 0, y = searchBottom; idx < sampleCount; idx++, y -= 8)
                {
                    double v = ComputeStripTextureEnergy(prev, y, stripH, activeCols);
                    energies[idx] = v;
                    if (v > maxEnergy) maxEnergy = v;
                }
                // Prefer the lowest (largest y) strip with substantial texture (>= 40% of peak) to maximize maxDy range.
                double minAcceptEnergy = maxEnergy * 0.40;
                for (int idx = 0, y = searchBottom; idx < sampleCount; idx++, y -= 8)
                {
                    if (energies[idx] >= minAcceptEnergy && energies[idx] > 0)
                    {
                        templateY = y;
                        break;
                    }
                }
            }

            // Stage 1: Coarse 1D row-signature scan for candidate dy values.
            int minDy = 8;
            int maxDy = templateY - activeTop;
            if (maxDy < minDy) return false;

            const int TopK = 6;
            int[] candDy = new int[TopK];
            double[] candErr = new double[TopK];
            for (int i = 0; i < TopK; i++)
            {
                candDy[i] = -1;
                candErr[i] = double.MaxValue;
            }

            for (int dy = minDy; dy <= maxDy; dy += 2)
            {
                int curY = templateY - dy;
                double err = 0;
                for (int r = 0; r < stripH; r += 2)
                {
                    err += Math.Abs(prev.RowMean[templateY + r] - cur.RowMean[curY + r]);
                    err += Math.Abs(prev.RowGrad[templateY + r] - cur.RowGrad[curY + r]) * 1.4;
                }
                // Insert into Top-K maintaining >= 6px spacing between coarse peaks.
                bool merged = false;
                for (int k = 0; k < TopK; k++)
                {
                    if (candDy[k] >= 0 && Math.Abs(candDy[k] - dy) < 6)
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

            // Stage 2: Fine 2D NCC + MAD verification around each coarse peak (+/- 2px).
            double bestScore = -1.0;
            double bestMad = 255.0;
            double secondPeakScore = -1.0;
            int bestCandidate = -1;

            for (int k = 0; k < TopK; k++)
            {
                if (candDy[k] < minDy) continue;
                int localBestDy = candDy[k];
                double localBestNcc = -1.0;
                double localBestMad = 255.0;

                for (int d = Math.Max(minDy, candDy[k] - 2); d <= Math.Min(maxDy, candDy[k] + 2); d++)
                {
                    double mad;
                    double ncc = ComputeStripNccAndMad(prev, cur, templateY, templateY - d, stripH, activeCols, out mad);
                    if (ncc > localBestNcc || (Math.Abs(ncc - localBestNcc) < 0.002 && mad < localBestMad))
                    {
                        localBestNcc = ncc;
                        localBestMad = mad;
                        localBestDy = d;
                    }
                }

                if (localBestNcc > bestScore)
                {
                    if (bestCandidate >= 0 && Math.Abs(bestCandidate - localBestDy) >= 12)
                    {
                        secondPeakScore = Math.Max(secondPeakScore, bestScore);
                    }
                    bestScore = localBestNcc;
                    bestMad = localBestMad;
                    bestCandidate = localBestDy;
                }
                else if (bestCandidate >= 0 && Math.Abs(bestCandidate - localBestDy) >= 12)
                {
                    secondPeakScore = Math.Max(secondPeakScore, localBestNcc);
                }
            }

            if (bestCandidate < minDy) return false;
            bool uniqueEnough = (bestScore >= 0.985) || (secondPeakScore < 0) || ((bestScore - secondPeakScore) >= 0.03);
            if (bestScore >= 0.90 && bestMad <= 14.0 && uniqueEnough)
            {
                bestDy = bestCandidate;
                bestNcc = bestScore;
                return true;
            }
            return false;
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
            out double mad)
        {
            int sw = prev.SubWidth;
            double sumA = 0, sumB = 0;
            int n = 0;
            for (int r = 0; r < stripH; r += 2)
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
            if (n < 32)
            {
                mad = 255.0;
                return -1.0;
            }

            double meanA = sumA / n;
            double meanB = sumB / n;
            double num = 0, denA = 0, denB = 0, absSum = 0;
            for (int r = 0; r < stripH; r += 2)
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
            double denom = Math.Sqrt(denA * denB);
            if (denom < 1e-3)
            {
                // Flat uniform strips match only if their absolute luminance difference is near zero.
                return mad < 2.0 ? 0.85 : -1.0;
            }
            return num / denom;
        }

        private static FrameLuma ExtractFrameLuma(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            int stepX = Math.Max(1, w / 240);
            int sw = Math.Max(1, w / stepX);

            BitmapData bd = null;
            try
            {
                bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                int stride = Math.Abs(bd.Stride);
                byte[] raw = new byte[stride * h];
                Marshal.Copy(bd.Scan0, raw, 0, raw.Length);

                byte[] luma = new byte[sw * h];
                float[] rowMean = new float[h];
                float[] rowGrad = new float[h];

                for (int y = 0; y < h; y++)
                {
                    int rawRow = y * stride;
                    int dstRow = y * sw;
                    int sum = 0;
                    int gradSum = 0;
                    byte prevPx = 0;
                    for (int x = 0; x < sw; x++)
                    {
                        int off = rawRow + (x * stepX) * 4;
                        int b = raw[off];
                        int g = raw[off + 1];
                        int r = raw[off + 2];
                        byte lv = (byte)((r * 77 + g * 150 + b * 29) >> 8);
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

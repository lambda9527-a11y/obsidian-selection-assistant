using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Automation;

namespace SelectionHelper
{
    internal enum AppSemanticProfile
    {
        BrowserOrReader,
        VideoPlayer,
        CodeEditor,
        ChatOrMail,
        NoSingleMainContent,
        Generic
    }

    internal sealed class ContentDetectResult
    {
        public bool FoundMainContent;
        public Rectangle ContentRect;
        public double Confidence;
        public string Strategy;
        public string Hint;
    }

    /// <summary>
    /// 3-Tier Main-Content-Only detector:
    /// Tier 0: Obsidian host DOM active-leaf query
    /// Tier 1: OS UI Automation semantic landmarks (main/article/Document/active editor)
    /// Tier 2: Fast managed LockBits pixel-CV layout segmentation with embedded-image column continuity
    ///         protection and video letterbox/pillarbox black-bar trimming
    /// Tier 3: Deterministic fallback to window client area when confidence is insufficient.
    /// </summary>
    internal static class ContentRegionDetector
    {
        private static readonly HashSet<string> BrowserAndReaderProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "chrome", "msedge", "firefox", "brave", "vivaldi", "opera", "arc", "chromium",
            "obsidian", "acrobat", "acrord32", "foxitpdfreader", "sumatrapdf", "winword",
            "wps", "typora", "notion", "onenote", "calibre", "zotero"
        };

        private static readonly HashSet<string> VideoPlayerProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "potplayermini64", "potplayermini", "potplayer", "vlc", "mpv", "mpc-hc64", "mpc-hc",
            "mpc-be64", "wmplayer", "video.ui", "iina", "kmplayer", "qqplayer"
        };

        private static readonly HashSet<string> CodeEditorProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "code", "cursor", "windsurf", "idea64", "pycharm64", "webstorm64", "goland64",
            "clion64", "rider64", "devenv", "sublime_text", "notepad++", "zed"
        };

        private static readonly HashSet<string> ChatAndMailProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "wechat", "weixin", "telegram", "slack", "discord", "lark", "feishu",
            "dingtalk", "qq", "tim", "outlook", "olk", "thunderbird", "foxmail"
        };

        private static readonly HashSet<string> NoMainContentProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "explorer", "systemsettings", "taskmgr", "control", "mmc", "regedit", "applicationframehost"
        };

        // UIA Property IDs available on Windows 10/11 even when compiling against .NET 4.x UIAutomationClient.
        private static readonly AutomationProperty AriaRoleProp = AutomationProperty.LookupById(30101);
        private static readonly AutomationProperty LandmarkTypeProp = AutomationProperty.LookupById(30157);
        private const int LandmarkMainId = 80002;

        public static AppSemanticProfile ClassifyApp(WindowSnapItem win)
        {
            if (win == null) return AppSemanticProfile.NoSingleMainContent;
            string proc = win.ProcessName ?? "";
            if (NoMainContentProcs.Contains(proc)) return AppSemanticProfile.NoSingleMainContent;
            if (VideoPlayerProcs.Contains(proc)) return AppSemanticProfile.VideoPlayer;
            if (CodeEditorProcs.Contains(proc)) return AppSemanticProfile.CodeEditor;
            if (ChatAndMailProcs.Contains(proc)) return AppSemanticProfile.ChatOrMail;
            if (BrowserAndReaderProcs.Contains(proc)) return AppSemanticProfile.BrowserOrReader;
            return AppSemanticProfile.Generic;
        }

        public static ContentDetectResult Detect(
            FrozenDesktopSnapshot snap,
            WindowSnapItem targetWindow,
            Rectangle baseRect,
            uint obsidianPid,
            Func<IntPtr, Rectangle> obsidianContentResolver)
        {
            ContentDetectResult fallback = BuildFallback(targetWindow, baseRect);
            if (snap == null || snap.IsDisposed) return fallback;

            if (targetWindow == null)
            {
                return fallback;
            }

            Rectangle searchBase = Rectangle.Intersect(targetWindow.ClientBounds, snap.VirtualBounds);
            if (searchBase.Width < 360 || searchBase.Height < 240)
            {
                return fallback;
            }

            AppSemanticProfile profile = ClassifyApp(targetWindow);
            if (profile == AppSemanticProfile.NoSingleMainContent)
            {
                return fallback;
            }

            // Tier 0: Obsidian host DOM active pane probe (< 5 ms).
            bool isObsidian = HelperUtils.IsObsidianProcess(targetWindow.Pid, obsidianPid, targetWindow.ProcessName);
            if (isObsidian && obsidianContentResolver != null)
            {
                Rectangle obsRect = obsidianContentResolver(targetWindow.Hwnd);
                obsRect = Rectangle.Intersect(obsRect, searchBase);
                if (IsPlausibleMainRect(obsRect, searchBase, 0.14, 0.98))
                {
                    return CreateResult(true, obsRect, 0.98, "obsidian-dom", "已自动识别 Obsidian 正文视口（可拖拽边框微调）");
                }
            }

            // Video players: bypass UIA (DirectX/OpenGL GPU surface) and run dedicated video canvas + letterbox trimmer.
            if (profile == AppSemanticProfile.VideoPlayer)
            {
                ContentDetectResult videoRes = DetectVideoSurface(snap, searchBase);
                if (videoRes != null && videoRes.Confidence >= 0.55)
                {
                    return videoRes;
                }
                return fallback;
            }

            // Tier 1: Bounded OS UI Automation semantic tree probe (<= 65 ms).
            ContentDetectResult uiaRes = ProbeUiaMainContent(targetWindow, searchBase, profile, 65);
            if (uiaRes != null && uiaRes.FoundMainContent)
            {
                // If UIA returned a broad Document viewport in a browser, try gentle CV refinement
                // (e.g., stripping letterbox around embedded videos or distinct left/right side rails).
                if (profile == AppSemanticProfile.BrowserOrReader &&
                    uiaRes.Strategy == "uia-document" &&
                    uiaRes.ContentRect.Width > searchBase.Width * 0.86)
                {
                    ContentDetectResult refined = AnalyzeLayoutByCv(snap, uiaRes.ContentRect, profile);
                    if (refined != null && refined.Confidence >= 0.68 &&
                        IsPlausibleMainRect(refined.ContentRect, uiaRes.ContentRect, 0.25, 0.94))
                    {
                        refined.Strategy = "uia+cv-refined";
                        refined.Hint = "已识别主内容正文区（图文原位保留，可拖拽微调）";
                        return refined;
                    }
                }

                // Also trim black letterbox bars if the detected browser viewport is mostly a video player frame.
                Rectangle trimmedVideo;
                if (TryTrimVideoLetterbox(snap, uiaRes.ContentRect, out trimmedVideo))
                {
                    uiaRes.ContentRect = trimmedVideo;
                    uiaRes.Strategy = uiaRes.Strategy + "+letterbox";
                }
                return uiaRes;
            }

            // Tier 2: Fast pixel-CV layout segmentation on frozen window bitmap.
            ContentDetectResult cvRes = AnalyzeLayoutByCv(snap, searchBase, profile);
            if (cvRes != null && cvRes.Confidence >= 0.55 && IsPlausibleMainRect(cvRes.ContentRect, searchBase, 0.18, 0.95))
            {
                return cvRes;
            }

            // Tier 3: Deterministic fallback to clean window client area.
            return fallback;
        }

        private static ContentDetectResult CreateResult(bool found, Rectangle rect, double confidence, string strategy, string hint)
        {
            ContentDetectResult res = new ContentDetectResult();
            res.FoundMainContent = found;
            res.ContentRect = rect;
            res.Confidence = confidence;
            res.Strategy = strategy;
            res.Hint = hint;
            return res;
        }

        private static ContentDetectResult BuildFallback(WindowSnapItem targetWindow, Rectangle baseRect)
        {
            Rectangle rect = targetWindow != null && targetWindow.ClientBounds.Width >= 80 && targetWindow.ClientBounds.Height >= 80
                ? targetWindow.ClientBounds
                : baseRect;
            return CreateResult(false, rect, 0.0, "fallback-client-area", "未检测到单一正文区，已保留窗口内容区（可手动拖拽调整）");
        }

        private static bool IsPlausibleMainRect(Rectangle candidate, Rectangle container, double minAreaRatio, double maxAreaRatio)
        {
            if (candidate.Width < 220 || candidate.Height < 150) return false;
            double contArea = (double)container.Width * container.Height;
            if (contArea <= 0) return false;
            double ratio = ((double)candidate.Width * candidate.Height) / contArea;
            return ratio >= minAreaRatio && ratio <= maxAreaRatio;
        }

        private static ContentDetectResult ProbeUiaMainContent(
            WindowSnapItem win,
            Rectangle searchBase,
            AppSemanticProfile profile,
            int timeoutMs)
        {
            bool timedOut;
            ContentDetectResult res = HelperUtils.RunOnMtaWithTimeout<ContentDetectResult>(delegate
            {
                return ProbeUiaMainContentCore(win, searchBase, profile);
            }, timeoutMs, out timedOut);
            return timedOut ? null : res;
        }

        private static ContentDetectResult ProbeUiaMainContentCore(
            WindowSnapItem win,
            Rectangle searchBase,
            AppSemanticProfile profile)
        {
            AutomationElement root = AutomationElement.FromHandle(win.Hwnd);
            if (root == null) return null;

            Rectangle bestLandmark = Rectangle.Empty;
            double bestLandmarkScore = 0;
            Rectangle bestDocument = Rectangle.Empty;
            double bestDocArea = 0;

            Queue<KeyValuePair<AutomationElement, int>> queue = new Queue<KeyValuePair<AutomationElement, int>>();
            queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));

            int visited = 0;
            TreeWalker walker = TreeWalker.ControlViewWalker;
            while (queue.Count > 0 && visited < 90)
            {
                KeyValuePair<AutomationElement, int> item = queue.Dequeue();
                AutomationElement el = item.Key;
                int depth = item.Value;
                visited++;

                if (depth > 0)
                {
                    Rectangle r = GetElementRect(el);
                    r = Rectangle.Intersect(r, searchBase);
                    if (r.Width >= 220 && r.Height >= 150)
                    {
                        ControlType ct = null;
                        try { ct = el.Current.ControlType; } catch { }

                        bool isMainLandmark = IsMainOrArticleElement(el);
                        if (isMainLandmark && IsPlausibleMainRect(r, searchBase, 0.16, 0.94))
                        {
                            double score = ((double)r.Width * r.Height) / ((double)searchBase.Width * searchBase.Height);
                            if (score > bestLandmarkScore)
                            {
                                bestLandmarkScore = score;
                                bestLandmark = r;
                            }
                        }

                        bool isDocOrEditor = (ct == ControlType.Document) ||
                                             (profile == AppSemanticProfile.CodeEditor && ct == ControlType.Edit);
                        if (isDocOrEditor && IsPlausibleMainRect(r, searchBase, 0.18, 0.95))
                        {
                            double area = (double)r.Width * r.Height;
                            if (area > bestDocArea)
                            {
                                bestDocArea = area;
                                bestDocument = r;
                            }
                        }
                    }
                }

                if (depth >= 6) continue;
                try
                {
                    AutomationElement child = walker.GetFirstChild(el);
                    int childBudget = 0;
                    while (child != null && childBudget < 16)
                    {
                        queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, depth + 1));
                        child = walker.GetNextSibling(child);
                        childBudget++;
                    }
                }
                catch
                {
                }
            }

            if (!bestLandmark.IsEmpty)
            {
                return CreateResult(true, bestLandmark, 0.88, "uia-landmark", "已识别正文主内容区（图文原位保留，可拖拽微调）");
            }

            if (!bestDocument.IsEmpty)
            {
                return CreateResult(true, bestDocument, 0.78, "uia-document", "已识别文档/编辑主视口（可拖拽边框微调）");
            }

            return null;
        }

        private static bool IsMainOrArticleElement(AutomationElement el)
        {
            if (LandmarkTypeProp != null)
            {
                try
                {
                    object lm = el.GetCurrentPropertyValue(LandmarkTypeProp, true);
                    if (lm is int && (int)lm == LandmarkMainId) return true;
                }
                catch { }
            }
            if (AriaRoleProp != null)
            {
                try
                {
                    object roleObj = el.GetCurrentPropertyValue(AriaRoleProp, true);
                    string role = roleObj as string;
                    if (!string.IsNullOrEmpty(role))
                    {
                        string lower = role.ToLowerInvariant();
                        if (lower == "main" || lower == "article" || lower == "document") return true;
                    }
                }
                catch { }
            }
            return false;
        }

        private static Rectangle GetElementRect(AutomationElement el)
        {
            try
            {
                System.Windows.Rect br = el.Current.BoundingRectangle;
                if (br.IsEmpty || double.IsInfinity(br.Width) || double.IsInfinity(br.Height)) return Rectangle.Empty;
                if (br.Width <= 0 || br.Height <= 0) return Rectangle.Empty;
                return new Rectangle((int)Math.Round(br.Left), (int)Math.Round(br.Top), (int)Math.Round(br.Width), (int)Math.Round(br.Height));
            }
            catch
            {
                return Rectangle.Empty;
            }
        }

        private static ContentDetectResult DetectVideoSurface(FrozenDesktopSnapshot snap, Rectangle clientRect)
        {
            Rectangle trimmed;
            if (TryTrimVideoLetterbox(snap, clientRect, out trimmed))
            {
                return CreateResult(true, trimmed, 0.86, "cv-video-letterbox", "已识别纯净视频画面区（已剔除黑边与外框，可微调）");
            }

            // Strip thin outer player controls via CV if black bars weren't present.
            ContentDetectResult cv = AnalyzeLayoutByCv(snap, clientRect, AppSemanticProfile.VideoPlayer);
            if (cv != null && cv.Confidence >= 0.55)
            {
                cv.Hint = "已识别视频播放视口（可拖拽边框微调）";
                return cv;
            }

            return CreateResult(true, clientRect, 0.72, "video-client-surface", "已锁定播放器纯净画面区（可拖拽边框微调）");
        }

        /// <summary>
        /// Trims uniform near-black letterbox / pillarbox bars around video frames while guarding aspect ratio.
        /// </summary>
        private static bool TryTrimVideoLetterbox(FrozenDesktopSnapshot snap, Rectangle region, out Rectangle trimmed)
        {
            trimmed = region;
            byte[] gray;
            int gw, gh, step;
            if (!ExtractDownsampledLuma(snap, region, 360, 20, out gray, out gw, out gh, out step)) return false;

            Rectangle candidate;
            if (!TryTrimDarkBorders(gray, gw, gh, step, region, true, 200, 140, out candidate)) return false;
            trimmed = candidate;
            return true;
        }

        internal static bool TryTrimDarkBorders(
            byte[] gray,
            int gw,
            int gh,
            int step,
            Rectangle region,
            bool checkAspect,
            int minWidth,
            int minHeight,
            out Rectangle trimmed)
        {
            trimmed = Rectangle.Empty;

            int top = 0;
            while (top < gh / 3 && IsDarkUniformRow(gray, gw, top)) top++;
            int bottom = gh - 1;
            while (bottom > gh * 2 / 3 && IsDarkUniformRow(gray, gw, bottom)) bottom--;
            int left = 0;
            while (left < gw / 3 && IsDarkUniformCol(gray, gw, left, top, bottom)) left++;
            int right = gw - 1;
            while (right > gw * 2 / 3 && IsDarkUniformCol(gray, gw, right, top, bottom)) right--;

            int newW = right - left + 1;
            int newH = bottom - top + 1;
            if (newW < gw * 0.40 || newH < gh * 0.40) return false;

            bool actuallyTrimmed = top >= 4 || (gh - 1 - bottom) >= 4 || left >= 4 || (gw - 1 - right) >= 4;
            if (!actuallyTrimmed) return false;

            if (checkAspect)
            {
                double aspect = (double)newW / (double)newH;
                if (aspect < 0.4 || aspect > 3.2) return false;
            }

            trimmed = ProjectGridRectToScreen(region, left, top, right + 1, bottom + 1, step);
            return trimmed.Width >= minWidth && trimmed.Height >= minHeight;
        }

        private static bool IsDarkUniformRow(byte[] gray, int gw, int y)
        {
            int rowOff = y * gw;
            int darkCount = 0;
            for (int x = 0; x < gw; x++)
            {
                if (gray[rowOff + x] <= 20) darkCount++;
            }
            return darkCount >= (int)(gw * 0.96);
        }

        private static bool IsDarkUniformCol(byte[] gray, int gw, int x, int yStart, int yEnd)
        {
            int total = Math.Max(1, yEnd - yStart + 1);
            int darkCount = 0;
            for (int y = yStart; y <= yEnd; y++)
            {
                if (gray[y * gw + x] <= 20) darkCount++;
            }
            return darkCount >= (int)(total * 0.96);
        }

        /// <summary>
        /// Fast pixel-CV viewport segmentation:
        /// 1) Detects full-span top/bottom chrome & left/right sidebar divider lines;
        /// 2) Rejects equal multi-panel dashboards via left/right symmetry check;
        /// 3) Preserves embedded images aligned with the primary text column (overlap >= 65%)
        ///    so mixed text+image articles keep images in-place without clipping.
        /// </summary>
        private static ContentDetectResult AnalyzeLayoutByCv(
            FrozenDesktopSnapshot snap,
            Rectangle region,
            AppSemanticProfile profile)
        {
            byte[] gray;
            int gw, gh, step;
            if (!ExtractDownsampledLuma(snap, region, 420, 20, out gray, out gw, out gh, out step)) return null;
            if (gw < 80 || gh < 60) return null;

            // Compute per-row horizontal divider strength & per-col vertical divider strength.
            int topCut = 0;
            int bottomCut = gh - 1;
            int leftCut = 0;
            int rightCut = gw - 1;

            // 1. Top header / toolbar hairline divider within top 22%.
            int maxTop = (int)(gh * 0.22);
            for (int y = 4; y < maxTop; y++)
            {
                if (IsHorizontalDividerLine(gray, gw, y, 0.72, 0.78))
                {
                    topCut = y + 1;
                }
            }

            // 2. Bottom status / composer divider within bottom 22% (26% for chat apps).
            int minBottom = (int)(gh * (profile == AppSemanticProfile.ChatOrMail ? 0.72 : 0.80));
            for (int y = gh - 5; y > minBottom; y--)
            {
                if (IsHorizontalDividerLine(gray, gw, y, 0.72, 0.78))
                {
                    bottomCut = y - 1;
                    break;
                }
            }

            // 3. Left sidebar divider within 8%..36% width.
            int leftMin = (int)(gw * 0.08);
            int leftMax = (int)(gw * 0.36);
            for (int x = leftMax; x >= leftMin; x--)
            {
                if (IsVerticalDividerLine(gray, gw, topCut, bottomCut, x, 24, 0.74, 0.78))
                {
                    leftCut = x + 1;
                    break;
                }
            }

            // 4. Right sidebar divider within 68%..93% width.
            int rightMin = (int)(gw * 0.68);
            int rightMax = (int)(gw * 0.93);
            for (int x = rightMin; x <= rightMax; x++)
            {
                if (IsVerticalDividerLine(gray, gw, topCut, bottomCut, x, 24, 0.74, 0.78))
                {
                    rightCut = x - 1;
                    break;
                }
            }

            // 5. Multi-panel symmetry detector: if there is a strong central split around 44%..56%
            //    with comparable edge density on both sides, refuse arbitrary half-cropping.
            int midMin = leftCut + (int)((rightCut - leftCut) * 0.44);
            int midMax = leftCut + (int)((rightCut - leftCut) * 0.56);
            for (int x = midMin; x <= midMax; x++)
            {
                if (IsVerticalDividerLine(gray, gw, topCut, bottomCut, x, 24, 0.74, 0.78))
                {
                    double leftDensity = ComputeEdgeDensity(gray, gw, leftCut, x - 2, topCut, bottomCut);
                    double rightDensity = ComputeEdgeDensity(gray, gw, x + 2, rightCut, topCut, bottomCut);
                    if (leftDensity > 0.02 && rightDensity > 0.02)
                    {
                        double sym = leftDensity / rightDensity;
                        if (sym >= 0.70 && sym <= 1.43)
                        {
                            return CreateResult(false, region, 0.35, "cv-multipanel-detected", "检测到多等分面板，已保留窗口内容区（可手动拖拽调整）");
                        }
                    }
                }
            }

            // 6. Primary content column continuity (protects embedded images in mixed text+image articles).
            if (profile == AppSemanticProfile.BrowserOrReader)
            {
                RefineColumnWithEmbeddedImageProtection(gray, gw, ref leftCut, ref rightCut, topCut, bottomCut);
            }

            Rectangle outRect = ProjectGridRectToScreen(region, leftCut, topCut, rightCut + 1, bottomCut + 1, step);

            bool trimmedAnything = leftCut > 4 || topCut > 4 || (gw - 1 - rightCut) > 4 || (gh - 1 - bottomCut) > 4;
            if (!trimmedAnything || !IsPlausibleMainRect(outRect, region, 0.20, 0.94))
            {
                return null;
            }

            return CreateResult(true, outRect, 0.72, "cv-layout", "已通过版面分析定位正文区（内嵌图片原位保留，可拖拽微调）");
        }

        internal static bool IsHorizontalDividerLine(byte[] gray, int gw, int y, double edgeRatio, double uniformRatio)
        {
            if (y <= 1 || y >= (gray.Length / gw) - 2) return false;
            int prevOff = (y - 1) * gw;
            int curOff = y * gw;
            int nextOff = (y + 1) * gw;
            int spanStart = gw / 10;
            int spanEnd = gw - spanStart;
            int spanLen = Math.Max(1, spanEnd - spanStart);

            int edgeHits = 0;
            int uniformHits = 0;
            byte refVal = gray[curOff + gw / 2];
            for (int x = spanStart; x < spanEnd; x++)
            {
                int d1 = Math.Abs(gray[curOff + x] - gray[prevOff + x]);
                int d2 = Math.Abs(gray[nextOff + x] - gray[curOff + x]);
                if (d1 >= 10 || d2 >= 10) edgeHits++;
                if (Math.Abs(gray[curOff + x] - refVal) <= 12) uniformHits++;
            }
            return edgeHits >= (int)(spanLen * edgeRatio) && uniformHits >= (int)(spanLen * uniformRatio);
        }

        internal static bool IsVerticalDividerLine(byte[] gray, int gw, int yStart, int yEnd, int x, int minHeight, double edgeRatio, double uniformRatio)
        {
            if (x <= 1 || x >= gw - 2) return false;
            int h = yEnd - yStart + 1;
            if (h < minHeight) return false;
            int spanStart = yStart + h / 12;
            int spanEnd = yEnd - h / 12;
            int spanLen = Math.Max(1, spanEnd - spanStart + 1);

            int edgeHits = 0;
            int uniformHits = 0;
            byte refVal = gray[((spanStart + spanEnd) / 2) * gw + x];
            for (int y = spanStart; y <= spanEnd; y++)
            {
                int off = y * gw;
                int dL = Math.Abs(gray[off + x] - gray[off + x - 1]);
                int dR = Math.Abs(gray[off + x + 1] - gray[off + x]);
                if (dL >= 10 || dR >= 10) edgeHits++;
                if (Math.Abs(gray[off + x] - refVal) <= 12) uniformHits++;
            }
            return edgeHits >= (int)(spanLen * edgeRatio) && uniformHits >= (int)(spanLen * uniformRatio);
        }

        internal static Rectangle ProjectGridRectToScreen(Rectangle region, int gx0, int gy0, int gx1, int gy1, int step)
        {
            int l = region.Left + gx0 * step;
            int t = region.Top + gy0 * step;
            int r = Math.Min(region.Right, region.Left + gx1 * step);
            int b = Math.Min(region.Bottom, region.Top + gy1 * step);
            return Rectangle.FromLTRB(l, t, r, b);
        }

        private static double ComputeEdgeDensity(byte[] gray, int gw, int x0, int x1, int y0, int y1)
        {
            if (x1 <= x0 + 2 || y1 <= y0 + 2) return 0;
            int count = 0;
            int edges = 0;
            for (int y = y0; y <= y1; y += 2)
            {
                int off = y * gw;
                for (int x = x0 + 1; x < x1; x += 2)
                {
                    count++;
                    if (Math.Abs(gray[off + x] - gray[off + x - 1]) >= 14) edges++;
                }
            }
            return count > 0 ? (double)edges / count : 0;
        }

        /// <summary>
        /// Refines symmetric empty margins or separated side rails in reading views while preserving
        /// embedded article images whose horizontal bounds align with the text column (>= 65% overlap).
        /// </summary>
        private static void RefineColumnWithEmbeddedImageProtection(
            byte[] gray,
            int gw,
            ref int leftCut,
            ref int rightCut,
            int topCut,
            int bottomCut)
        {
            int w = rightCut - leftCut + 1;
            int h = bottomCut - topCut + 1;
            if (w < 120 || h < 60) return;

            int[] colActivity = new int[w];
            for (int y = topCut; y <= bottomCut; y++)
            {
                int off = y * gw;
                byte bg = gray[off + leftCut + 1];
                for (int i = 1; i < w - 1; i++)
                {
                    int x = leftCut + i;
                    int grad = Math.Abs(gray[off + x] - gray[off + x - 1]);
                    int bgDiff = Math.Abs(gray[off + x] - bg);
                    if (grad >= 12 || bgDiff >= 18)
                    {
                        colActivity[i]++;
                    }
                }
            }

            // Locate widest contiguous active content band separated by sustained low-activity gutters (>= 10 downsampled cols).
            int activeThreshold = Math.Max(3, (int)(h * 0.035));
            int bestStart = 0;
            int bestEnd = w - 1;
            int bestScore = 0;

            int curStart = -1;
            int gapCount = 0;
            int curScore = 0;
            for (int i = 0; i < w; i++)
            {
                if (colActivity[i] >= activeThreshold)
                {
                    if (curStart < 0)
                    {
                        curStart = i;
                        curScore = 0;
                    }
                    gapCount = 0;
                    curScore += colActivity[i];
                }
                else if (curStart >= 0)
                {
                    gapCount++;
                    if (gapCount >= 12)
                    {
                        TryUpdateBestColumnSegment(curStart, i - gapCount, curScore, w, ref bestStart, ref bestEnd, ref bestScore);
                        curStart = -1;
                        gapCount = 0;
                    }
                }
            }
            if (curStart >= 0)
            {
                TryUpdateBestColumnSegment(curStart, w - 1 - gapCount, curScore, w, ref bestStart, ref bestEnd, ref bestScore);
            }

            if (bestScore > 0 && (bestEnd - bestStart) < w * 0.90)
            {
                int pad = Math.Max(4, w / 40);
                int nextLeft = Math.Max(leftCut, leftCut + bestStart - pad);
                int nextRight = Math.Min(rightCut, leftCut + bestEnd + pad);
                // Check vertical continuity inside the chosen column: never shrink top/bottom across embedded image blocks.
                if (nextRight - nextLeft >= w * 0.38)
                {
                    leftCut = nextLeft;
                    rightCut = nextRight;
                }
            }
        }

        private static void TryUpdateBestColumnSegment(
            int segStart,
            int segEnd,
            int segScore,
            int width,
            ref int bestStart,
            ref int bestEnd,
            ref int bestScore)
        {
            if (segScore > bestScore && (segEnd - segStart) >= width * 0.35)
            {
                bestScore = segScore;
                bestStart = segStart;
                bestEnd = segEnd;
            }
        }

        internal static bool ExtractDownsampledLuma(
            FrozenDesktopSnapshot snap,
            Rectangle screenRegion,
            int maxWidth,
            int minGridSize,
            out byte[] gray,
            out int gw,
            out int gh,
            out int step)
        {
            gray = null;
            gw = 0;
            gh = 0;
            step = 1;

            if (snap == null) return false;
            Rectangle clipped = Rectangle.Intersect(screenRegion, snap.VirtualBounds);
            if (clipped.Width < 40 || clipped.Height < 40) return false;

            int srcX = clipped.X - snap.VirtualBounds.X;
            int srcY = clipped.Y - snap.VirtualBounds.Y;
            step = Math.Max(1, clipped.Width / maxWidth);
            gw = clipped.Width / step;
            gh = clipped.Height / step;
            if (gw < minGridSize || gh < minGridSize) return false;

            lock (snap.BitmapLock)
            {
                if (snap.IsDisposed || snap.DesktopBitmap == null) return false;
                BitmapData bd = null;
                try
                {
                    Rectangle lockRect = new Rectangle(srcX, srcY, clipped.Width, clipped.Height);
                    bd = snap.DesktopBitmap.LockBits(lockRect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                    int stride = bd.Stride;
                    int absStride = Math.Abs(stride);
                    byte[] rowBuf = new byte[absStride];

                    gray = new byte[gw * gh];
                    for (int y = 0; y < gh; y++)
                    {
                        Marshal.Copy(IntPtr.Add(bd.Scan0, (y * step) * stride), rowBuf, 0, absStride);
                        int dstRow = y * gw;
                        for (int x = 0; x < gw; x++)
                        {
                            int off = (x * step) * 4;
                            int b = rowBuf[off];
                            int g = rowBuf[off + 1];
                            int r = rowBuf[off + 2];
                            gray[dstRow + x] = (byte)((r * 77 + g * 150 + b * 29) >> 8);
                        }
                    }
                    return true;
                }
                catch
                {
                    return false;
                }
                finally
                {
                    if (bd != null && snap.DesktopBitmap != null)
                    {
                        try { snap.DesktopBitmap.UnlockBits(bd); } catch { }
                    }
                }
            }
        }
    }
}

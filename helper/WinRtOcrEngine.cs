using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace SelectionHelper
{
    internal sealed class WinRtOcrResult
    {
        public bool Ok;
        public string Text;
        public string LanguageTag;
        public string Error;
        public bool Unavailable;
    }

    /// <summary>
    /// Safe JIT-isolated entry point for Windows 10/11 WinRT OCR (Windows.Media.Ocr).
    /// All Windows.* metadata references live strictly inside WinRtOcrImpl with NoInlining
    /// so environments lacking WinRT projections fail gracefully without crashing startup.
    /// </summary>
    internal static class WinRtOcrBridge
    {
        public static List<string> GetAvailableLanguagesSafe()
        {
            try
            {
                return WinRtOcrImpl.GetAvailableLanguages();
            }
            catch (TypeLoadException)
            {
                return new List<string>();
            }
            catch (FileNotFoundException)
            {
                return new List<string>();
            }
            catch (COMException)
            {
                return new List<string>();
            }
            catch (Exception)
            {
                return new List<string>();
            }
        }

        public static WinRtOcrResult RecognizeBitmapSafe(
            Bitmap sourceBmp,
            string preferredLang,
            string primaryLang,
            string secondaryLang)
        {
            if (sourceBmp == null || sourceBmp.Width <= 0 || sourceBmp.Height <= 0)
            {
                WinRtOcrResult empty = new WinRtOcrResult();
                empty.Ok = false;
                empty.Error = "截图图像为空，无法识别。";
                return empty;
            }

            try
            {
                return WinRtOcrImpl.RecognizeBitmap(sourceBmp, preferredLang, primaryLang, secondaryLang);
            }
            catch (TypeLoadException)
            {
                WinRtOcrResult res = new WinRtOcrResult();
                res.Ok = false;
                res.Unavailable = true;
                res.Error = "当前系统不支持 Windows 本地 OCR 组件。";
                return res;
            }
            catch (FileNotFoundException)
            {
                WinRtOcrResult res = new WinRtOcrResult();
                res.Ok = false;
                res.Unavailable = true;
                res.Error = "缺少 Windows 本地 OCR 运行时组件。";
                return res;
            }
            catch (COMException ex)
            {
                WinRtOcrResult res = new WinRtOcrResult();
                res.Ok = false;
                res.Error = "Windows 本地 OCR 调用失败 (" + ex.HResult.ToString("X8") + ")。";
                return res;
            }
            catch (TimeoutException)
            {
                WinRtOcrResult res = new WinRtOcrResult();
                res.Ok = false;
                res.Error = "Windows 本地 OCR 识别超时。";
                return res;
            }
            catch (Exception ex)
            {
                WinRtOcrResult res = new WinRtOcrResult();
                res.Ok = false;
                res.Error = "Windows 本地 OCR 识别失败：" + ex.Message;
                return res;
            }
        }

        private sealed class LineMetric
        {
            public string Text;
            public double Left;
            public double Top;
            public double Right;
            public double Bottom;
            public bool HasRect;
            public double Width { get { return Math.Max(1.0, Right - Left); } }
            public double Height { get { return Math.Max(1.0, Bottom - Top); } }
            public double CenterY { get { return (Top + Bottom) * 0.5; } }
        }

        private sealed class WordBox
        {
            public string Text;
            public double Left;
            public double Top;
            public double Right;
            public double Bottom;
            public double Width { get { return Math.Max(1.0, Right - Left); } }
            public double Height { get { return Math.Max(1.0, Bottom - Top); } }
        }

        private sealed class VisualRow
        {
            public readonly List<LineMetric> Items = new List<LineMetric>();
            public double SumTop;
            public double SumBottom;
            public double MinLeft = double.MaxValue;
            public double MaxRight = double.MinValue;
            public double AvgTop { get { return Items.Count > 0 ? SumTop / Items.Count : 0.0; } }
            public double AvgBottom { get { return Items.Count > 0 ? SumBottom / Items.Count : 0.0; } }
            public double AvgHeight { get { return Math.Max(1.0, AvgBottom - AvgTop); } }
            public double CenterY { get { return (AvgTop + AvgBottom) * 0.5; } }

            public void Add(LineMetric lm)
            {
                Items.Add(lm);
                SumTop += lm.Top;
                SumBottom += lm.Bottom;
                if (lm.Left < MinLeft) MinLeft = lm.Left;
                if (lm.Right > MaxRight) MaxRight = lm.Right;
            }
        }

        private struct TextQualityStats
        {
            public int CjkChars;
            public int LatinLetters;
            public int Digits;
            public int ValidChars;
            public int NonWhitespaceChars;
            public int SymbolNoiseChars;
            public int ShortLatinFragments;
        }

        private static class WinRtOcrImpl
        {
            [MethodImpl(MethodImplOptions.NoInlining)]
            public static List<string> GetAvailableLanguages()
            {
                List<string> tags = new List<string>();
                IReadOnlyList<Language> langs = OcrEngine.AvailableRecognizerLanguages;
                if (langs == null) return tags;
                for (int i = 0; i < langs.Count; i++)
                {
                    Language lang = langs[i];
                    if (lang != null && !string.IsNullOrWhiteSpace(lang.LanguageTag))
                    {
                        tags.Add(lang.LanguageTag);
                    }
                }
                return tags;
            }

            [MethodImpl(MethodImplOptions.NoInlining)]
            public static WinRtOcrResult RecognizeBitmap(
                Bitmap sourceBmp,
                string preferredLang,
                string primaryLang,
                string secondaryLang)
            {
                WinRtOcrResult result = new WinRtOcrResult();
                IReadOnlyList<Language> available = OcrEngine.AvailableRecognizerLanguages;
                if (available == null || available.Count == 0)
                {
                    result.Ok = false;
                    result.Unavailable = true;
                    result.Error = "未安装匹配的 Windows OCR 语言包";
                    return result;
                }

                bool explicitPreferred = !string.IsNullOrWhiteSpace(preferredLang) &&
                                         !string.Equals(preferredLang.Trim(), "auto", StringComparison.OrdinalIgnoreCase);

                List<Language> candidates = new List<Language>();
                if (explicitPreferred)
                {
                    Language matched = MatchInstalledLanguage(available, preferredLang.Trim());
                    if (matched == null)
                    {
                        result.Ok = false;
                        result.Error = "未安装匹配的 Windows OCR 语言包 (" + preferredLang.Trim() + ")";
                        return result;
                    }
                    candidates.Add(matched);
                }
                else
                {
                    AddCandidateIfMatched(candidates, available, string.IsNullOrWhiteSpace(primaryLang) ? "zh-Hans" : primaryLang.Trim());
                    AddCandidateIfMatched(candidates, available, string.IsNullOrWhiteSpace(secondaryLang) ? "en" : secondaryLang.Trim());
                    AddCandidateIfMatched(candidates, available, "en-US");
                    AddCandidateIfMatched(candidates, available, "zh-Hans-CN");
                    AddCandidateIfMatched(candidates, available, "zh-CN");
                    for (int i = 0; i < available.Count && candidates.Count < 2; i++)
                    {
                        AddUniqueLanguage(candidates, available[i]);
                    }
                    if (candidates.Count > 2)
                    {
                        candidates.RemoveRange(2, candidates.Count - 2);
                    }
                }

                if (candidates.Count == 0)
                {
                    result.Ok = false;
                    result.Error = "未安装匹配的 Windows OCR 语言包";
                    return result;
                }

                int maxDim = 4096;
                try
                {
                    uint rawMax = OcrEngine.MaxImageDimension;
                    if (rawMax >= 256u)
                    {
                        maxDim = (int)Math.Min(rawMax, (uint)int.MaxValue);
                    }
                }
                catch
                {
                }

                byte[] pngBytes = EncodePreprocessedPng(sourceBmp, maxDim);
                using (InMemoryRandomAccessStream ras = new InMemoryRandomAccessStream())
                {
                    using (DataWriter writer = new DataWriter(ras))
                    {
                        writer.WriteBytes(pngBytes);
                        WaitAsyncOp<uint>(writer.StoreAsync(), 5000);
                        writer.DetachStream();
                    }
                    ras.Seek(0);

                    BitmapDecoder decoder = WaitAsyncOp<BitmapDecoder>(BitmapDecoder.CreateAsync(ras), 8000);
                    using (SoftwareBitmap sbmp = WaitAsyncOp<SoftwareBitmap>(
                        decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied),
                        8000))
                    {
                        Language bestLang = candidates[0];
                        OcrResult bestOcr = RunSingleLanguageRawOcr(sbmp, bestLang);
                        string bestText = CleanOcrResult(bestOcr, null);
                        TextQualityStats bestStats = AnalyzeTextQuality(bestText);
                        OcrResult enRefOcr = IsEnglishLanguageTag(bestLang.LanguageTag) ? bestOcr : null;

                        if (!explicitPreferred && candidates.Count >= 2 && ShouldTrySecondCandidate(bestStats, bestLang.LanguageTag))
                        {
                            Language altLang = candidates[1];
                            OcrResult altOcr = RunSingleLanguageRawOcr(sbmp, altLang);
                            if (IsEnglishLanguageTag(altLang.LanguageTag)) enRefOcr = altOcr;
                            string altText = CleanOcrResult(altOcr, null);
                            TextQualityStats altStats = AnalyzeTextQuality(altText);

                            if (ScoreCandidate(altStats, altLang.LanguageTag) > ScoreCandidate(bestStats, bestLang.LanguageTag))
                            {
                                bestLang = altLang;
                                bestOcr = altOcr;
                                bestText = altText;
                                bestStats = altStats;
                            }
                        }

                        // Mixed CJK + Latin UI refinement: when CJK recognizer wins on an image containing
                        // substantial Latin text, cross-check pure-Latin lines and mid-word 'I'/'l' confusions
                        // against an installed English recognizer (reusing already-decoded SoftwareBitmap).
                        if (!explicitPreferred &&
                            IsCjkLanguageTag(bestLang.LanguageTag) &&
                            bestStats.CjkChars >= 2 &&
                            bestStats.LatinLetters >= 12)
                        {
                            if (enRefOcr == null)
                            {
                                Language enLang = MatchInstalledLanguage(available, "en-US") ?? MatchInstalledLanguage(available, "en");
                                if (enLang != null)
                                {
                                    enRefOcr = RunSingleLanguageRawOcr(sbmp, enLang);
                                }
                            }
                            if (enRefOcr != null)
                            {
                                string refined = CleanOcrResult(bestOcr, enRefOcr);
                                if (!string.IsNullOrWhiteSpace(refined))
                                {
                                    bestText = refined;
                                }
                            }
                        }

                        if (string.IsNullOrWhiteSpace(bestText))
                        {
                            result.Ok = false;
                            result.LanguageTag = bestLang.LanguageTag;
                            result.Error = "图片中未识别到清晰文字";
                            return result;
                        }

                        result.Ok = true;
                        result.Text = bestText;
                        result.LanguageTag = bestLang.LanguageTag;
                        return result;
                    }
                }
            }

            private static OcrResult RunSingleLanguageRawOcr(SoftwareBitmap sbmp, Language lang)
            {
                if (sbmp == null || lang == null) return null;
                OcrEngine engine = OcrEngine.TryCreateFromLanguage(lang);
                if (engine == null) return null;
                return WaitAsyncOp<OcrResult>(engine.RecognizeAsync(sbmp), 12000);
            }

            private static bool IsEnglishLanguageTag(string tag)
            {
                if (string.IsNullOrWhiteSpace(tag)) return false;
                string lower = tag.Trim().ToLowerInvariant();
                return lower == "en" || lower.StartsWith("en-", StringComparison.Ordinal);
            }

            private static byte[] EncodePreprocessedPng(Bitmap sourceBmp, int maxDim)
            {
                int srcW = sourceBmp.Width;
                int srcH = sourceBmp.Height;
                int dstW = srcW;
                int dstH = srcH;

                if (srcW > maxDim || srcH > maxDim)
                {
                    double scale = Math.Min((double)maxDim / srcW, (double)maxDim / srcH);
                    dstW = Math.Max(1, (int)Math.Floor(srcW * scale));
                    dstH = Math.Max(1, (int)Math.Floor(srcH * scale));
                }
                else
                {
                    // Upscale small & medium UI screenshots (e.g. 14-16px desktop fonts) and thin wide banners by up to 2x
                    // so WinRT OCR preserves thin Latin/CJK strokes accurately.
                    int maxSide = Math.Max(srcW, srcH);
                    int minSide = Math.Min(srcW, srcH);
                    int upscaleCap = Math.Min(maxDim, 2600);
                    if ((maxSide < 1600 || minSide < 120) && upscaleCap > maxSide)
                    {
                        double scale = Math.Min(2.0, (double)upscaleCap / maxSide);
                        if (scale >= 1.25)
                        {
                            int candW = Math.Max(1, (int)Math.Round(srcW * scale));
                            int candH = Math.Max(1, (int)Math.Round(srcH * scale));
                            if ((long)candW * (long)candH <= 8000000L)
                            {
                                dstW = candW;
                                dstH = candH;
                            }
                        }
                    }
                }

                Bitmap scaled = null;
                try
                {
                    Bitmap target = sourceBmp;
                    if (dstW != srcW || dstH != srcH)
                    {
                        scaled = ScaleBitmapHighQuality(sourceBmp, dstW, dstH);
                        target = scaled;
                    }
                    using (MemoryStream ms = new MemoryStream())
                    {
                        target.Save(ms, ImageFormat.Png);
                        return ms.ToArray();
                    }
                }
                finally
                {
                    HelperUtils.SafeDispose(ref scaled);
                }
            }

            private static Bitmap ScaleBitmapHighQuality(Bitmap src, int dstW, int dstH)
            {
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

            private static T WaitAsyncOp<T>(IAsyncOperation<T> op, int timeoutMs)
            {
                if (op == null) throw new InvalidOperationException("WinRT async operation was null.");
                try
                {
                    AsyncStatus initial = op.Status;
                    if (initial == AsyncStatus.Completed)
                    {
                        return op.GetResults();
                    }
                    if (initial == AsyncStatus.Error)
                    {
                        Exception err = op.ErrorCode;
                        throw err ?? new InvalidOperationException("WinRT async operation failed.");
                    }
                    if (initial == AsyncStatus.Canceled)
                    {
                        throw new OperationCanceledException("WinRT async operation was canceled.");
                    }

                    ManualResetEventSlim done = new ManualResetEventSlim(false);
                    int refCount = 0;
                    op.Completed = delegate(IAsyncOperation<T> info, AsyncStatus status)
                    {
                        try { done.Set(); } catch { }
                        if (Interlocked.Increment(ref refCount) == 2)
                        {
                            HelperUtils.SafeDispose(done);
                        }
                    };

                    bool signaled = done.Wait(timeoutMs);
                    if (!signaled)
                    {
                        try { op.Cancel(); } catch { }
                        if (Interlocked.Increment(ref refCount) == 2)
                        {
                            HelperUtils.SafeDispose(done);
                        }
                        throw new TimeoutException("WinRT async operation timed out.");
                    }

                    if (Interlocked.Increment(ref refCount) == 2)
                    {
                        HelperUtils.SafeDispose(done);
                    }

                    AsyncStatus finalStatus = op.Status;
                    if (finalStatus == AsyncStatus.Error)
                    {
                        Exception err = op.ErrorCode;
                        throw err ?? new InvalidOperationException("WinRT async operation failed.");
                    }
                    if (finalStatus == AsyncStatus.Canceled)
                    {
                        throw new OperationCanceledException("WinRT async operation was canceled.");
                    }
                    return op.GetResults();
                }
                finally
                {
                    try
                    {
                        if (op.Status != AsyncStatus.Started)
                        {
                            op.Close();
                        }
                    }
                    catch
                    {
                    }
                }
            }

            private static void AddCandidateIfMatched(List<Language> target, IReadOnlyList<Language> available, string desired)
            {
                if (target.Count >= 2 || string.IsNullOrWhiteSpace(desired)) return;
                Language matched = MatchInstalledLanguage(available, desired);
                if (matched != null)
                {
                    AddUniqueLanguage(target, matched);
                }
            }

            private static void AddUniqueLanguage(List<Language> target, Language candidate)
            {
                if (candidate == null || string.IsNullOrWhiteSpace(candidate.LanguageTag)) return;
                for (int i = 0; i < target.Count; i++)
                {
                    if (string.Equals(target[i].LanguageTag, candidate.LanguageTag, StringComparison.OrdinalIgnoreCase))
                    {
                        return;
                    }
                }
                target.Add(candidate);
            }

            private static Language MatchInstalledLanguage(IReadOnlyList<Language> available, string desiredRaw)
            {
                if (available == null || available.Count == 0 || string.IsNullOrWhiteSpace(desiredRaw)) return null;
                string desired = desiredRaw.Trim().ToLowerInvariant();

                // 1. Exact tag match
                for (int i = 0; i < available.Count; i++)
                {
                    Language lang = available[i];
                    if (lang != null && string.Equals(lang.LanguageTag, desired, StringComparison.OrdinalIgnoreCase))
                    {
                        return lang;
                    }
                }

                // 2. Chinese Simplified / Traditional canonical mapping
                if (desired == "zh-hans" || desired == "zh-cn" || desired == "zh-sg")
                {
                    Language zhHans = FindByPrefix(available, "zh-hans");
                    if (zhHans != null) return zhHans;
                    Language zhCn = FindByPrefix(available, "zh-cn");
                    if (zhCn != null) return zhCn;
                    Language zhSg = FindByPrefix(available, "zh-sg");
                    if (zhSg != null) return zhSg;
                    return null;
                }
                if (desired == "zh-hant" || desired == "zh-tw" || desired == "zh-hk" || desired == "zh-mo")
                {
                    Language zhHant = FindByPrefix(available, "zh-hant");
                    if (zhHant != null) return zhHant;
                    Language zhTw = FindByPrefix(available, "zh-tw");
                    if (zhTw != null) return zhTw;
                    Language zhHk = FindByPrefix(available, "zh-hk");
                    if (zhHk != null) return zhHk;
                    return null;
                }

                // 3. Prefix match (e.g. "en" -> "en-US", "ja" -> "ja-JP")
                if (desired == "en")
                {
                    Language enUs = FindExact(available, "en-us");
                    if (enUs != null) return enUs;
                }
                Language prefixed = FindByPrefix(available, desired);
                if (prefixed != null) return prefixed;

                // 4. Base subtag fallback (e.g. "en-gb" -> "en-us")
                int dash = desired.IndexOf('-');
                if (dash > 0)
                {
                    string baseTag = desired.Substring(0, dash);
                    if (baseTag != "zh")
                    {
                        return FindByPrefix(available, baseTag);
                    }
                }

                return null;
            }

            private static Language FindExact(IReadOnlyList<Language> available, string tagLower)
            {
                for (int i = 0; i < available.Count; i++)
                {
                    Language lang = available[i];
                    if (lang != null && string.Equals(lang.LanguageTag, tagLower, StringComparison.OrdinalIgnoreCase))
                    {
                        return lang;
                    }
                }
                return null;
            }

            private static Language FindByPrefix(IReadOnlyList<Language> available, string prefixLower)
            {
                for (int i = 0; i < available.Count; i++)
                {
                    Language lang = available[i];
                    if (lang == null || string.IsNullOrWhiteSpace(lang.LanguageTag)) continue;
                    string tag = lang.LanguageTag.ToLowerInvariant();
                    if (tag == prefixLower || tag.StartsWith(prefixLower + "-", StringComparison.Ordinal))
                    {
                        return lang;
                    }
                }
                return null;
            }

            private static bool IsCjkLanguageTag(string tag)
            {
                if (string.IsNullOrEmpty(tag)) return false;
                string lower = tag.ToLowerInvariant();
                return lower.StartsWith("zh", StringComparison.Ordinal) ||
                       lower.StartsWith("ja", StringComparison.Ordinal) ||
                       lower.StartsWith("ko", StringComparison.Ordinal);
            }

            private static bool ShouldTrySecondCandidate(TextQualityStats stats, string langTag)
            {
                if (stats.ValidChars < 4) return true;
                bool isCjkLang = IsCjkLanguageTag(langTag);
                if (isCjkLang)
                {
                    // If Latin letters strongly dominate (even if CJK OCR hallucinated 1-2 stray CJK glyphs),
                    // try the secondary Latin recognizer for much cleaner English word boundaries.
                    return stats.LatinLetters >= 3 && (stats.CjkChars == 0 || stats.CjkChars * 4 < stats.LatinLetters);
                }
                // Latin recognizer on a CJK screenshot typically yields symbol noise or sparse broken tokens.
                if (stats.NonWhitespaceChars > 0)
                {
                    double cleanRatio = (double)stats.ValidChars / stats.NonWhitespaceChars;
                    if (cleanRatio < 0.68 || stats.SymbolNoiseChars * 3 >= stats.NonWhitespaceChars)
                    {
                        return true;
                    }
                }
                return false;
            }

            private static double ScoreCandidate(TextQualityStats stats, string langTag)
            {
                if (stats.ValidChars <= 0) return 0.0;
                bool isCjkLang = IsCjkLanguageTag(langTag);
                // Ignore isolated 1-2 hallucinated CJK glyphs when text is overwhelmingly Latin.
                bool likelyStrayCjk = isCjkLang && stats.CjkChars > 0 && stats.CjkChars <= 2 && stats.LatinLetters >= stats.CjkChars * 8;
                double effectiveCjk = likelyStrayCjk ? 0.0 : stats.CjkChars;

                double score = effectiveCjk * 2.4 +
                               stats.LatinLetters * 1.0 +
                               stats.Digits * 0.8 -
                               stats.SymbolNoiseChars * 1.4 -
                               stats.ShortLatinFragments * 1.6;
                if (isCjkLang)
                {
                    if (effectiveCjk >= 2.0) score += 3.0;
                }
                else
                {
                    if (stats.CjkChars == 0 && stats.LatinLetters >= 3) score += 3.0;
                }
                return score;
            }

            private static TextQualityStats AnalyzeTextQuality(string text)
            {
                TextQualityStats st = new TextQualityStats();
                if (string.IsNullOrEmpty(text)) return st;
                int runLatinLen = 0;
                for (int i = 0; i < text.Length; i++)
                {
                    char c = text[i];
                    bool isAsciiAlpha = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
                    if (isAsciiAlpha)
                    {
                        runLatinLen++;
                    }
                    else
                    {
                        if (runLatinLen > 0 && runLatinLen <= 2 && c == ' ')
                        {
                            st.ShortLatinFragments++;
                        }
                        runLatinLen = 0;
                    }

                    if (char.IsWhiteSpace(c)) continue;
                    st.NonWhitespaceChars++;
                    if (IsCjkIdeographOrKanaHangul(c))
                    {
                        st.CjkChars++;
                        st.ValidChars++;
                    }
                    else if (isAsciiAlpha || char.IsLetter(c))
                    {
                        st.LatinLetters++;
                        st.ValidChars++;
                    }
                    else if (c >= '0' && c <= '9')
                    {
                        st.Digits++;
                        st.ValidChars++;
                    }
                    else if (!IsCommonPunctuation(c))
                    {
                        st.SymbolNoiseChars++;
                    }
                }
                return st;
            }

            private static string CleanOcrResult(OcrResult ocrRes, OcrResult latinRefRes)
            {
                if (ocrRes == null || ocrRes.Lines == null || ocrRes.Lines.Count == 0) return "";

                List<WordBox> latinRefWords = latinRefRes != null ? CollectWordBoxes(latinRefRes) : null;
                List<LineMetric> latinRefLines = latinRefRes != null ? CollectLineMetrics(latinRefRes, null) : null;
                List<LineMetric> metrics = CollectLineMetrics(ocrRes, latinRefWords);

                if (metrics.Count == 0) return "";

                if (latinRefLines != null && latinRefLines.Count > 0)
                {
                    RefineLatinLinesFromReference(metrics, latinRefLines);
                }

                if (metrics.Count == 1) return metrics[0].Text.Trim();

                int rectCount = 0;
                for (int i = 0; i < metrics.Count; i++)
                {
                    if (metrics[i].HasRect) rectCount++;
                }

                // Fallback to original linear order when any line lacks bounding rectangles (never pull to (0,0)).
                if (rectCount < metrics.Count)
                {
                    return FormatLinearLines(metrics);
                }

                List<VisualRow> rows = ClusterVisualRows(metrics);
                if (rows.Count == 0) return "";

                double docMinLeft = double.MaxValue;
                double docMaxRight = double.MinValue;
                List<double> heights = new List<double>(metrics.Count);
                for (int i = 0; i < metrics.Count; i++)
                {
                    if (!metrics[i].HasRect) continue;
                    if (metrics[i].Left < docMinLeft) docMinLeft = metrics[i].Left;
                    if (metrics[i].Right > docMaxRight) docMaxRight = metrics[i].Right;
                    heights.Add(metrics[i].Height);
                }
                heights.Sort();
                double medianH = heights.Count > 0 ? Math.Max(8.0, heights[heights.Count / 2]) : 16.0;

                // Preserve column-first reading order for genuine 2-column dense prose (e.g. academic papers).
                double splitX;
                if (TryDetectTwoColumnProseSplit(rows, docMinLeft, docMaxRight, medianH, out splitX))
                {
                    return FormatTwoColumnProse(metrics, splitX);
                }

                int multiCellRows = 0;
                string[] rowTexts = new string[rows.Count];
                for (int r = 0; r < rows.Count; r++)
                {
                    rowTexts[r] = JoinVisualRowItems(rows[r]);
                    if (rows[r].Items.Count >= 2 || rowTexts[r].IndexOf("    ", StringComparison.Ordinal) >= 0)
                    {
                        multiCellRows++;
                    }
                }

                // Structured UI / key-value panel / table: keep every visual row on its own line and preserve value-column indentation.
                if (multiCellRows >= 2)
                {
                    StringBuilder tableSb = new StringBuilder();
                    double indentThreshold = Math.Max(32.0, medianH * 1.9);
                    for (int r = 0; r < rows.Count; r++)
                    {
                        string rt = rowTexts[r];
                        if (string.IsNullOrWhiteSpace(rt)) continue;
                        if (tableSb.Length > 0) tableSb.Append('\n');
                        if (rows[r].Items.Count == 1 && (rows[r].MinLeft - docMinLeft) > indentThreshold)
                        {
                            tableSb.Append("    ");
                        }
                        tableSb.Append(rt);
                    }
                    return tableSb.ToString().TrimEnd();
                }

                // Single-column / prose layout: reconstruct paragraphs using visual row metrics.
                List<LineMetric> visualLines = new List<LineMetric>(rows.Count);
                for (int r = 0; r < rows.Count; r++)
                {
                    if (string.IsNullOrWhiteSpace(rowTexts[r])) continue;
                    LineMetric merged = new LineMetric();
                    merged.Text = rowTexts[r];
                    merged.Left = rows[r].MinLeft;
                    merged.Right = rows[r].MaxRight;
                    merged.Top = rows[r].AvgTop;
                    merged.Bottom = rows[r].AvgBottom;
                    merged.HasRect = true;
                    visualLines.Add(merged);
                }
                return FormatLinearLines(visualLines);
            }

            private static List<LineMetric> CollectLineMetrics(OcrResult ocrRes, List<WordBox> latinRefWords)
            {
                List<LineMetric> metrics = new List<LineMetric>(ocrRes.Lines.Count);
                for (int i = 0; i < ocrRes.Lines.Count; i++)
                {
                    OcrLine line = ocrRes.Lines[i];
                    if (line == null) continue;
                    LineMetric lm = BuildLineMetric(line, latinRefWords);
                    if (lm == null || string.IsNullOrWhiteSpace(lm.Text)) continue;
                    metrics.Add(lm);
                }
                return metrics;
            }

            private static List<WordBox> CollectWordBoxes(OcrResult ocrRes)
            {
                List<WordBox> boxes = new List<WordBox>();
                if (ocrRes == null || ocrRes.Lines == null) return boxes;
                for (int i = 0; i < ocrRes.Lines.Count; i++)
                {
                    OcrLine line = ocrRes.Lines[i];
                    if (line == null || line.Words == null) continue;
                    for (int w = 0; w < line.Words.Count; w++)
                    {
                        OcrWord word = line.Words[w];
                        if (word == null) continue;
                        string wt = (word.Text ?? "").Trim();
                        if (wt.Length == 0) continue;
                        double x, y, ww, hh;
                        if (TryGetWordBounds(word, out x, out y, out ww, out hh))
                        {
                            WordBox wb = new WordBox();
                            wb.Text = wt;
                            wb.Left = x;
                            wb.Top = y;
                            wb.Right = x + ww;
                            wb.Bottom = y + hh;
                            boxes.Add(wb);
                        }
                    }
                }
                return boxes;
            }

            private static void RefineLatinLinesFromReference(List<LineMetric> metrics, List<LineMetric> latinRefLines)
            {
                for (int i = 0; i < metrics.Count; i++)
                {
                    LineMetric lm = metrics[i];
                    if (!lm.HasRect) continue;
                    TextQualityStats st = AnalyzeTextQuality(lm.Text);
                    bool pureLatin = st.CjkChars == 0 && st.LatinLetters >= 6;
                    bool embeddedStrayCjk = st.CjkChars == 1 && st.LatinLetters >= 8 && HasSingleEmbeddedCjkInLatin(lm.Text);
                    if (!pureLatin && !embeddedStrayCjk) continue;

                    LineMetric bestMatch = null;
                    double bestScore = 0.0;
                    for (int j = 0; j < latinRefLines.Count; j++)
                    {
                        LineMetric refLm = latinRefLines[j];
                        if (!refLm.HasRect) continue;
                        double ovY = Math.Min(lm.Bottom, refLm.Bottom) - Math.Max(lm.Top, refLm.Top);
                        if (ovY < Math.Min(lm.Height, refLm.Height) * 0.50) continue;
                        double ovX = Math.Min(lm.Right, refLm.Right) - Math.Max(lm.Left, refLm.Left);
                        if (ovX < Math.Min(lm.Width, refLm.Width) * 0.70) continue;
                        double edgeTol = Math.Max(28.0, lm.Height * 1.4);
                        if (Math.Abs(lm.Left - refLm.Left) > edgeTol || Math.Abs(lm.Right - refLm.Right) > edgeTol) continue;

                        double unionX = Math.Max(lm.Right, refLm.Right) - Math.Min(lm.Left, refLm.Left);
                        double iouX = unionX > 0 ? ovX / unionX : 0.0;
                        if (iouX > bestScore)
                        {
                            bestScore = iouX;
                            bestMatch = refLm;
                        }
                    }

                    if (bestMatch == null) continue;

                    // Ensure bestMatch doesn't span across another CJK line on the same row.
                    bool collidesOther = false;
                    for (int k = 0; k < metrics.Count; k++)
                    {
                        if (k == i || !metrics[k].HasRect) continue;
                        double ovY = Math.Min(metrics[k].Bottom, bestMatch.Bottom) - Math.Max(metrics[k].Top, bestMatch.Top);
                        double ovX = Math.Min(metrics[k].Right, bestMatch.Right) - Math.Max(metrics[k].Left, bestMatch.Left);
                        if (ovY > Math.Min(metrics[k].Height, bestMatch.Height) * 0.40 &&
                            ovX > Math.Min(metrics[k].Width, bestMatch.Width) * 0.30)
                        {
                            collidesOther = true;
                            break;
                        }
                    }
                    if (collidesOther) continue;

                    string candidate = bestMatch.Text;
                    if (lm.Text.EndsWith(" ×", StringComparison.Ordinal) && candidate.EndsWith(" x", StringComparison.OrdinalIgnoreCase))
                    {
                        candidate = candidate.Substring(0, candidate.Length - 2) + " ×";
                    }

                    TextQualityStats refSt = AnalyzeTextQuality(candidate);
                    if (refSt.LatinLetters < st.LatinLetters ||
                        refSt.Digits < st.Digits ||
                        refSt.SymbolNoiseChars > st.SymbolNoiseChars)
                    {
                        continue;
                    }

                    bool improves =
                        embeddedStrayCjk ||
                        CountMidWordUpperI(candidate) < CountMidWordUpperI(lm.Text) ||
                        CountTrailingSingleUpperGlitch(candidate) < CountTrailingSingleUpperGlitch(lm.Text) ||
                        refSt.ShortLatinFragments < st.ShortLatinFragments;

                    if (improves)
                    {
                        lm.Text = candidate;
                    }
                }
            }

            private static bool HasSingleEmbeddedCjkInLatin(string text)
            {
                if (string.IsNullOrEmpty(text)) return false;
                int cjkIdx = -1;
                for (int i = 0; i < text.Length; i++)
                {
                    if (IsCjkIdeographOrKanaHangul(text[i]))
                    {
                        if (cjkIdx >= 0) return false;
                        cjkIdx = i;
                    }
                }
                if (cjkIdx <= 0 || cjkIdx >= text.Length - 1) return false;
                bool hasLatinBefore = false;
                bool hasLatinAfter = false;
                for (int i = 0; i < cjkIdx; i++)
                {
                    if (IsAsciiLetter(text[i])) { hasLatinBefore = true; break; }
                }
                for (int i = cjkIdx + 1; i < text.Length; i++)
                {
                    if (IsAsciiLetter(text[i])) { hasLatinAfter = true; break; }
                }
                return hasLatinBefore && hasLatinAfter;
            }

            private static int CountTrailingSingleUpperGlitch(string text)
            {
                if (string.IsNullOrEmpty(text) || text.Length < 6) return 0;
                int count = 0;
                int lowerRun = 0;
                for (int i = 0; i < text.Length; i++)
                {
                    char c = text[i];
                    if (c >= 'a' && c <= 'z')
                    {
                        lowerRun++;
                    }
                    else if (c >= 'A' && c <= 'Z')
                    {
                        bool atWordEnd = (i + 1 >= text.Length) || !IsAsciiLetter(text[i + 1]);
                        if (lowerRun >= 5 && atWordEnd)
                        {
                            count++;
                        }
                        lowerRun = 0;
                    }
                    else
                    {
                        lowerRun = 0;
                    }
                }
                return count;
            }

            private static int CountMidWordUpperI(string text)
            {
                if (string.IsNullOrEmpty(text) || text.Length < 3) return 0;
                int count = 0;
                for (int i = 1; i < text.Length - 1; i++)
                {
                    if (text[i] == 'I')
                    {
                        bool prevAlpha = IsAsciiLetter(text[i - 1]);
                        bool nextLower = text[i + 1] >= 'a' && text[i + 1] <= 'z';
                        if (prevAlpha && nextLower) count++;
                    }
                }
                return count;
            }

            private static string TryRefineWordUpperIFromLatinRef(
                string wordText,
                double x,
                double y,
                double w,
                double h,
                List<WordBox> latinRefWords)
            {
                if (latinRefWords == null || latinRefWords.Count == 0) return wordText;
                if (CountMidWordUpperI(wordText) == 0) return wordText;

                double right = x + w;
                double bottom = y + h;
                for (int i = 0; i < latinRefWords.Count; i++)
                {
                    WordBox wb = latinRefWords[i];
                    if (wb.Text.Length != wordText.Length) continue;
                    double ovY = Math.Min(bottom, wb.Bottom) - Math.Max(y, wb.Top);
                    if (ovY < Math.Min(h, wb.Height) * 0.50) continue;
                    double ovX = Math.Min(right, wb.Right) - Math.Max(x, wb.Left);
                    if (ovX < Math.Min(w, wb.Width) * 0.65) continue;

                    bool onlyIToL = true;
                    bool changed = false;
                    for (int c = 0; c < wordText.Length; c++)
                    {
                        if (wordText[c] == wb.Text[c]) continue;
                        if (wordText[c] == 'I' && wb.Text[c] == 'l')
                        {
                            changed = true;
                            continue;
                        }
                        onlyIToL = false;
                        break;
                    }
                    if (onlyIToL && changed)
                    {
                        return wb.Text;
                    }
                }
                return wordText;
            }

            private static List<VisualRow> ClusterVisualRows(List<LineMetric> metrics)
            {
                List<LineMetric> sorted = new List<LineMetric>(metrics);
                sorted.Sort(delegate(LineMetric a, LineMetric b)
                {
                    int cmp = a.Top.CompareTo(b.Top);
                    return cmp != 0 ? cmp : a.Left.CompareTo(b.Left);
                });

                List<VisualRow> rows = new List<VisualRow>();
                for (int i = 0; i < sorted.Count; i++)
                {
                    LineMetric lm = sorted[i];
                    VisualRow matchedRow = null;
                    double bestDy = double.MaxValue;

                    for (int r = 0; r < rows.Count; r++)
                    {
                        VisualRow row = rows[r];
                        double ovY = Math.Min(row.AvgBottom, lm.Bottom) - Math.Max(row.AvgTop, lm.Top);
                        double minH = Math.Min(row.AvgHeight, lm.Height);
                        double avgH = Math.Max(8.0, (row.AvgHeight + lm.Height) * 0.5);
                        double centerDy = Math.Abs(lm.CenterY - row.CenterY);

                        bool sameYBand = ovY >= minH * 0.45 || centerDy <= Math.Max(4.0, avgH * 0.48);
                        if (!sameYBand) continue;

                        // Reject if horizontally colliding significantly with an item already in this row.
                        bool horizCollision = false;
                        for (int k = 0; k < row.Items.Count; k++)
                        {
                            LineMetric existing = row.Items[k];
                            double ovX = Math.Min(existing.Right, lm.Right) - Math.Max(existing.Left, lm.Left);
                            if (ovX >= Math.Min(existing.Width, lm.Width) * 0.40)
                            {
                                horizCollision = true;
                                break;
                            }
                        }
                        if (horizCollision) continue;

                        if (centerDy < bestDy)
                        {
                            bestDy = centerDy;
                            matchedRow = row;
                        }
                    }

                    if (matchedRow != null)
                    {
                        matchedRow.Add(lm);
                    }
                    else
                    {
                        VisualRow nr = new VisualRow();
                        nr.Add(lm);
                        rows.Add(nr);
                    }
                }

                rows.Sort(delegate(VisualRow a, VisualRow b)
                {
                    int cmp = a.AvgTop.CompareTo(b.AvgTop);
                    return cmp != 0 ? cmp : a.MinLeft.CompareTo(b.MinLeft);
                });

                for (int r = 0; r < rows.Count; r++)
                {
                    rows[r].Items.Sort(delegate(LineMetric a, LineMetric b)
                    {
                        int cmp = a.Left.CompareTo(b.Left);
                        return cmp != 0 ? cmp : a.Top.CompareTo(b.Top);
                    });
                }

                return rows;
            }

            private static bool TryDetectTwoColumnProseSplit(
                List<VisualRow> rows,
                double docMinLeft,
                double docMaxRight,
                double medianH,
                out double bestSplitX)
            {
                bestSplitX = 0.0;
                double docW = docMaxRight - docMinLeft;
                if (rows.Count < 6 || docW < medianH * 18.0) return false;

                double minGutter = Math.Max(16.0, medianH * 1.1);
                double minColWidth = docW * 0.28;
                int bestDualRows = 0;
                double chosenSplit = 0.0;

                for (int pct = 38; pct <= 62; pct += 4)
                {
                    double sx = docMinLeft + docW * (pct / 100.0);
                    int dualRows = 0;
                    int spanningRows = 0;
                    int leftCharsSum = 0;
                    int rightCharsSum = 0;

                    for (int r = 0; r < rows.Count; r++)
                    {
                        VisualRow row = rows[r];
                        double leftMin = double.MaxValue, leftMax = double.MinValue;
                        double rightMin = double.MaxValue, rightMax = double.MinValue;
                        int leftChars = 0, rightChars = 0;
                        bool crosses = false;

                        for (int k = 0; k < row.Items.Count; k++)
                        {
                            LineMetric it = row.Items[k];
                            if (it.Right <= sx)
                            {
                                if (it.Left < leftMin) leftMin = it.Left;
                                if (it.Right > leftMax) leftMax = it.Right;
                                leftChars += it.Text.Length;
                            }
                            else if (it.Left >= sx)
                            {
                                if (it.Left < rightMin) rightMin = it.Left;
                                if (it.Right > rightMax) rightMax = it.Right;
                                rightChars += it.Text.Length;
                            }
                            else
                            {
                                crosses = true;
                                break;
                            }
                        }

                        if (crosses)
                        {
                            spanningRows++;
                            continue;
                        }

                        if (leftChars > 0 && rightChars > 0)
                        {
                            double gap = rightMin - leftMax;
                            double leftSpan = leftMax - leftMin;
                            double rightSpan = rightMax - rightMin;
                            if (gap >= minGutter && leftSpan >= minColWidth && rightSpan >= minColWidth)
                            {
                                dualRows++;
                                leftCharsSum += leftChars;
                                rightCharsSum += rightChars;
                            }
                        }
                    }

                    if (dualRows >= 6 &&
                        spanningRows <= Math.Max(2, rows.Count / 4) &&
                        (leftCharsSum / dualRows) >= 22 &&
                        (rightCharsSum / dualRows) >= 22 &&
                        dualRows > bestDualRows)
                    {
                        bestDualRows = dualRows;
                        chosenSplit = sx;
                    }
                }

                if (bestDualRows >= 6)
                {
                    bestSplitX = chosenSplit;
                    return true;
                }
                return false;
            }

            private static string FormatTwoColumnProse(List<LineMetric> metrics, double splitX)
            {
                // Partition into vertical bands separated by spanning headings/captions so mid-page spans stay in place.
                List<LineMetric> sorted = new List<LineMetric>(metrics);
                sorted.Sort(delegate(LineMetric a, LineMetric b)
                {
                    int c = a.Top.CompareTo(b.Top);
                    return c != 0 ? c : a.Left.CompareTo(b.Left);
                });

                List<string> parts = new List<string>();
                List<LineMetric> bandLeft = new List<LineMetric>();
                List<LineMetric> bandRight = new List<LineMetric>();
                List<LineMetric> spanRun = new List<LineMetric>();

                Action flushDualBand = delegate
                {
                    if (bandLeft.Count > 0)
                    {
                        string ls = FormatLinearLines(bandLeft);
                        if (!string.IsNullOrWhiteSpace(ls)) parts.Add(ls);
                        bandLeft.Clear();
                    }
                    if (bandRight.Count > 0)
                    {
                        string rs = FormatLinearLines(bandRight);
                        if (!string.IsNullOrWhiteSpace(rs)) parts.Add(rs);
                        bandRight.Clear();
                    }
                };

                Action flushSpanRun = delegate
                {
                    if (spanRun.Count > 0)
                    {
                        string ss = FormatLinearLines(spanRun);
                        if (!string.IsNullOrWhiteSpace(ss)) parts.Add(ss);
                        spanRun.Clear();
                    }
                };

                for (int i = 0; i < sorted.Count; i++)
                {
                    LineMetric lm = sorted[i];
                    if (lm.Right <= splitX)
                    {
                        flushSpanRun();
                        bandLeft.Add(lm);
                    }
                    else if (lm.Left >= splitX)
                    {
                        flushSpanRun();
                        bandRight.Add(lm);
                    }
                    else
                    {
                        flushDualBand();
                        spanRun.Add(lm);
                    }
                }
                flushSpanRun();
                flushDualBand();

                return string.Join("\n\n", parts.ToArray()).Trim();
            }

            private static string JoinVisualRowItems(VisualRow row)
            {
                if (row == null || row.Items.Count == 0) return "";
                if (row.Items.Count == 1) return row.Items[0].Text.Trim();

                StringBuilder sb = new StringBuilder();
                sb.Append(row.Items[0].Text.Trim());
                for (int i = 1; i < row.Items.Count; i++)
                {
                    LineMetric prev = row.Items[i - 1];
                    LineMetric cur = row.Items[i];
                    string curText = cur.Text.Trim();
                    if (curText.Length == 0) continue;

                    double gap = cur.Left - prev.Right;
                    double refH = Math.Max(8.0, (prev.Height + cur.Height) * 0.5);
                    if (gap > Math.Max(22.0, refH * 1.35))
                    {
                        sb.Append("    ");
                    }
                    else if (gap > Math.Max(8.0, refH * 0.55))
                    {
                        sb.Append("  ");
                    }
                    else
                    {
                        char prevLast = sb[sb.Length - 1];
                        char curFirst = curText[0];
                        if (!ShouldOmitSpaceBetween(prevLast, curFirst))
                        {
                            sb.Append(' ');
                        }
                    }
                    sb.Append(curText);
                }
                return sb.ToString().Trim();
            }

            private static string FormatLinearLines(List<LineMetric> metrics)
            {
                if (metrics == null || metrics.Count == 0) return "";
                if (metrics.Count == 1) return metrics[0].Text.Trim();

                double maxRight = 0.0;
                for (int i = 0; i < metrics.Count; i++)
                {
                    if (metrics[i].Right > maxRight) maxRight = metrics[i].Right;
                }

                StringBuilder sb = new StringBuilder();
                sb.Append(metrics[0].Text);

                for (int i = 1; i < metrics.Count; i++)
                {
                    LineMetric prev = metrics[i - 1];
                    LineMetric cur = metrics[i];
                    double avgH = Math.Max(8.0, (prev.Height + cur.Height) * 0.5);
                    double verticalGap = cur.Top - prev.Bottom;

                    bool paragraphBreak =
                        verticalGap > 0.65 * avgH ||
                        StartsWithListMarker(cur.Text) ||
                        Math.Abs(cur.Left - prev.Left) > Math.Max(14.0, avgH * 1.1) ||
                        (EndsWithSentenceBreak(prev.Text) && maxRight > 0 && prev.Right < maxRight - avgH * 2.2);

                    if (paragraphBreak)
                    {
                        sb.Append('\n');
                        sb.Append(cur.Text);
                        continue;
                    }

                    // Wrapped continuation line: handle Latin hyphenation or CJK/Latin join rules.
                    string curText = cur.Text;
                    if (sb.Length >= 2 &&
                        sb[sb.Length - 1] == '-' &&
                        IsAsciiLetter(sb[sb.Length - 2]) &&
                        curText.Length >= 1 &&
                        IsAsciiLetter(curText[0]))
                    {
                        sb.Length -= 1;
                        sb.Append(curText);
                        continue;
                    }

                    char prevLast = sb[sb.Length - 1];
                    char curFirst = curText[0];
                    if (ShouldOmitSpaceBetween(prevLast, curFirst))
                    {
                        sb.Append(curText);
                    }
                    else
                    {
                        sb.Append(' ');
                        sb.Append(curText);
                    }
                }

                return sb.ToString().Trim();
            }

            private static PropertyInfo _boundingRectProp;
            private static PropertyInfo _rectXProp;
            private static PropertyInfo _rectYProp;
            private static PropertyInfo _rectWProp;
            private static PropertyInfo _rectHProp;
            private static volatile bool _rectReflectionResolved;

            private static bool TryGetWordBounds(OcrWord word, out double x, out double y, out double w, out double h)
            {
                x = 0.0;
                y = 0.0;
                w = 0.0;
                h = 0.0;
                if (word == null) return false;
                try
                {
                    if (!_rectReflectionResolved)
                    {
                        _boundingRectProp = typeof(OcrWord).GetProperty("BoundingRect");
                        if (_boundingRectProp != null)
                        {
                            Type rt = _boundingRectProp.PropertyType;
                            _rectXProp = rt.GetProperty("X");
                            _rectYProp = rt.GetProperty("Y");
                            _rectWProp = rt.GetProperty("Width");
                            _rectHProp = rt.GetProperty("Height");
                        }
                        _rectReflectionResolved = true;
                    }
                    if (_boundingRectProp == null || _rectXProp == null || _rectYProp == null || _rectWProp == null || _rectHProp == null)
                    {
                        return false;
                    }
                    object rectObj = _boundingRectProp.GetValue(word, null);
                    if (rectObj == null) return false;
                    x = Convert.ToDouble(_rectXProp.GetValue(rectObj, null));
                    y = Convert.ToDouble(_rectYProp.GetValue(rectObj, null));
                    w = Convert.ToDouble(_rectWProp.GetValue(rectObj, null));
                    h = Convert.ToDouble(_rectHProp.GetValue(rectObj, null));
                    return w > 0.0 && h > 0.0;
                }
                catch
                {
                    return false;
                }
            }

            private static LineMetric BuildLineMetric(OcrLine line, List<WordBox> latinRefWords)
            {
                IReadOnlyList<OcrWord> words = line.Words;
                if (words == null || words.Count == 0)
                {
                    string fallback = (line.Text ?? "").Trim();
                    if (fallback.Length == 0) return null;
                    LineMetric single = new LineMetric();
                    single.Text = fallback;
                    single.Bottom = 16.0;
                    return single;
                }

                StringBuilder sb = new StringBuilder();
                double minX = double.MaxValue;
                double minY = double.MaxValue;
                double maxX = double.MinValue;
                double maxY = double.MinValue;
                bool hasRect = false;
                bool hasPrevWordRect = false;
                double prevWordRight = 0.0;
                double prevWordHeight = 16.0;

                for (int w = 0; w < words.Count; w++)
                {
                    OcrWord word = words[w];
                    if (word == null) continue;
                    string wt = (word.Text ?? "").Trim();
                    if (wt.Length == 0) continue;

                    double rx, ry, rw, rh;
                    bool gotRect = TryGetWordBounds(word, out rx, out ry, out rw, out rh);
                    if (gotRect)
                    {
                        if (latinRefWords != null)
                        {
                            wt = TryRefineWordUpperIFromLatinRef(wt, rx, ry, rw, rh, latinRefWords);
                        }
                        if (rx < minX) minX = rx;
                        if (ry < minY) minY = ry;
                        if (rx + rw > maxX) maxX = rx + rw;
                        if (ry + rh > maxY) maxY = ry + rh;
                        hasRect = true;
                    }

                    if (sb.Length > 0)
                    {
                        double wordGap = (gotRect && hasPrevWordRect) ? (rx - prevWordRight) : 0.0;
                        double refH = gotRect ? Math.Max(8.0, (prevWordHeight + rh) * 0.5) : prevWordHeight;
                        if (gotRect && hasPrevWordRect && wordGap > Math.Max(22.0, refH * 1.4))
                        {
                            sb.Append("    ");
                        }
                        else if (gotRect && hasPrevWordRect && wordGap > Math.Max(10.0, refH * 0.65))
                        {
                            sb.Append("  ");
                        }
                        else if (!ShouldOmitSpaceBetweenWords(sb, wt))
                        {
                            sb.Append(' ');
                        }
                    }
                    sb.Append(wt);
                    if (gotRect)
                    {
                        prevWordRight = rx + rw;
                        prevWordHeight = rh;
                        hasPrevWordRect = true;
                    }
                }

                string joined = sb.ToString().Trim();
                if (joined.Length == 0) return null;

                LineMetric lm = new LineMetric();
                lm.Text = joined;
                if (hasRect)
                {
                    lm.Left = minX;
                    lm.Top = minY;
                    lm.Right = maxX;
                    lm.Bottom = maxY;
                    lm.HasRect = true;
                }
                else
                {
                    lm.Bottom = 16.0;
                }
                return lm;
            }

            private static bool ShouldOmitSpaceBetweenWords(StringBuilder sb, string nextWord)
            {
                if (sb == null || sb.Length == 0 || string.IsNullOrEmpty(nextWord)) return true;
                char prevLast = sb[sb.Length - 1];
                char nextFirst = nextWord[0];
                if (ShouldOmitSpaceBetween(prevLast, nextFirst)) return true;

                // Keep numeric dates & ratios compact: "12 / 14 / 2026" -> "12/14/2026".
                if (nextWord == "/" && IsAsciiDigit(prevLast)) return true;
                if (prevLast == '/' && IsAsciiDigit(nextFirst) && sb.Length >= 2 && IsAsciiDigit(sb[sb.Length - 2])) return true;

                // Keep kebab-case / compound hyphenated tokens compact: "selection - assistant" -> "selection-assistant".
                if (nextWord == "-" && IsAsciiLetterOrDigit(prevLast)) return true;
                if (prevLast == '-' && IsAsciiLetterOrDigit(nextFirst) && sb.Length >= 2 && IsAsciiLetterOrDigit(sb[sb.Length - 2])) return true;

                return false;
            }

            private static bool IsAsciiDigit(char c)
            {
                return c >= '0' && c <= '9';
            }

            private static bool IsAsciiLetterOrDigit(char c)
            {
                return IsAsciiLetter(c) || IsAsciiDigit(c);
            }

            private static bool ShouldOmitSpaceBetween(char prevLast, char nextFirst)
            {
                if (IsCjkRange(prevLast) && IsCjkRange(nextFirst)) return true;
                if (IsCjkPunctOrFullwidth(nextFirst)) return true;
                if (IsCjkOpeningBracket(prevLast) || IsCjkPunctOrFullwidth(prevLast)) return true;
                if (nextFirst == ',' || nextFirst == '.' || nextFirst == ';' || nextFirst == ':' ||
                    nextFirst == '!' || nextFirst == '?' || nextFirst == ')' || nextFirst == ']' || nextFirst == '}')
                {
                    return true;
                }
                if (prevLast == '(' || prevLast == '[' || prevLast == '{')
                {
                    return true;
                }
                return false;
            }

            private static bool IsCjkRange(char c)
            {
                return (c >= 0x3000 && c <= 0x9FFF) ||
                       (c >= 0xAC00 && c <= 0xD7AF) ||
                       (c >= 0xF900 && c <= 0xFAFF) ||
                       (c >= 0xFF00 && c <= 0xFFEF);
            }

            private static bool IsCjkIdeographOrKanaHangul(char c)
            {
                return (c >= 0x3040 && c <= 0x30FF) || // Hiragana & Katakana
                       (c >= 0x3400 && c <= 0x4DBF) || // CJK Extension A
                       (c >= 0x4E00 && c <= 0x9FFF) || // CJK Unified Ideographs
                       (c >= 0xAC00 && c <= 0xD7AF) || // Hangul Syllables
                       (c >= 0xF900 && c <= 0xFAFF);   // CJK Compatibility Ideographs
            }

            private static bool IsCjkPunctOrFullwidth(char c)
            {
                return (c >= 0x3000 && c <= 0x303F) ||
                       (c >= 0xFF00 && c <= 0xFF0F) ||
                       (c >= 0xFF1A && c <= 0xFF20) ||
                       (c >= 0xFF3B && c <= 0xFF40) ||
                       (c >= 0xFF5B && c <= 0xFF65);
            }

            private static bool IsCjkOpeningBracket(char c)
            {
                return c == '（' || c == '【' || c == '「' || c == '『' || c == '《' || c == '〈' || c == '〔' || c == '“' || c == '‘';
            }

            private static bool IsAsciiLetter(char c)
            {
                return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
            }

            private static bool IsCommonPunctuation(char c)
            {
                if (IsCjkPunctOrFullwidth(c) || IsCjkOpeningBracket(c)) return true;
                return c == '.' || c == ',' || c == ';' || c == ':' || c == '!' || c == '?' ||
                       c == '-' || c == '_' || c == '/' || c == '\\' || c == '(' || c == ')' ||
                       c == '[' || c == ']' || c == '{' || c == '}' || c == '"' || c == '\'' ||
                       c == '%' || c == '&' || c == '+' || c == '=' || c == '@' || c == '#' ||
                       c == '”' || c == '’' || c == '—' || c == '…' || c == '·' || c == '•';
            }

            private static bool EndsWithSentenceBreak(string text)
            {
                if (string.IsNullOrEmpty(text)) return false;
                char last = text[text.Length - 1];
                return last == '。' || last == '！' || last == '？' || last == '：' ||
                       last == '.' || last == '!' || last == '?' || last == ':';
            }

            private static bool StartsWithListMarker(string text)
            {
                if (string.IsNullOrEmpty(text)) return false;
                if (text.StartsWith("- ", StringComparison.Ordinal) ||
                    text.StartsWith("* ", StringComparison.Ordinal) ||
                    text.StartsWith("• ", StringComparison.Ordinal) ||
                    text.StartsWith("· ", StringComparison.Ordinal) ||
                    text.StartsWith("▪ ", StringComparison.Ordinal) ||
                    text.StartsWith("▸ ", StringComparison.Ordinal))
                {
                    return true;
                }
                char c0 = text[0];
                if (c0 >= 0x2460 && c0 <= 0x2473) return true; // ①..⑳
                if (c0 >= '0' && c0 <= '9')
                {
                    int idx = 1;
                    while (idx < text.Length && idx < 4 && text[idx] >= '0' && text[idx] <= '9') idx++;
                    if (idx < text.Length)
                    {
                        char sep = text[idx];
                        if (sep == '、') return true;
                        if ((sep == '.' || sep == ')') && idx + 1 < text.Length && text[idx + 1] == ' ') return true;
                    }
                }
                if ((c0 == '(' || c0 == '（') && text.Length >= 3 && text[1] >= '0' && text[1] <= '9')
                {
                    int close = text.IndexOf(c0 == '(' ? ')' : '）', 2);
                    if (close > 1 && close <= 4) return true;
                }
                return false;
            }
        }
    }
}

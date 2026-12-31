using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

namespace SelectionHelper
{
    internal sealed class HelperConfig
    {
        public bool Enabled = true;
        public bool DragEnabled = true;
        public bool DblClickEnabled = true;
        public bool SelectAllToolbarEnabled = true;
        public bool CompatFallbackEnabled = true;
        public string TtsVoice = "auto";
        public int TtsRate = 0;
        public int TtsVolume = 100;
        public int ToolbarScale = 100;
        public int TranslationFontScale = 100;
        public bool ToolbarFontBold = true;
        public string ToolbarTextColor = "";
        public string[] ToolbarOrder = new string[] { "translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt", "screenshot_translate" };
        public bool ToolbarHoverEnabled = true;
        public Dictionary<string, string> ToolbarHoverMap = new Dictionary<string, string>(StringComparer.Ordinal);
        public string ScreenshotSaveDir = "";
        public bool ScreenshotWindowFocusEnabled = true;
        public string ScreenshotHotkey = "Ctrl+Shift+A";
        public bool ScreenshotHotkeyCtrl = true;
        public bool ScreenshotHotkeyAlt = false;
        public bool ScreenshotHotkeyShift = true;
        public bool ScreenshotHotkeyWin = false;
        public int ScreenshotHotkeyVk = 0x41;
        public bool ScreenshotHotkeyDirectCapture = false;
        public string ScreenshotTranslateEngine = "local_ocr";
        public string ScreenshotOcrLanguage = "auto";
        public bool ScreenshotTranslateSaveImage = false;
        public string ScreenshotTranslateHotkey = "";
        public bool ScreenshotTranslateHotkeyCtrl = false;
        public bool ScreenshotTranslateHotkeyAlt = false;
        public bool ScreenshotTranslateHotkeyShift = false;
        public bool ScreenshotTranslateHotkeyWin = false;
        public int ScreenshotTranslateHotkeyVk = 0;
        public string PrimaryTargetLanguage = "zh-Hans";
        public string SecondaryTargetLanguage = "en";
        public bool AltRightClickToolbarEnabled = true;
        public bool FloatingHotkeyEnabled = true;
        public string FloatingHotkey = "Alt+A";
        public bool FloatingHotkeyCtrl = false;
        public bool FloatingHotkeyAlt = true;
        public bool FloatingHotkeyShift = false;
        public bool FloatingHotkeyWin = false;
        public int FloatingHotkeyVk = 0x41;
        public HashSet<string> FloatingBypassProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public string Theme = "dark";
        public string SkinId = "default";
        public ThemePalette ActivePalette = null;
        public HashSet<string> Blacklist = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> Terminals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public List<LanguageOption> Languages = new List<LanguageOption>();

        public HelperConfig()
        {
            string[] defaultBlacklist = new string[]
            {
                "1password", "keepass", "keepassxc", "bitwarden", "enpass", "dashlane",
                "roboform", "mstsc", "credentialuibroker", "lockapp", "logonui", "consent"
            };
            for (int i = 0; i < defaultBlacklist.Length; i++) Blacklist.Add(defaultBlacklist[i]);

            string[] defaultTerminals = new string[]
            {
                "windowsterminal", "wt", "cmd", "powershell", "pwsh", "conhost", "openconsole",
                "wsl", "wslg", "bash", "mintty", "alacritty", "wezterm-gui", "hyper", "tabby",
                "putty", "termius", "herdr", "mobaxterm", "xshell", "securecrt", "kitty"
            };
            for (int i = 0; i < defaultTerminals.Length; i++) Terminals.Add(defaultTerminals[i]);

            FloatingBypassProcesses.Add("blender");

            Languages.Add(new LanguageOption("zh-Hans", "简体中文"));
            Languages.Add(new LanguageOption("en", "English"));
            Languages.Add(new LanguageOption("zh-Hant", "繁體中文"));
            Languages.Add(new LanguageOption("ja", "日本語"));
            Languages.Add(new LanguageOption("ko", "한국어"));
            Languages.Add(new LanguageOption("fr", "Français"));
            Languages.Add(new LanguageOption("de", "Deutsch"));
            Languages.Add(new LanguageOption("es", "Español"));

            ToolbarHoverMap["translate"] = "speak";
            ToolbarHoverMap["explain"] = "summary";
            ToolbarHoverMap["copy"] = "optimize_prompt";
            ToolbarHoverMap["screenshot"] = "screenshot_translate";
        }
    }

    internal sealed class LanguageOption
    {
        public string Code;
        public string Label;

        public LanguageOption(string code, string label)
        {
            Code = code;
            Label = label;
        }
    }

    internal sealed class SelectionToken
    {
        public string TokenId;
        public IntPtr Hwnd;
        public uint Pid;
        public string ProcessName;
        public string Trigger;
        public string Strategy; // uia | win32 | ibeam-fallback | obsidian
        public string Editability; // editable | readonly | unknown
        public Rectangle AnchorRect;
        public Point DownPt;
        public Point UpPt;
        public bool IsObsidian;
        public bool IsFloatingCard;
        public DateTime CreatedUtc;
        public bool ConsumedForAction;
        public bool ReplaceInFlight;
        public bool ConsumedForReplace;
        public bool Invalidated;

        public bool IsExpired(int ttlSeconds)
        {
            return (DateTime.UtcNow - CreatedUtc).TotalSeconds > ttlSeconds;
        }
    }

    internal sealed class ProbeOutcome
    {
        public bool Offered;
        public string Reason;
        public string ProcessName;
        public string Strategy;
        public string Editability;
        public IntPtr Hwnd;
        public uint Pid;
        public Rectangle AnchorRect;
    }

    internal sealed class ReadOutcome
    {
        public bool Ok;
        public string Reason;
        public string Text;
        public string Strategy;
        public string Editability;
    }

    internal sealed class ReplaceOutcome
    {
        public bool Ok;
        public string Reason;
    }

    /// <summary>
    /// Tiered selection probe, strict Hermes-style privacy guards, one-time click-triggered reading,
    /// and safe atomic input-box replacement.
    /// </summary>
    internal sealed class SelectionEngine
    {
        private static readonly HashSet<string> ShellIgnoredClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
            "NotifyIconOverflowWindow", "DV2ControlHost", "Windows.UI.Core.CoreWindow"
        };

        private static readonly HashSet<string> BrowserProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "msedge", "chrome", "brave", "opera", "vivaldi", "firefox", "arc", "chromium"
        };

        private readonly object _tokenLock = new object();
        private SelectionToken _activeToken;
        private static int _inFlightUiaWorkers;

        public SelectionToken GetActiveTokenSnapshot()
        {
            lock (_tokenLock)
            {
                return _activeToken;
            }
        }

        public bool IsTokenActive(string tokenId)
        {
            lock (_tokenLock)
            {
                return _activeToken != null && !_activeToken.Invalidated && string.Equals(_activeToken.TokenId, tokenId, StringComparison.Ordinal);
            }
        }

        public bool TryBeginReplace(string tokenId, out SelectionToken token, out string reason)
        {
            lock (_tokenLock)
            {
                token = _activeToken;
                if (token == null || token.Invalidated || !string.Equals(token.TokenId, tokenId, StringComparison.Ordinal))
                {
                    token = null;
                    reason = "token-mismatch";
                    return false;
                }
                if (token.IsExpired(120))
                {
                    token.Invalidated = true;
                    _activeToken = null;
                    token = null;
                    reason = "token-expired";
                    return false;
                }
                if (token.IsFloatingCard || !string.Equals(token.Editability, "editable", StringComparison.Ordinal))
                {
                    token = null;
                    reason = "not-editable";
                    return false;
                }
                if (token.ReplaceInFlight || token.ConsumedForReplace)
                {
                    token = null;
                    reason = "replace-already-in-progress";
                    return false;
                }
                token.ReplaceInFlight = true;
                reason = "ok";
                return true;
            }
        }

        public void EndReplace(string tokenId, bool succeeded)
        {
            lock (_tokenLock)
            {
                if (_activeToken == null || !string.Equals(_activeToken.TokenId, tokenId, StringComparison.Ordinal)) return;
                _activeToken.ReplaceInFlight = false;
                if (succeeded)
                {
                    _activeToken.ConsumedForReplace = true;
                    _activeToken.Invalidated = true;
                    _activeToken = null;
                }
            }
        }

        public SelectionToken IssueToken(ProbeOutcome probe, string trigger, bool isObsidian, Point downPt, Point upPt, bool isFloatingCard = false)
        {
            SelectionToken tok = new SelectionToken();
            tok.TokenId = Guid.NewGuid().ToString("N");
            tok.Hwnd = probe.Hwnd;
            tok.Pid = probe.Pid;
            tok.ProcessName = probe.ProcessName ?? "";
            tok.Trigger = trigger ?? "drag";
            tok.Strategy = probe.Strategy ?? "uia";
            tok.Editability = probe.Editability ?? "unknown";
            tok.AnchorRect = probe.AnchorRect;
            tok.DownPt = downPt;
            tok.UpPt = upPt;
            tok.IsObsidian = isObsidian;
            tok.IsFloatingCard = isFloatingCard;
            tok.CreatedUtc = DateTime.UtcNow;
            tok.ConsumedForAction = false;
            tok.Invalidated = false;
            lock (_tokenLock)
            {
                _activeToken = tok;
            }
            return tok;
        }

        public void InvalidateActiveToken()
        {
            lock (_tokenLock)
            {
                if (_activeToken != null) _activeToken.Invalidated = true;
                _activeToken = null;
            }
        }

        /// <summary>
        /// Runs on a background thread with a hard timeout so hung apps never stall the helper.
        /// Never reads or retains selected text beyond non-empty detection; never touches clipboard.
        /// </summary>
        public ProbeOutcome ProbeOffer(
            HelperConfig config,
            IntPtr fgHwnd,
            uint fgPid,
            string processName,
            Point downPt,
            Point upPt,
            bool hadIBeamCursor,
            bool windowMovedOrResized,
            string trigger)
        {
            ProbeOutcome result = new ProbeOutcome();
            result.Hwnd = fgHwnd;
            result.Pid = fgPid;
            result.ProcessName = processName ?? "";
            result.Editability = "unknown";
            result.Strategy = "none";
            result.AnchorRect = new Rectangle(upPt.X, upPt.Y, 4, 20);

            if (fgHwnd == IntPtr.Zero || fgPid == 0)
            {
                result.Reason = "no-foreground-window";
                return result;
            }

            if (windowMovedOrResized)
            {
                result.Reason = "window-moved-or-resized";
                return result;
            }

            if (NativeMethods.IsWorkstationLocked())
            {
                result.Reason = "workstation-locked";
                return result;
            }

            string cls = NativeMethods.GetWindowClassName(fgHwnd);
            if (ShellIgnoredClasses.Contains(cls))
            {
                result.Reason = "shell-surface";
                return result;
            }

            if (IsBlacklisted(config, processName))
            {
                result.Reason = "rejected:blacklist";
                return result;
            }

            // Reject explicit chrome controls (scrollbars, min/max/close buttons, resize borders).
            // Do not blindly reject HTCAPTION because WinUI/XAML Islands hosts (e.g. Windows Terminal)
            // return HTCAPTION across their entire content surface; titlebar drags/maximizes are caught by windowMovedOrResized.
            int hitDown = NativeMethods.HitTestClient(fgHwnd, downPt.X, downPt.Y);
            if (NativeMethods.IsExplicitNonTextChromeHit(hitDown))
            {
                result.Reason = "non-client-area";
                return result;
            }

            bool isTerminal = IsTerminal(config, processName);
            bool isBrowser = IsBrowserProcess(processName);
            bool allowDescendantUia = !isBrowser;

            // Check Win32 focus control first for password protection and EM_GETSEL.
            uint fgThread = NativeMethods.GetWindowThreadProcessId(fgHwnd, out fgPid);
            NativeMethods.GUITHREADINFO gti;
            bool hasGti;
            IntPtr focusHwnd = GetFocusedWindowInfo(fgHwnd, fgThread, out gti, out hasGti);

            if (IsWin32PasswordEdit(focusHwnd))
            {
                result.Reason = "rejected:password";
                return result;
            }

            // Layer 1: UI Automation probe (zero clipboard, zero key injection).
            UiaInspectResult uia = InspectUiaWithTimeout(fgHwnd, fgPid, downPt, upPt, trigger, allowDescendantUia, isTerminal, false, 380);
            if (uia != null)
            {
                if (uia.IsPassword)
                {
                    result.Reason = "rejected:password";
                    return result;
                }
                if (uia.HasSelection)
                {
                    result.Offered = true;
                    result.Reason = "offered";
                    result.Strategy = string.IsNullOrEmpty(uia.Strategy) ? "uia" : uia.Strategy;
                    result.Editability = isTerminal ? "readonly" : ResolveEditability(uia, focusHwnd, hasGti ? gti : (NativeMethods.GUITHREADINFO?)null, processName);
                    result.AnchorRect = ValidateSelectionRect(uia.SelectionRect, upPt);
                    return result;
                }
            }
            else if (isBrowser)
            {
                // Fail closed in browsers when UIA times out so password inputs cannot fall through to I-beam/clipboard fallback.
                result.Reason = "rejected:uia-timeout-browser";
                return result;
            }

            // Layer 2: Win32 EM_GETSEL probe (zero clipboard, classic Edit / RichEdit).
            int selStart, selEnd;
            if (TryGetWin32EditSelectionRange(focusHwnd, out selStart, out selEnd) && selEnd > selStart)
            {
                result.Offered = true;
                result.Reason = "offered";
                result.Strategy = "win32";
                result.Editability = isTerminal ? "readonly" : GetWin32Editability(focusHwnd);
                return result;
            }

            // Layer 3: Non-UIA compatibility offer (e.g. WeChat, Telegram, PDF readers, custom Qt/DirectUI).
            // Never touch clipboard here; require I-beam cursor and reject terminals, empty ValuePattern controls, and password fields.
            if (!config.CompatFallbackEnabled)
            {
                result.Reason = "rejected:no-uia-selection";
                return result;
            }

            if (isTerminal)
            {
                result.Reason = "rejected:terminal-no-uia";
                return result;
            }

            if (uia != null && uia.HasEmptyValue)
            {
                result.Reason = "rejected:empty-input";
                return result;
            }

            // For browsers where UIA TextPattern WAS available and returned empty selection, do NOT false-trigger!
            if (uia != null && uia.TextPatternSupported && !uia.HasSelection)
            {
                result.Reason = "rejected:no-selection";
                return result;
            }

            if (!hadIBeamCursor)
            {
                result.Reason = "rejected:non-text-cursor";
                return result;
            }

            result.Offered = true;
            result.Reason = "offered";
            result.Strategy = "ibeam-fallback";
            result.Editability = ResolveEditability(uia, focusHwnd, hasGti ? gti : (NativeMethods.GUITHREADINFO?)null, processName);
            return result;
        }

        /// <summary>
        /// Focus-only Ctrl+A probe for editable inputs and rich-text editors.
        /// Rejects terminals, passwords, empty inputs, and read-only documents; never touches clipboard.
        /// </summary>
        public ProbeOutcome ProbeSelectAllOffer(HelperConfig config, IntPtr fgHwnd, uint fgPid, string processName)
        {
            ProbeOutcome result = new ProbeOutcome();
            result.Hwnd = fgHwnd;
            result.Pid = fgPid;
            result.ProcessName = processName ?? "";
            result.Editability = "unknown";
            result.Strategy = "none";
            result.AnchorRect = NormalizeSelectAllAnchorRect(Rectangle.Empty, Rectangle.Empty, fgHwnd);

            if (fgHwnd == IntPtr.Zero || fgPid == 0)
            {
                result.Reason = "no-foreground-window";
                return result;
            }

            if (NativeMethods.IsWorkstationLocked())
            {
                result.Reason = "workstation-locked";
                return result;
            }

            string cls = NativeMethods.GetWindowClassName(fgHwnd);
            if (ShellIgnoredClasses.Contains(cls))
            {
                result.Reason = "shell-surface";
                return result;
            }

            if (IsBlacklisted(config, processName))
            {
                result.Reason = "rejected:blacklist";
                return result;
            }

            if (IsTerminal(config, processName))
            {
                result.Reason = "rejected:terminal-select-all";
                return result;
            }

            bool isBrowser = IsBrowserProcess(processName);
            uint fgThread = NativeMethods.GetWindowThreadProcessId(fgHwnd, out fgPid);
            result.Pid = fgPid;
            NativeMethods.GUITHREADINFO gti;
            bool hasGti;
            IntPtr focusHwnd = GetFocusedWindowInfo(fgHwnd, fgThread, out gti, out hasGti);

            if (IsWin32PasswordEdit(focusHwnd))
            {
                result.Reason = "rejected:password";
                return result;
            }

            // Layer 1: Focus-only UIA probe (never FromPoint).
            UiaSelectAllResult uia = InspectUiaSelectAllWithTimeout(fgHwnd, fgPid, false, 360);
            if (uia != null)
            {
                if (uia.IsPassword)
                {
                    result.Reason = "rejected:password";
                    return result;
                }
                if (uia.HasEmptyValue)
                {
                    result.Reason = "rejected:empty-input";
                    return result;
                }
                if (uia.HasSelection)
                {
                    bool isWin32ClassicEdit = IsClassicEditClass(NativeMethods.GetWindowClassName(focusHwnd));
                    bool isValueFallback = string.Equals(uia.Strategy, "uia-value", StringComparison.Ordinal);
                    if (!(isValueFallback && isWin32ClassicEdit))
                    {
                        bool isEditable = string.Equals(uia.Editability, "editable", StringComparison.Ordinal) ||
                                          string.Equals(GetWin32Editability(focusHwnd), "editable", StringComparison.Ordinal);
                        if (!isEditable)
                        {
                            result.Reason = "rejected:not-editable";
                            return result;
                        }
                        result.Offered = true;
                        result.Reason = "offered";
                        result.Strategy = string.IsNullOrEmpty(uia.Strategy) ? "uia" : uia.Strategy;
                        result.Editability = "editable";
                        result.AnchorRect = NormalizeSelectAllAnchorRect(uia.SelectionRect, uia.EditableHostRect, fgHwnd);
                        return result;
                    }
                }
                if (uia.TextPatternSupported && !uia.HasSelection)
                {
                    result.Reason = "rejected:no-selection";
                    return result;
                }
            }
            else if (isBrowser)
            {
                result.Reason = "rejected:uia-timeout-browser";
                return result;
            }

            // Layer 2: Win32 Edit / RichEdit.
            int selStart, selEnd;
            if (string.Equals(GetWin32Editability(focusHwnd), "editable", StringComparison.Ordinal) &&
                TryGetWin32EditSelectionRange(focusHwnd, out selStart, out selEnd) &&
                selEnd > selStart)
            {
                Rectangle editRect;
                NativeMethods.TryGetWindowRect(focusHwnd, out editRect);
                result.Offered = true;
                result.Reason = "offered";
                result.Strategy = "win32";
                result.Editability = "editable";
                result.AnchorRect = NormalizeSelectAllAnchorRect(editRect, editRect, fgHwnd);
                return result;
            }

            // Layer 3: Non-UIA caret-verified DirectUI/Qt fallback (exclude classic Win32 Edit/RichEdit where Layer 2 already checked EM_GETSEL).
            if (config.CompatFallbackEnabled &&
                !isBrowser &&
                !IsClassicEditClass(NativeMethods.GetWindowClassName(focusHwnd)) &&
                (uia == null || (!uia.HasEmptyValue && !string.Equals(uia.Editability, "readonly", StringComparison.Ordinal))) &&
                hasGti &&
                (gti.hwndCaret != IntPtr.Zero || (gti.flags & NativeMethods.GUI_CARETBLINKING) != 0))
            {
                Rectangle caretRect = Rectangle.Empty;
                int cw = gti.rcCaret.Right - gti.rcCaret.Left;
                int ch = gti.rcCaret.Bottom - gti.rcCaret.Top;
                if (cw >= 0 && ch > 0)
                {
                    IntPtr caretHwnd = gti.hwndCaret != IntPtr.Zero ? gti.hwndCaret : focusHwnd;
                    NativeMethods.POINT pt = new NativeMethods.POINT { X = gti.rcCaret.Left, Y = gti.rcCaret.Top };
                    if (caretHwnd != IntPtr.Zero && NativeMethods.ClientToScreen(caretHwnd, ref pt))
                    {
                        caretRect = new Rectangle(pt.X, pt.Y, Math.Max(4, cw), Math.Max(14, ch));
                    }
                }
                Rectangle focusRect;
                NativeMethods.TryGetWindowRect(focusHwnd, out focusRect);
                result.Offered = true;
                result.Reason = "offered";
                result.Strategy = "caret-fallback";
                result.Editability = "editable";
                result.AnchorRect = NormalizeSelectAllAnchorRect(caretRect, focusRect, fgHwnd);
                return result;
            }

            result.Reason = "rejected:not-editable-or-empty";
            return result;
        }

        private static bool IsUsableRect(Rectangle r)
        {
            return !r.IsEmpty && r.Width > 0 && r.Height > 0;
        }

        private static Rectangle ToDrawingRect(System.Windows.Rect r)
        {
            if (r.IsEmpty || double.IsNaN(r.X) || double.IsNaN(r.Y) || double.IsInfinity(r.X) || double.IsInfinity(r.Y) || r.Width <= 0 || r.Height <= 0)
            {
                return Rectangle.Empty;
            }
            return new Rectangle(
                (int)Math.Round(r.Left),
                (int)Math.Round(r.Top),
                Math.Max(4, (int)Math.Round(r.Width)),
                Math.Max(14, (int)Math.Round(r.Height)));
        }

        private static Rectangle NormalizeSelectAllAnchorRect(Rectangle selRect, Rectangle hostRect, IntPtr fgHwnd)
        {
            Rectangle fgBounds = Rectangle.Empty;
            NativeMethods.TryGetVisibleWindowBounds(fgHwnd, out fgBounds);

            Rectangle chosen;
            if (IsUsableRect(selRect))
            {
                chosen = selRect;
            }
            else if (IsUsableRect(hostRect))
            {
                chosen = hostRect;
            }
            else if (IsUsableRect(fgBounds))
            {
                chosen = fgBounds;
            }
            else
            {
                Point cur = System.Windows.Forms.Cursor.Position;
                return new Rectangle(cur.X, cur.Y, 4, 20);
            }

            if (IsUsableRect(fgBounds))
            {
                Rectangle clipped = Rectangle.Intersect(chosen, fgBounds);
                if (IsUsableRect(clipped))
                {
                    chosen = clipped;
                }
                else if (IsUsableRect(hostRect))
                {
                    Rectangle hostClipped = Rectangle.Intersect(hostRect, fgBounds);
                    chosen = IsUsableRect(hostClipped) ? hostClipped : fgBounds;
                }
                else
                {
                    chosen = fgBounds;
                }
            }

            int cappedH = Math.Max(1, Math.Min(chosen.Height, 36));
            return new Rectangle(chosen.Left, chosen.Top, Math.Max(4, chosen.Width), cappedH);
        }

        /// <summary>
        /// Executes ONLY after the user explicitly clicks Translate or Read Aloud.
        /// Re-validates source HWND, PID, lock state, blacklist, and password protection before reading once.
        /// </summary>
        public ReadOutcome ReadSelectionForToken(HelperConfig config, string tokenId, bool consumeForAction)
        {
            ReadOutcome outcome = new ReadOutcome();
            SelectionToken tok = ValidateAndConsumeToken(tokenId, consumeForAction);
            if (tok == null)
            {
                outcome.Reason = "token-invalid-or-expired";
                return outcome;
            }

            IntPtr currentFg;
            uint currentPid;
            string procName;
            IntPtr focusHwnd;
            string rejectReason;
            if (!ValidateForegroundTarget(config, tok, "source-changed", false, out currentFg, out currentPid, out procName, out focusHwnd, out rejectReason))
            {
                outcome.Reason = rejectReason;
                return outcome;
            }

            bool isTerminal = IsTerminal(config, procName);
            bool isBrowser = IsBrowserProcess(procName);
            bool allowDescendantUia = !isBrowser;
            outcome.Editability = isTerminal ? "readonly" : tok.Editability;

            if (string.Equals(tok.Trigger, "select_all", StringComparison.Ordinal))
            {
                if (isTerminal)
                {
                    outcome.Reason = "rejected:terminal-select-all";
                    return outcome;
                }
                outcome.Editability = "editable";

                UiaSelectAllResult uiaSelectAll = InspectUiaSelectAllWithTimeout(currentFg, currentPid, true, 450);
                if (uiaSelectAll != null)
                {
                    if (uiaSelectAll.IsPassword)
                    {
                        outcome.Reason = "rejected:password";
                        return outcome;
                    }
                    if (!string.IsNullOrWhiteSpace(uiaSelectAll.Text))
                    {
                        outcome.Ok = true;
                        outcome.Text = uiaSelectAll.Text.Trim();
                        outcome.Strategy = "uia";
                        outcome.Reason = "ok";
                        outcome.Editability = "editable";
                        return outcome;
                    }
                }
                else if (isBrowser)
                {
                    outcome.Reason = "rejected:uia-timeout-browser";
                    return outcome;
                }

                string win32Sel = TryReadWin32EditSelection(focusHwnd);
                if (!string.IsNullOrWhiteSpace(win32Sel))
                {
                    outcome.Ok = true;
                    outcome.Text = win32Sel.Trim();
                    outcome.Strategy = "win32";
                    outcome.Reason = "ok";
                    outcome.Editability = "editable";
                    return outcome;
                }

                if (config.CompatFallbackEnabled && !isTerminal)
                {
                    string copiedSel = TryReadViaSafeClipboardCopy(tok.Hwnd);
                    if (!string.IsNullOrWhiteSpace(copiedSel))
                    {
                        outcome.Ok = true;
                        outcome.Text = copiedSel.Trim();
                        outcome.Strategy = "clipboard-fallback";
                        outcome.Reason = "ok";
                        outcome.Editability = "editable";
                        return outcome;
                    }
                }

                if (uiaSelectAll != null &&
                    !uiaSelectAll.TextPatternSupported &&
                    !string.IsNullOrWhiteSpace(uiaSelectAll.ValueFallbackText) &&
                    (!config.CompatFallbackEnabled || string.Equals(tok.Strategy, "uia-value", StringComparison.Ordinal)))
                {
                    outcome.Ok = true;
                    outcome.Text = uiaSelectAll.ValueFallbackText.Trim();
                    outcome.Strategy = "uia-value";
                    outcome.Reason = "ok";
                    outcome.Editability = "editable";
                    return outcome;
                }

                outcome.Reason = "no-selection-found";
                return outcome;
            }

            // Layer 1: UIA TextPattern read (including terminal RangeFromPoint fallback for VT-mouse TUIs like Codex/Claude/vim/tmux).
            UiaInspectResult uiaRead = InspectUiaWithTimeout(currentFg, currentPid, tok.DownPt, tok.UpPt, tok.Trigger, allowDescendantUia, isTerminal, true, 450);
            if (uiaRead != null)
            {
                if (uiaRead.IsPassword)
                {
                    outcome.Reason = "rejected:password";
                    return outcome;
                }
                if (!string.IsNullOrWhiteSpace(uiaRead.Text))
                {
                    outcome.Ok = true;
                    outcome.Text = uiaRead.Text.Trim();
                    outcome.Strategy = string.IsNullOrEmpty(uiaRead.Strategy) ? "uia" : uiaRead.Strategy;
                    outcome.Reason = "ok";
                    if (!isTerminal && uiaRead.Editability != null && uiaRead.Editability != "unknown")
                    {
                        outcome.Editability = uiaRead.Editability;
                        tok.Editability = uiaRead.Editability;
                    }
                    return outcome;
                }
            }
            else if (isBrowser)
            {
                // Fail closed in browsers when UIA times out instead of injecting Ctrl+C.
                outcome.Reason = "rejected:uia-timeout-browser";
                return outcome;
            }

            // Layer 2: Win32 EM_GETSEL + WM_GETTEXT read.
            string win32Text = TryReadWin32EditSelection(focusHwnd);
            if (!string.IsNullOrWhiteSpace(win32Text))
            {
                outcome.Ok = true;
                outcome.Text = win32Text.Trim();
                outcome.Strategy = "win32";
                outcome.Reason = "ok";
                if (!isTerminal)
                {
                    outcome.Editability = GetWin32Editability(focusHwnd);
                    tok.Editability = outcome.Editability;
                }
                return outcome;
            }

            // Layer 3: Safe click-only clipboard snapshot-copy-restore fallback (NEVER in terminals or password fields).
            if (!config.CompatFallbackEnabled)
            {
                outcome.Reason = "no-selection-uia";
                return outcome;
            }
            if (isTerminal)
            {
                outcome.Reason = "rejected:terminal-no-ctrlc";
                return outcome;
            }

            string copiedText = TryReadViaSafeClipboardCopy(tok.Hwnd);
            if (!string.IsNullOrWhiteSpace(copiedText))
            {
                outcome.Ok = true;
                outcome.Text = copiedText.Trim();
                outcome.Strategy = "clipboard-fallback";
                outcome.Reason = "ok";
                return outcome;
            }

            outcome.Reason = "no-selection-found";
            return outcome;
        }

        /// <summary>
        /// Replaces the active selection in an external editable input box using clipboard snapshot-paste-restore.
        /// Uses Ctrl+V so multiline text never triggers Enter-to-send in chat apps, and supports Ctrl+Z undo.
        /// </summary>
        public ReplaceOutcome ReplaceSelectionInExternalApp(HelperConfig config, SelectionToken tok, string replacementText)
        {
            ReplaceOutcome res = new ReplaceOutcome();
            if (string.IsNullOrEmpty(replacementText))
            {
                res.Reason = "empty-replacement";
                return res;
            }
            if (tok == null || tok.Invalidated)
            {
                res.Reason = "token-mismatch";
                return res;
            }

            IntPtr currentFg;
            uint currentPid;
            string procName;
            IntPtr focusHwnd;
            string rejectReason;
            if (!ValidateForegroundTarget(config, tok, "source-window-changed", true, out currentFg, out currentPid, out procName, out focusHwnd, out rejectReason))
            {
                res.Reason = rejectReason;
                return res;
            }

            // Re-verify UIA isn't on a password field before pasting; fail closed on browser UIA timeout.
            UiaInspectResult uiaCheck = InspectUiaWithTimeout(currentFg, currentPid, tok.DownPt, tok.UpPt, tok.Trigger, false, false, false, 250);
            if (uiaCheck != null && uiaCheck.IsPassword)
            {
                res.Reason = "rejected:password";
                return res;
            }
            if (uiaCheck == null && IsBrowserProcess(procName))
            {
                res.Reason = "rejected:uia-timeout-browser";
                return res;
            }

            if (!ClipboardGuard.WaitForModifiersReleased(220))
            {
                res.Reason = "modifiers-held";
                return res;
            }

            ClipboardGuard guard = new ClipboardGuard();
            bool captured = guard.CaptureSnapshot();
            try
            {
                if (!ClipboardGuard.SetUnicodeText(replacementText, true))
                {
                    res.Reason = "clipboard-busy";
                    return res;
                }
                Thread.Sleep(25);
                if (NativeMethods.GetForegroundWindow() != tok.Hwnd)
                {
                    res.Reason = "source-window-changed";
                    return res;
                }
                NativeMethods.SendCtrlShortcut(NativeMethods.VK_V);
                // Give Electron/Chromium/WeChat/Word ample time to consume CF_UNICODETEXT before restoring clipboard.
                Thread.Sleep(160);
                res.Ok = true;
                res.Reason = "replaced";
                return res;
            }
            finally
            {
                if (captured)
                {
                    guard.RestoreSnapshot();
                }
            }
        }

        public SelectionToken ValidateTokenForObsidianAction(string tokenId, bool consumeForAction)
        {
            return ValidateAndConsumeToken(tokenId, consumeForAction);
        }

        private static IntPtr GetFocusedWindowInfo(IntPtr fgHwnd, uint fgThread, out NativeMethods.GUITHREADINFO gti, out bool hasGti)
        {
            gti = new NativeMethods.GUITHREADINFO();
            gti.cbSize = Marshal.SizeOf(typeof(NativeMethods.GUITHREADINFO));
            hasGti = fgThread != 0 && NativeMethods.GetGUIThreadInfo(fgThread, ref gti);
            return hasGti && gti.hwndFocus != IntPtr.Zero ? gti.hwndFocus : fgHwnd;
        }

        private static bool ValidateForegroundTarget(
            HelperConfig config,
            SelectionToken tok,
            string hwndChangedReason,
            bool rejectTerminal,
            out IntPtr currentFg,
            out uint currentPid,
            out string procName,
            out IntPtr focusHwnd,
            out string rejectReason)
        {
            currentFg = IntPtr.Zero;
            currentPid = 0;
            procName = "";
            focusHwnd = IntPtr.Zero;
            rejectReason = "";

            if (NativeMethods.IsWorkstationLocked())
            {
                rejectReason = "workstation-locked";
                return false;
            }

            currentFg = NativeMethods.GetForegroundWindow();
            if (currentFg != tok.Hwnd)
            {
                rejectReason = hwndChangedReason;
                return false;
            }

            uint fgThread = NativeMethods.GetWindowThreadProcessId(currentFg, out currentPid);
            if (currentPid != tok.Pid)
            {
                rejectReason = "source-pid-changed";
                return false;
            }

            procName = NativeMethods.GetProcessNameFromPid(currentPid);
            if (IsBlacklisted(config, procName))
            {
                rejectReason = "rejected:blacklist";
                return false;
            }
            if (rejectTerminal && IsTerminal(config, procName))
            {
                rejectReason = "rejected:terminal-no-paste";
                return false;
            }

            NativeMethods.GUITHREADINFO gti;
            bool hasGti;
            focusHwnd = GetFocusedWindowInfo(currentFg, fgThread, out gti, out hasGti);
            if (IsWin32PasswordEdit(focusHwnd))
            {
                rejectReason = "rejected:password";
                return false;
            }
            return true;
        }

        private SelectionToken ValidateAndConsumeToken(string tokenId, bool consume)
        {
            lock (_tokenLock)
            {
                if (_activeToken == null) return null;
                if (_activeToken.Invalidated) return null;
                if (!string.Equals(_activeToken.TokenId, tokenId, StringComparison.Ordinal)) return null;
                if (_activeToken.IsExpired(30))
                {
                    _activeToken.Invalidated = true;
                    return null;
                }
                if (consume)
                {
                    if (_activeToken.ConsumedForAction) return null;
                    _activeToken.ConsumedForAction = true;
                }
                return _activeToken;
            }
        }

        private static string TryReadViaSafeClipboardCopy(IntPtr expectedHwnd)
        {
            if (!ClipboardGuard.WaitForModifiersReleased(220)) return "";
            ClipboardGuard guard = new ClipboardGuard();
            bool captured = guard.CaptureSnapshot();
            bool changed = false;
            try
            {
                if (NativeMethods.GetForegroundWindow() != expectedHwnd) return "";

                uint seqBefore = NativeMethods.GetClipboardSequenceNumber();
                NativeMethods.SendCtrlShortcut(NativeMethods.VK_C);

                int waited = 0;
                while (waited < 280)
                {
                    Thread.Sleep(15);
                    waited += 15;
                    if (NativeMethods.GetClipboardSequenceNumber() != seqBefore)
                    {
                        changed = true;
                        break;
                    }
                }
                if (!changed) return "";
                Thread.Sleep(15);
                return ClipboardGuard.ReadUnicodeText();
            }
            finally
            {
                if (captured && changed)
                {
                    guard.RestoreSnapshot();
                }
            }
        }

        public static bool IsBlacklisted(HelperConfig config, string processName)
        {
            return !string.IsNullOrEmpty(processName) && config.Blacklist.Contains(processName);
        }

        public static bool IsTerminal(HelperConfig config, string processName)
        {
            return !string.IsNullOrEmpty(processName) && config.Terminals.Contains(processName);
        }

        private static bool IsBrowserProcess(string processName)
        {
            return !string.IsNullOrEmpty(processName) && BrowserProcesses.Contains(processName);
        }

        private static bool IsWin32PasswordEdit(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            string cls = NativeMethods.GetWindowClassName(hwnd);
            if (!IsClassicEditClass(cls)) return false;
            long style = NativeMethods.GetWindowStyle(hwnd);
            return (style & NativeMethods.ES_PASSWORD) != 0;
        }

        private static string GetWin32Editability(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return "unknown";
            string cls = NativeMethods.GetWindowClassName(hwnd);
            if (!IsClassicEditClass(cls)) return "unknown";
            long style = NativeMethods.GetWindowStyle(hwnd);
            return (style & NativeMethods.ES_READONLY) != 0 ? "readonly" : "editable";
        }

        private static bool IsClassicEditClass(string cls)
        {
            if (string.IsNullOrEmpty(cls)) return false;
            return cls.Equals("Edit", StringComparison.OrdinalIgnoreCase)
                || cls.IndexOf("RichEdit", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool TryGetWin32EditSelectionRange(IntPtr hwnd, out int start, out int end)
        {
            start = 0;
            end = 0;
            if (hwnd == IntPtr.Zero) return false;
            string cls = NativeMethods.GetWindowClassName(hwnd);
            if (!IsClassicEditClass(cls)) return false;
            IntPtr res;
            // Use 32-bit wParam/lParam out pointers so EM_GETSEL handles controls >64K characters without 16-bit saturation.
            IntPtr ok = NativeMethods.SendMessageTimeout(hwnd, NativeMethods.EM_GETSEL, out start, out end, NativeMethods.SMTO_ABORTIFHUNG, 80, out res);
            if (ok == IntPtr.Zero) return false;
            return end > start && start >= 0;
        }

        private static string TryReadWin32EditSelection(IntPtr hwnd)
        {
            int start, end;
            if (!TryGetWin32EditSelectionRange(hwnd, out start, out end)) return "";
            IntPtr lenRes;
            IntPtr okLen = NativeMethods.SendMessageTimeout(hwnd, NativeMethods.WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero, NativeMethods.SMTO_ABORTIFHUNG, 80, out lenRes);
            if (okLen == IntPtr.Zero) return "";
            int totalLen = lenRes.ToInt32();
            if (totalLen <= 0 || totalLen > 200000 || start >= totalLen) return "";
            StringBuilder sb = new StringBuilder(totalLen + 2);
            IntPtr got;
            IntPtr okText = NativeMethods.SendMessageTimeout(hwnd, NativeMethods.WM_GETTEXT, new IntPtr(sb.Capacity), sb, NativeMethods.SMTO_ABORTIFHUNG, 120, out got);
            if (okText == IntPtr.Zero) return "";
            string full = sb.ToString();
            int safeEnd = Math.Min(end, full.Length);
            if (safeEnd <= start) return "";
            return full.Substring(start, safeEnd - start);
        }

        private static string ResolveEditability(UiaInspectResult uia, IntPtr focusHwnd, NativeMethods.GUITHREADINFO? gti, string processName)
        {
            string win32Ed = GetWin32Editability(focusHwnd);
            if (win32Ed != "unknown") return win32Ed;

            if (uia != null && !string.IsNullOrEmpty(uia.Editability) && uia.Editability != "unknown")
            {
                return uia.Editability;
            }

            if (gti.HasValue)
            {
                NativeMethods.GUITHREADINFO info = gti.Value;
                bool hasCaret = info.hwndCaret != IntPtr.Zero || (info.flags & NativeMethods.GUI_CARETBLINKING) != 0;
                if (hasCaret) return "editable";
            }

            if (IsBrowserProcess(processName))
            {
                // In browsers, editable inputs almost always expose Edit/ValuePattern via UIA; default non-Edit web content to readonly.
                return "readonly";
            }

            return "unknown";
        }

        private sealed class UiaInspectResult
        {
            public bool IsPassword;
            public bool TextPatternSupported;
            public bool HasSelection;
            public bool HasEmptyValue;
            public string Text;
            public string Strategy = "uia";
            public string Editability = "unknown";
            public Rectangle SelectionRect = Rectangle.Empty;
        }

        private sealed class UiaSelectAllResult
        {
            public bool IsPassword;
            public bool TextPatternSupported;
            public bool HasSelection;
            public bool HasEmptyValue;
            public bool HasNonEmptyEditableValue;
            public string ValueFallbackText;
            public string Text;
            public string Strategy = "uia";
            public string Editability = "unknown";
            public Rectangle SelectionRect = Rectangle.Empty;
            public Rectangle EditableHostRect = Rectangle.Empty;
        }

        private static T RunUiaMtaWithTimeout<T>(Func<T> work, int timeoutMs) where T : class
        {
            if (Interlocked.Increment(ref _inFlightUiaWorkers) > 4)
            {
                Interlocked.Decrement(ref _inFlightUiaWorkers);
                return null;
            }
            int released = 0;
            Action releaseSlot = delegate
            {
                if (Interlocked.Exchange(ref released, 1) == 0)
                {
                    Interlocked.Decrement(ref _inFlightUiaWorkers);
                }
            };
            try
            {
                bool timedOut;
                T result = HelperUtils.RunOnMtaWithTimeout<T>(delegate
                {
                    try
                    {
                        return work();
                    }
                    finally
                    {
                        releaseSlot();
                    }
                }, timeoutMs, out timedOut);
                return timedOut ? null : result;
            }
            catch
            {
                releaseSlot();
                return null;
            }
        }

        private static UiaInspectResult InspectUiaWithTimeout(
            IntPtr fgHwnd,
            uint expectedPid,
            Point downPt,
            Point upPt,
            string trigger,
            bool allowDescendantScan,
            bool isTerminal,
            bool readFullText,
            int timeoutMs)
        {
            return RunUiaMtaWithTimeout<UiaInspectResult>(delegate
            {
                return InspectUiaCore(fgHwnd, expectedPid, downPt, upPt, trigger, allowDescendantScan, isTerminal, readFullText);
            }, timeoutMs);
        }

        private static UiaSelectAllResult InspectUiaSelectAllWithTimeout(
            IntPtr fgHwnd,
            uint expectedPid,
            bool readFullText,
            int timeoutMs)
        {
            return RunUiaMtaWithTimeout<UiaSelectAllResult>(delegate
            {
                return InspectUiaSelectAllCore(fgHwnd, expectedPid, readFullText);
            }, timeoutMs);
        }

        private static bool IsEditableDocumentElement(AutomationElement doc, bool hasVal, ValuePattern vp)
        {
            if (hasVal && vp != null)
            {
                return !vp.Current.IsReadOnly;
            }
            string lct = (doc.Current.LocalizedControlType ?? "").ToLowerInvariant();
            return lct.IndexOf("edit", StringComparison.Ordinal) >= 0 ||
                   lct.IndexOf("编辑", StringComparison.Ordinal) >= 0;
        }

        private static UiaSelectAllResult InspectUiaSelectAllCore(IntPtr fgHwnd, uint expectedPid, bool readFullText)
        {
            UiaSelectAllResult res = new UiaSelectAllResult();
            AutomationElement focused = null;
            try { focused = AutomationElement.FocusedElement; } catch { }
            if (focused == null || !ElementBelongsToForeground(focused, fgHwnd, expectedPid))
            {
                return res;
            }

            if (IsElementOrAncestorPassword(focused, fgHwnd, expectedPid))
            {
                res.IsPassword = true;
                return res;
            }

            // Walk up from focused (up to 6 levels within foreground boundary) to locate the editable host without climbing into an outer read-only Document/Window.
            AutomationElement editableHost = null;
            AutomationElement cur = focused;
            for (int depth = 0; depth <= 6 && cur != null; depth++)
            {
                try
                {
                    if (cur.Current.IsPassword)
                    {
                        res.IsPassword = true;
                        return res;
                    }
                    bool isFgRoot;
                    if (!IsWithinForegroundBoundary(cur, fgHwnd, expectedPid, out isFgRoot)) break;

                    ControlType ct = cur.Current.ControlType;
                    if (ct == ControlType.Window) break;

                    bool hasVal = false;
                    ValuePattern curVp = null;
                    object valObj;
                    if (cur.TryGetCurrentPattern(ValuePattern.Pattern, out valObj))
                    {
                        hasVal = true;
                        curVp = (ValuePattern)valObj;
                    }

                    bool isDoc = (ct == ControlType.Document);
                    bool isEditOrCombo = (ct == ControlType.Edit || ct == ControlType.ComboBox);
                    bool isEditableDoc = false;
                    if (isDoc)
                    {
                        isEditableDoc = IsEditableDocumentElement(cur, hasVal, curVp);
                        if (!isEditableDoc)
                        {
                            if (hasVal && curVp.Current.IsReadOnly && editableHost == null)
                            {
                                res.Editability = "readonly";
                            }
                            break;
                        }
                    }

                    if (isEditOrCombo || isEditableDoc || (ct != ControlType.Hyperlink && hasVal && !curVp.Current.IsReadOnly))
                    {
                        if (hasVal && curVp.Current.IsReadOnly)
                        {
                            res.Editability = "readonly";
                            return res;
                        }
                        if (isEditOrCombo && !cur.Current.IsEnabled)
                        {
                            res.Editability = "readonly";
                            return res;
                        }
                        editableHost = cur;
                        res.EditableHostRect = ToDrawingRect(cur.Current.BoundingRectangle);
                        res.Editability = "editable";
                        break;
                    }

                    if (ct != ControlType.Hyperlink && hasVal && curVp.Current.IsReadOnly)
                    {
                        res.Editability = "readonly";
                        return res;
                    }

                    if (isFgRoot) break;
                    cur = TreeWalker.ControlViewWalker.GetParent(cur);
                }
                catch
                {
                    break;
                }
            }

            // Locate ValuePattern on focused (or editableHost) first to detect readonly controls and save fallback reference,
            // but inspect TextPattern.GetSelection() BEFORE rejecting on an empty ValuePattern.Current.Value.
            AutomationElement vpTarget = null;
            ValuePattern vp = null;
            try
            {
                object focusedValObj;
                ControlType focusedCt = focused.Current.ControlType;
                if (focusedCt != ControlType.Hyperlink && focused.TryGetCurrentPattern(ValuePattern.Pattern, out focusedValObj))
                {
                    vpTarget = focused;
                    vp = (ValuePattern)focusedValObj;
                }
                else if (editableHost != null && !SameAutomationElement(editableHost, focused))
                {
                    object hostValObj;
                    if (editableHost.TryGetCurrentPattern(ValuePattern.Pattern, out hostValObj))
                    {
                        vpTarget = editableHost;
                        vp = (ValuePattern)hostValObj;
                    }
                }
            }
            catch { }

            bool vpReadOnly = false;
            if (vp != null)
            {
                try
                {
                    vpReadOnly = vp.Current.IsReadOnly;
                    if (vpReadOnly)
                    {
                        res.Editability = "readonly";
                        return res;
                    }
                }
                catch { }
            }

            // Check TextPattern FIRST starting at focused and walking ancestors ONLY up to the editable host boundary.
            cur = focused;
            int maxTpDepth = editableHost != null ? 6 : 0;
            for (int depth = 0; depth <= maxTpDepth && cur != null; depth++)
            {
                try
                {
                    if (cur.Current.IsPassword)
                    {
                        res.IsPassword = true;
                        return res;
                    }
                    bool isFgRoot;
                    if (!IsWithinForegroundBoundary(cur, fgHwnd, expectedPid, out isFgRoot)) break;

                    bool atEditableHost = editableHost != null && SameAutomationElement(cur, editableHost);
                    ControlType ct = cur.Current.ControlType;
                    if (ct == ControlType.Window) break;
                    if (depth > 0 && ct == ControlType.Document && !atEditableHost) break;

                    object patObj;
                    if (cur.TryGetCurrentPattern(TextPattern.Pattern, out patObj))
                    {
                        res.TextPatternSupported = true;
                        TextPattern tp = (TextPattern)patObj;
                        if (!readFullText)
                        {
                            System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                            if (ranges != null && ranges.Length > 0)
                            {
                                // Bounded 64-char sample handles leading blank lines after Ctrl+A without storing text.
                                string sample = ranges[0].GetText(64);
                                if (!string.IsNullOrWhiteSpace(sample))
                                {
                                    res.HasSelection = true;
                                    res.Strategy = "uia";
                                    res.SelectionRect = ExtractVisibleSelectionBounds(ranges[0], fgHwnd, res.EditableHostRect);
                                    return res;
                                }
                            }
                            res.HasSelection = false;
                            return res;
                        }
                        else
                        {
                            string text = ReadTextFromPattern(tp);
                            if (!string.IsNullOrWhiteSpace(text))
                            {
                                res.HasSelection = true;
                                res.Text = text;
                                res.Strategy = "uia";
                                try
                                {
                                    System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                                    if (ranges != null && ranges.Length > 0) res.SelectionRect = ExtractVisibleSelectionBounds(ranges[0], fgHwnd, res.EditableHostRect);
                                }
                                catch { }
                                return res;
                            }
                            return res;
                        }
                    }

                    if (atEditableHost || isFgRoot) break;
                    cur = TreeWalker.ControlViewWalker.GetParent(cur);
                }
                catch
                {
                    break;
                }
            }

            // Only evaluate ValuePattern.Current.Value emptiness/fallback when TextPattern is NOT supported.
            if (vp != null && !vpReadOnly)
            {
                try
                {
                    string val = vp.Current.Value;
                    if (string.IsNullOrWhiteSpace(val))
                    {
                        res.HasEmptyValue = true;
                        return res;
                    }
                    res.HasNonEmptyEditableValue = true;
                    if (readFullText)
                    {
                        res.ValueFallbackText = val;
                    }
                    if (string.Equals(res.Editability, "unknown", StringComparison.Ordinal))
                    {
                        res.Editability = "editable";
                    }
                    if (res.EditableHostRect.IsEmpty && vpTarget != null)
                    {
                        res.EditableHostRect = ToDrawingRect(vpTarget.Current.BoundingRectangle);
                    }
                }
                catch { }
            }

            bool isValueTextHost = false;
            if (editableHost != null)
            {
                try
                {
                    ControlType hostCt = editableHost.Current.ControlType;
                    isValueTextHost = (hostCt == ControlType.Edit || hostCt == ControlType.Document);
                }
                catch { }
            }
            if (!res.TextPatternSupported &&
                isValueTextHost &&
                string.Equals(res.Editability, "editable", StringComparison.Ordinal) &&
                res.HasNonEmptyEditableValue)
            {
                if (!readFullText)
                {
                    res.HasSelection = true;
                    res.Strategy = "uia-value";
                    res.SelectionRect = res.EditableHostRect;
                }
            }
            return res;
        }

        private const int MaxUiaAncestorDepth = 24;

        private static bool ElementBelongsToForeground(AutomationElement el, IntPtr fgHwnd, uint expectedPid)
        {
            try
            {
                AutomationElement cur = el;
                for (int i = 0; i < MaxUiaAncestorDepth && cur != null; i++)
                {
                    if (cur.Current.ProcessId == (int)expectedPid) return true;
                    // Handle embedded WebView2 / UWP ApplicationFrameHost child windows owned by fgHwnd.
                    int h = cur.Current.NativeWindowHandle;
                    if (h != 0)
                    {
                        IntPtr root = NativeMethods.GetAncestor(new IntPtr(h), NativeMethods.GA_ROOT);
                        return root == fgHwnd;
                    }
                    cur = TreeWalker.ControlViewWalker.GetParent(cur);
                }
            }
            catch { }
            return false;
        }

        private static bool IsWithinForegroundBoundary(AutomationElement cur, IntPtr fgHwnd, uint expectedPid, out bool isForegroundRoot)
        {
            isForegroundRoot = false;
            int h = cur.Current.NativeWindowHandle;
            if (h == 0) return true;
            IntPtr hwnd = new IntPtr(h);
            if (hwnd == fgHwnd)
            {
                isForegroundRoot = true;
                return true;
            }
            IntPtr root = NativeMethods.GetAncestor(hwnd, NativeMethods.GA_ROOT);
            if (root == fgHwnd) return true;
            // Allow owned popups/dialogs belonging to the same process while stopping at the desktop (#32769) or foreign apps.
            return cur.Current.ProcessId == (int)expectedPid;
        }

        private static bool IsElementOrAncestorPassword(AutomationElement el, IntPtr fgHwnd, uint expectedPid)
        {
            if (el == null || !ElementBelongsToForeground(el, fgHwnd, expectedPid)) return false;
            AutomationElement cur = el;
            for (int depth = 0; depth <= MaxUiaAncestorDepth && cur != null; depth++)
            {
                try
                {
                    if (cur.Current.IsPassword) return true;
                    bool isFgRoot;
                    if (!IsWithinForegroundBoundary(cur, fgHwnd, expectedPid, out isFgRoot)) break;
                    if (isFgRoot || cur.Current.ControlType == ControlType.Document) break;
                    cur = TreeWalker.ControlViewWalker.GetParent(cur);
                }
                catch
                {
                    break;
                }
            }
            return false;
        }

        private static string GetRuntimeIdKey(AutomationElement el)
        {
            try
            {
                int[] rid = el.GetRuntimeId();
                if (rid == null || rid.Length == 0) return null;
                StringBuilder sb = new StringBuilder(rid.Length * 6);
                for (int i = 0; i < rid.Length; i++)
                {
                    if (i > 0) sb.Append(':');
                    sb.Append(rid[i]);
                }
                return sb.ToString();
            }
            catch
            {
                return null;
            }
        }

        private static bool RectIntersectsSelection(System.Windows.Rect hostRect, Rectangle selRect)
        {
            if (selRect.IsEmpty || selRect.Width <= 0 || selRect.Height <= 0) return false;
            if (hostRect.IsEmpty || double.IsNaN(hostRect.X) || hostRect.Width <= 0 || hostRect.Height <= 0) return false;
            return selRect.Left < hostRect.Right && selRect.Right > hostRect.Left
                && selRect.Top < hostRect.Bottom && selRect.Bottom > hostRect.Top;
        }

        private static bool SameAutomationElement(AutomationElement a, AutomationElement b)
        {
            if (a == null || b == null) return false;
            if (object.ReferenceEquals(a, b)) return true;
            string ka = GetRuntimeIdKey(a);
            string kb = GetRuntimeIdKey(b);
            return ka != null && kb != null && string.Equals(ka, kb, StringComparison.Ordinal);
        }

        private static bool FocusedHasNonEmptyTextSelection(AutomationElement focused)
        {
            try
            {
                if (focused == null || focused.Current.ControlType != ControlType.Edit) return false;
                object patObj;
                if (!focused.TryGetCurrentPattern(TextPattern.Pattern, out patObj)) return false;
                System.Windows.Automation.Text.TextPatternRange[] ranges = ((TextPattern)patObj).GetSelection();
                if (ranges == null || ranges.Length == 0) return false;
                // Hermes privacy bound: read at most 8 characters purely to verify selection is non-whitespace; never store.
                return !string.IsNullOrWhiteSpace(ranges[0].GetText(8));
            }
            catch
            {
                return false;
            }
        }

        private static string ResolveMatchedEditability(
            AutomationElement leaf,
            AutomationElement tpHost,
            AutomationElement focused,
            bool focusedBelongsToFg,
            Rectangle selectionRect)
        {
            // If the selection physically resides inside an editable focused control (e.g. drag released slightly outside an input box), preserve editable status.
            if (focusedBelongsToFg && focused != null)
            {
                try
                {
                    string focusedEd = ClassifyUiaElementEditability(focused);
                    if (focusedEd == "editable")
                    {
                        if (SameAutomationElement(focused, tpHost) ||
                            RectIntersectsSelection(focused.Current.BoundingRectangle, selectionRect) ||
                            (selectionRect.IsEmpty && FocusedHasNonEmptyTextSelection(focused)))
                        {
                            return "editable";
                        }
                    }
                }
                catch { }
            }

            if (leaf != null)
            {
                string leafEd = ClassifyUiaElementEditability(leaf);
                if (leafEd != "unknown") return leafEd;
            }
            if (tpHost != null && !SameAutomationElement(tpHost, leaf))
            {
                string hostEd = ClassifyUiaElementEditability(tpHost);
                if (hostEd != "unknown") return hostEd;
            }
            return "unknown";
        }

        private static bool TryInspectTextPatternAncestors(
            AutomationElement start,
            IntPtr fgHwnd,
            uint expectedPid,
            AutomationElement focused,
            bool focusedBelongsToFg,
            bool markTextPatternSupported,
            bool readFullText,
            HashSet<string> visitedPatterns,
            UiaInspectResult res,
            out bool hitPassword,
            out bool checkedAnyPattern)
        {
            hitPassword = false;
            checkedAnyPattern = false;
            AutomationElement cur = start;
            for (int depth = 0; depth <= MaxUiaAncestorDepth && cur != null; depth++)
            {
                try
                {
                    if (cur.Current.IsPassword)
                    {
                        hitPassword = true;
                        return false;
                    }
                    bool isFgRoot;
                    if (!IsWithinForegroundBoundary(cur, fgHwnd, expectedPid, out isFgRoot)) break;

                    object patObj;
                    if (cur.TryGetCurrentPattern(TextPattern.Pattern, out patObj))
                    {
                        checkedAnyPattern = true;
                        if (markTextPatternSupported)
                        {
                            res.TextPatternSupported = true;
                        }
                        string ridKey = GetRuntimeIdKey(cur);
                        bool alreadyChecked = ridKey != null && !visitedPatterns.Add(ridKey);
                        if (!alreadyChecked)
                        {
                            TextPattern tp = (TextPattern)patObj;
                            if (!readFullText)
                            {
                                System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                                if (ranges != null && ranges.Length > 0)
                                {
                                    // Hermes privacy bound: read at most 8 characters purely to verify selection is non-whitespace; never store.
                                    string sample = ranges[0].GetText(8);
                                    if (!string.IsNullOrWhiteSpace(sample))
                                    {
                                        Rectangle bounds = ExtractSelectionBounds(ranges[0]);
                                        res.HasSelection = true;
                                        res.Strategy = "uia";
                                        res.SelectionRect = bounds;
                                        res.Editability = ResolveMatchedEditability(start, cur, focused, focusedBelongsToFg, bounds);
                                        return true;
                                    }
                                }
                            }
                            else
                            {
                                string text = ReadTextFromPattern(tp);
                                if (!string.IsNullOrWhiteSpace(text))
                                {
                                    Rectangle bounds = Rectangle.Empty;
                                    try
                                    {
                                        System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                                        if (ranges != null && ranges.Length > 0) bounds = ExtractSelectionBounds(ranges[0]);
                                    }
                                    catch { }
                                    res.HasSelection = true;
                                    res.Text = text;
                                    res.Strategy = "uia";
                                    res.Editability = ResolveMatchedEditability(start, cur, focused, focusedBelongsToFg, bounds);
                                    return true;
                                }
                            }
                        }

                        // Once we have inspected the enclosing Document, avoid climbing into outer host chrome Panes.
                        if (cur.Current.ControlType == ControlType.Document) break;
                    }

                    if (isFgRoot) break;
                    cur = TreeWalker.ControlViewWalker.GetParent(cur);
                }
                catch
                {
                    break;
                }
            }
            return false;
        }

        private static UiaInspectResult InspectUiaCore(
            IntPtr fgHwnd,
            uint expectedPid,
            Point downPt,
            Point upPt,
            string trigger,
            bool allowDescendantScan,
            bool isTerminal,
            bool readFullText)
        {
            UiaInspectResult res = new UiaInspectResult();
            AutomationElement focused = null;
            AutomationElement atPoint = null;
            try { focused = AutomationElement.FocusedElement; } catch { }
            try { atPoint = AutomationElement.FromPoint(new System.Windows.Point(upPt.X, upPt.Y)); } catch { }

            // First check password protection across ALL candidates and ancestors before accepting any selection.
            if (IsElementOrAncestorPassword(focused, fgHwnd, expectedPid) ||
                IsElementOrAncestorPassword(atPoint, fgHwnd, expectedPid))
            {
                res.IsPassword = true;
                return res;
            }

            bool atPointBelongs = atPoint != null && ElementBelongsToForeground(atPoint, fgHwnd, expectedPid);
            bool focusedBelongs = focused != null && ElementBelongsToForeground(focused, fgHwnd, expectedPid);

            // Check atPoint before focused so read-only chat/document selections are not shadowed by an unrelated focused input box.
            AutomationElement[] candidates = new AutomationElement[]
            {
                atPointBelongs ? atPoint : null,
                focusedBelongs ? focused : null
            };
            HashSet<string> visitedPatterns = new HashSet<string>(StringComparer.Ordinal);
            bool atPointCheckedTextPattern = false;

            for (int i = 0; i < candidates.Length; i++)
            {
                AutomationElement el = candidates[i];
                if (el == null) continue;
                try
                {
                    if (!readFullText && (i == 0 || !atPointBelongs))
                    {
                        object valObj;
                        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out valObj))
                        {
                            ValuePattern vp = (ValuePattern)valObj;
                            string v = vp.Current.Value;
                            if (v != null && v.Length == 0 && !vp.Current.IsReadOnly)
                            {
                                res.HasEmptyValue = true;
                            }
                        }
                    }

                    bool hitPassword;
                    bool checkedAnyPattern;
                    bool markTpSupported = (i == 0 || !atPointBelongs);
                    if (TryInspectTextPatternAncestors(el, fgHwnd, expectedPid, focused, focusedBelongs, markTpSupported, readFullText, visitedPatterns, res, out hitPassword, out checkedAnyPattern))
                    {
                        return res;
                    }
                    if (hitPassword)
                    {
                        res.IsPassword = true;
                        return res;
                    }
                    if (i == 0 && checkedAnyPattern)
                    {
                        atPointCheckedTextPattern = true;
                    }
                }
                catch { }
            }

            if (res.Editability == "unknown")
            {
                if (atPointBelongs) res.Editability = ClassifyUiaElementEditability(atPoint);
                if (res.Editability == "unknown" && focusedBelongs) res.Editability = ClassifyUiaElementEditability(focused);
            }

            // Targeted bounded descendant scan for XAML Islands / WinUI hosts (e.g. Windows Terminal TermControl)
            // or multi-webview Electron apps where FromPoint hits an outer container instead of the inner TextPattern host.
            // Skip when atPoint already resolved and checked its own TextPattern host (avoiding stale selections in background tabs).
            if (allowDescendantScan && !res.HasSelection && (isTerminal || !atPointCheckedTextPattern))
            {
                InspectTextPatternDescendants(fgHwnd, expectedPid, downPt, upPt, trigger, isTerminal, readFullText, atPointBelongs ? atPoint : null, focusedBelongs ? focused : null, res);
            }
            return res;
        }

        private static string ReadTextFromPattern(TextPattern tp)
        {
            System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
            if (ranges == null || ranges.Length == 0) return "";
            StringBuilder sb = new StringBuilder();
            for (int r = 0; r < ranges.Length; r++)
            {
                string chunk = ranges[r].GetText(20000);
                if (!string.IsNullOrEmpty(chunk))
                {
                    if (sb.Length > 0) sb.Append("\n");
                    sb.Append(chunk);
                }
            }
            return sb.ToString();
        }

        private static bool RectContainsPoint(System.Windows.Rect rect, Point pt)
        {
            if (rect.IsEmpty || double.IsNaN(rect.X) || rect.Width <= 0 || rect.Height <= 0) return false;
            return pt.X >= rect.Left && pt.X <= rect.Right && pt.Y >= rect.Top && pt.Y <= rect.Bottom;
        }

        private static bool HasReadableText(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                if (char.IsLetterOrDigit(text[i])) return true;
            }
            return false;
        }

        private static string CleanTerminalText(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            string normalized = raw.Replace("\r\n", "\n").Replace('\r', '\n');
            string[] lines = normalized.Split('\n');
            StringBuilder sb = new StringBuilder(normalized.Length);
            for (int i = 0; i < lines.Length; i++)
            {
                string trimmed = lines[i].TrimEnd();
                if (i == 0) trimmed = trimmed.TrimStart();
                if (sb.Length > 0) sb.Append("\n");
                sb.Append(trimmed);
            }
            return sb.ToString().Trim();
        }

        private static System.Windows.Automation.Text.TextPatternRange BuildRangeFromPoints(TextPattern tp, Point downPt, Point upPt, string trigger)
        {
            try
            {
                if (string.Equals(trigger, "dblclick", StringComparison.Ordinal))
                {
                    System.Windows.Automation.Text.TextPatternRange ptRange = tp.RangeFromPoint(new System.Windows.Point(upPt.X, upPt.Y));
                    if (ptRange == null) return null;
                    ptRange.ExpandToEnclosingUnit(System.Windows.Automation.Text.TextUnit.Word);
                    return ptRange;
                }

                System.Windows.Automation.Text.TextPatternRange r1 = tp.RangeFromPoint(new System.Windows.Point(downPt.X, downPt.Y));
                System.Windows.Automation.Text.TextPatternRange r2 = tp.RangeFromPoint(new System.Windows.Point(upPt.X, upPt.Y));
                if (r1 == null || r2 == null) return null;

                int cmp = r1.CompareEndpoints(
                    System.Windows.Automation.Text.TextPatternRangeEndpoint.Start,
                    r2,
                    System.Windows.Automation.Text.TextPatternRangeEndpoint.Start);
                System.Windows.Automation.Text.TextPatternRange start = cmp <= 0 ? r1.Clone() : r2.Clone();
                System.Windows.Automation.Text.TextPatternRange end = cmp <= 0 ? r2.Clone() : r1.Clone();
                try { end.ExpandToEnclosingUnit(System.Windows.Automation.Text.TextUnit.Character); } catch { }
                start.MoveEndpointByRange(
                    System.Windows.Automation.Text.TextPatternRangeEndpoint.End,
                    end,
                    System.Windows.Automation.Text.TextPatternRangeEndpoint.End);
                return start;
            }
            catch
            {
                return null;
            }
        }

        private static List<AutomationElement> FindCandidateTextDescendants(IntPtr fgHwnd, bool isTerminal)
        {
            List<AutomationElement> list = new List<AutomationElement>();
            AutomationElement root = AutomationElement.FromHandle(fgHwnd);
            if (root == null) return list;

            if (isTerminal)
            {
                // Fast path (~5ms): query TermControl directly before falling back to broader TextPattern descendants.
                AutomationElementCollection terms = root.FindAll(
                    TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.ClassNameProperty, "TermControl"));
                if (terms != null && terms.Count > 0)
                {
                    int tLimit = Math.Min(terms.Count, 12);
                    for (int i = 0; i < tLimit; i++) list.Add(terms[i]);
                    return list;
                }
            }

            // Query non-leaf TextPattern hosts first in one UIA pass so multi-webview Electron/Chromium apps
            // are not truncated by hundreds of ControlType.Text leaves while still discovering WinUI/WPF custom hosts.
            Condition nonTextTpCond = new AndCondition(
                new PropertyCondition(AutomationElement.IsTextPatternAvailableProperty, true),
                new NotCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text)));
            AutomationElementCollection nonTextFound = root.FindAll(TreeScope.Descendants, nonTextTpCond);
            if (nonTextFound != null && nonTextFound.Count > 0)
            {
                List<AutomationElement> secondary = new List<AutomationElement>();
                int scanLimit = Math.Min(nonTextFound.Count, 64);
                for (int i = 0; i < scanLimit; i++)
                {
                    AutomationElement item = nonTextFound[i];
                    ControlType ct = null;
                    try { ct = item.Current.ControlType; } catch { }
                    if (ct == ControlType.Document || ct == ControlType.Edit || ct == ControlType.ComboBox)
                    {
                        list.Add(item);
                        if (list.Count >= 24) return list;
                    }
                    else if (secondary.Count < 24)
                    {
                        secondary.Add(item);
                    }
                }
                for (int i = 0; i < secondary.Count && list.Count < 24; i++)
                {
                    list.Add(secondary[i]);
                }
                if (list.Count > 0) return list;
            }

            AutomationElementCollection found = root.FindAll(
                TreeScope.Descendants,
                new PropertyCondition(AutomationElement.IsTextPatternAvailableProperty, true));
            if (found != null)
            {
                int limit = Math.Min(found.Count, 24);
                for (int i = 0; i < limit; i++) list.Add(found[i]);
            }
            return list;
        }

        private static void InspectTextPatternDescendants(
            IntPtr fgHwnd,
            uint expectedPid,
            Point downPt,
            Point upPt,
            string trigger,
            bool isTerminal,
            bool readFullText,
            AutomationElement atPoint,
            AutomationElement focused,
            UiaInspectResult res)
        {
            try
            {
                List<AutomationElement> found = FindCandidateTextDescendants(fgHwnd, isTerminal);
                if (found.Count == 0) return;

                Rectangle fallbackRect = Rectangle.Empty;
                string fallbackText = null;
                string fallbackEditability = "unknown";
                bool foundFallback = false;
                TextPattern pointTerminalPattern = null;

                for (int i = 0; i < found.Count; i++)
                {
                    AutomationElement el = found[i];
                    if (el == null) continue;
                    try
                    {
                        if (!ElementBelongsToForeground(el, fgHwnd, expectedPid)) continue;
                        bool hitPoint = RectContainsPoint(el.Current.BoundingRectangle, upPt);
                        if (IsElementOrAncestorPassword(el, fgHwnd, expectedPid))
                        {
                            if (hitPoint)
                            {
                                res.IsPassword = true;
                                res.HasSelection = false;
                                res.Text = null;
                                return;
                            }
                            continue;
                        }
                        object patObj;
                        if (!el.TryGetCurrentPattern(TextPattern.Pattern, out patObj)) continue;
                        TextPattern tp = (TextPattern)patObj;
                        if (hitPoint)
                        {
                            res.TextPatternSupported = true;
                        }
                        if (isTerminal && hitPoint && pointTerminalPattern == null)
                        {
                            pointTerminalPattern = tp;
                        }

                        if (!readFullText)
                        {
                            System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                            if (ranges == null || ranges.Length == 0) continue;
                            // Hermes privacy bound: read at most 8 characters purely to verify selection is non-whitespace; never store.
                            string sample = ranges[0].GetText(8);
                            if (string.IsNullOrWhiteSpace(sample)) continue;

                            Rectangle bounds = ExtractSelectionBounds(ranges[0]);
                            string ed = ResolveMatchedEditability(atPoint, el, focused, focused != null, bounds);
                            if (hitPoint)
                            {
                                res.HasSelection = true;
                                res.Strategy = "uia";
                                res.SelectionRect = bounds;
                                if (ed != "unknown") res.Editability = ed;
                                return;
                            }
                            if (!foundFallback)
                            {
                                foundFallback = true;
                                fallbackRect = bounds;
                                fallbackEditability = ed;
                            }
                        }
                        else
                        {
                            string text = ReadTextFromPattern(tp);
                            if (string.IsNullOrWhiteSpace(text)) continue;
                            string cleaned = isTerminal ? CleanTerminalText(text) : text;
                            if (string.IsNullOrEmpty(cleaned)) continue;

                            Rectangle bounds = Rectangle.Empty;
                            try
                            {
                                System.Windows.Automation.Text.TextPatternRange[] ranges = tp.GetSelection();
                                if (ranges != null && ranges.Length > 0) bounds = ExtractSelectionBounds(ranges[0]);
                            }
                            catch { }
                            string ed = ResolveMatchedEditability(atPoint, el, focused, focused != null, bounds);
                            if (hitPoint)
                            {
                                res.HasSelection = true;
                                res.Text = cleaned;
                                res.Strategy = "uia";
                                if (ed != "unknown") res.Editability = ed;
                                return;
                            }
                            if (!foundFallback)
                            {
                                foundFallback = true;
                                fallbackText = cleaned;
                                fallbackEditability = ed;
                            }
                        }
                    }
                    catch { }
                }

                // Terminal VT-mouse TUI fallback (e.g. Codex CLI / Claude Code / vim / tmux in Windows Terminal):
                // Evaluate the cursor-hit terminal pane BEFORE falling back to a stale selection in another split pane.
                if (isTerminal && pointTerminalPattern != null)
                {
                    System.Windows.Automation.Text.TextPatternRange r = BuildRangeFromPoints(pointTerminalPattern, downPt, upPt, trigger);
                    if (r != null)
                    {
                        if (!readFullText)
                        {
                            // Hermes privacy bound: read at most 48 characters purely to verify readable text; never store.
                            string sample = CleanTerminalText(r.GetText(48));
                            if (HasReadableText(sample))
                            {
                                res.HasSelection = true;
                                res.Strategy = "uia-terminal-point";
                                res.SelectionRect = ExtractSelectionBounds(r);
                                return;
                            }
                        }
                        else
                        {
                            string text = CleanTerminalText(r.GetText(4000));
                            if (HasReadableText(text))
                            {
                                res.HasSelection = true;
                                res.Text = text;
                                res.Strategy = "uia-terminal-point";
                                return;
                            }
                        }
                    }
                }

                if (foundFallback)
                {
                    res.HasSelection = true;
                    res.Strategy = "uia";
                    if (fallbackEditability != "unknown") res.Editability = fallbackEditability;
                    if (!readFullText)
                    {
                        res.SelectionRect = fallbackRect;
                    }
                    else
                    {
                        res.Text = fallbackText;
                    }
                }
            }
            catch { }
        }

        private static Rectangle ValidateSelectionRect(Rectangle rect, Point fallbackPt)
        {
            if (rect.Width <= 0 || rect.Height <= 0 || rect.Width > 1400 || rect.Height > 600)
            {
                return new Rectangle(fallbackPt.X, fallbackPt.Y, 4, 20);
            }
            int cx = rect.Left + rect.Width / 2;
            int cy = rect.Top + rect.Height / 2;
            // Reject wildly misplaced provider rects that are far from the mouse release point.
            if (Math.Abs(cx - fallbackPt.X) > 900 || Math.Abs(cy - fallbackPt.Y) > 500)
            {
                return new Rectangle(fallbackPt.X, fallbackPt.Y, 4, 20);
            }
            return rect;
        }

        private static string ClassifyUiaElementEditability(AutomationElement el)
        {
            try
            {
                ControlType ct = el.Current.ControlType;
                object valObj;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out valObj))
                {
                    ValuePattern vp = (ValuePattern)valObj;
                    return vp.Current.IsReadOnly ? "readonly" : "editable";
                }
                if (ct == ControlType.Edit)
                {
                    return el.Current.IsEnabled ? "editable" : "readonly";
                }
                if (ct == ControlType.Document)
                {
                    // Check if ValuePattern is absent: could be editable Word/contenteditable OR readonly webpage.
                    // Check LocalizedControlType or parent Edit.
                    string lct = (el.Current.LocalizedControlType ?? "").ToLowerInvariant();
                    if (lct.IndexOf("edit", StringComparison.Ordinal) >= 0 || lct.IndexOf("编辑", StringComparison.Ordinal) >= 0)
                        return "editable";
                    return "unknown";
                }
                if (ct == ControlType.Text || ct == ControlType.Hyperlink || ct == ControlType.ListItem)
                {
                    // Walk up up to 6 levels to see if this leaf sits inside an Edit or editable ValuePattern/Document control (e.g. role="combobox" or contenteditable).
                    AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(el);
                    for (int i = 0; i < 6 && parent != null; i++)
                    {
                        ControlType pct = parent.Current.ControlType;
                        if (pct == ControlType.Window) break;
                        if (pct == ControlType.Document)
                        {
                            object docVal;
                            if (parent.TryGetCurrentPattern(ValuePattern.Pattern, out docVal))
                            {
                                return ((ValuePattern)docVal).Current.IsReadOnly ? "readonly" : "editable";
                            }
                            string docLct = (parent.Current.LocalizedControlType ?? "").ToLowerInvariant();
                            if (docLct.IndexOf("edit", StringComparison.Ordinal) >= 0 || docLct.IndexOf("编辑", StringComparison.Ordinal) >= 0)
                            {
                                return "editable";
                            }
                            break;
                        }
                        if (pct == ControlType.Edit)
                        {
                            object pv;
                            if (parent.TryGetCurrentPattern(ValuePattern.Pattern, out pv))
                                return ((ValuePattern)pv).Current.IsReadOnly ? "readonly" : "editable";
                            return "editable";
                        }
                        object pVal;
                        if (parent.TryGetCurrentPattern(ValuePattern.Pattern, out pVal))
                        {
                            if (!((ValuePattern)pVal).Current.IsReadOnly) return "editable";
                        }
                        parent = TreeWalker.ControlViewWalker.GetParent(parent);
                    }
                    return "readonly";
                }
            }
            catch { }
            return "unknown";
        }

        private static bool IsValidFinitePositiveRect(System.Windows.Rect r)
        {
            return !r.IsEmpty &&
                   !double.IsNaN(r.X) && !double.IsInfinity(r.X) &&
                   !double.IsNaN(r.Y) && !double.IsInfinity(r.Y) &&
                   !double.IsNaN(r.Width) && !double.IsInfinity(r.Width) &&
                   !double.IsNaN(r.Height) && !double.IsInfinity(r.Height) &&
                   r.Width > 0 && r.Height > 0;
        }

        private static Rectangle ExtractVisibleSelectionBounds(System.Windows.Automation.Text.TextPatternRange range, IntPtr fgHwnd, Rectangle clipHost)
        {
            try
            {
                Rectangle fgBounds = Rectangle.Empty;
                NativeMethods.TryGetVisibleWindowBounds(fgHwnd, out fgBounds);
                Rectangle clipBounds = fgBounds;
                if (IsUsableRect(clipHost))
                {
                    if (IsUsableRect(fgBounds))
                    {
                        Rectangle inter = Rectangle.Intersect(clipHost, fgBounds);
                        if (IsUsableRect(inter)) clipBounds = inter;
                    }
                    else
                    {
                        clipBounds = clipHost;
                    }
                }
                System.Windows.Rect[] rects = range.GetBoundingRectangles();
                if (rects == null || rects.Length == 0) return Rectangle.Empty;

                bool hasClip = IsUsableRect(clipBounds);
                bool found = false;
                int matched = 0;
                double minX = 0, minY = 0, maxX = 0, maxY = 0;
                int scanLimit = Math.Min(rects.Length, 1024);
                for (int i = 0; i < scanLimit && matched < 12; i++)
                {
                    System.Windows.Rect r = rects[i];
                    if (!IsValidFinitePositiveRect(r))
                    {
                        continue;
                    }
                    if (hasClip)
                    {
                        if (r.Right <= clipBounds.Left || r.Left >= clipBounds.Right || r.Bottom <= clipBounds.Top || r.Top >= clipBounds.Bottom)
                        {
                            continue;
                        }
                    }
                    if (!found)
                    {
                        minX = r.Left;
                        minY = r.Top;
                        maxX = r.Right;
                        maxY = r.Bottom;
                        found = true;
                    }
                    else
                    {
                        if (r.Left < minX) minX = r.Left;
                        if (r.Top < minY) minY = r.Top;
                        if (r.Right > maxX) maxX = r.Right;
                        if (r.Bottom > maxY) maxY = r.Bottom;
                    }
                    matched++;
                }
                if (found)
                {
                    return new Rectangle(
                        (int)Math.Round(minX),
                        (int)Math.Round(minY),
                        Math.Max(4, (int)Math.Round(maxX - minX)),
                        Math.Max(14, (int)Math.Round(maxY - minY)));
                }
            }
            catch { }
            return ExtractSelectionBounds(range);
        }

        private static Rectangle ExtractSelectionBounds(System.Windows.Automation.Text.TextPatternRange range)
        {
            try
            {
                System.Windows.Rect[] rects = range.GetBoundingRectangles();
                if (rects == null || rects.Length == 0) return Rectangle.Empty;
                System.Windows.Rect first = rects[0];
                if (!IsValidFinitePositiveRect(first))
                    return Rectangle.Empty;
                double minX = first.Left, minY = first.Top, maxX = first.Right, maxY = first.Bottom;
                for (int i = 1; i < rects.Length && i < 12; i++)
                {
                    System.Windows.Rect r = rects[i];
                    if (!IsValidFinitePositiveRect(r)) continue;
                    if (r.Left < minX) minX = r.Left;
                    if (r.Top < minY) minY = r.Top;
                    if (r.Right > maxX) maxX = r.Right;
                    if (r.Bottom > maxY) maxY = r.Bottom;
                }
                return new Rectangle((int)Math.Round(minX), (int)Math.Round(minY), Math.Max(4, (int)Math.Round(maxX - minX)), Math.Max(14, (int)Math.Round(maxY - minY)));
            }
            catch
            {
                return Rectangle.Empty;
            }
        }
    }
}

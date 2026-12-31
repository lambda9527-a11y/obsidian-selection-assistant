using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace SelectionHelper
{
    internal sealed class HelperHost : ApplicationContext
    {
        private readonly int _parentPid;
        private readonly uint _obsidianPid;
        private readonly HelperConfig _config = new HelperConfig();
        private readonly SelectionEngine _engine = new SelectionEngine();
        private readonly TtsEngine _tts = new TtsEngine();
        private readonly ActionPillForm _pill;
        private readonly ResultCardForm _card;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly object _emitLock = new object();
        private readonly Queue<string> _emitQueue = new Queue<string>();
        private readonly AutoResetEvent _emitSignal = new AutoResetEvent(false);
        private Thread _emitThread;
        private volatile bool _emitStopping;
        private readonly object _probeLock = new object();
        private readonly Dictionary<string, PendingObsidianProbe> _pendingObsidianProbes = new Dictionary<string, PendingObsidianProbe>();
        private readonly Dictionary<string, PendingContentRectProbe> _pendingContentRectProbes = new Dictionary<string, PendingContentRectProbe>();
        private readonly Dictionary<string, PendingObsidianRegionsProbe> _pendingRegionsProbes = new Dictionary<string, PendingObsidianRegionsProbe>();

        private sealed class PendingDeltaBatch
        {
            public string Token;
            public StringBuilder Text;
        }
        private readonly object _deltaLock = new object();
        private readonly Queue<PendingDeltaBatch> _pendingDeltaBatches = new Queue<PendingDeltaBatch>();
        private PendingDeltaBatch _coalescingTailBatch;

        private readonly SynchronizationContext _uiCtx;
        private readonly System.Windows.Forms.Timer _watchdogTimer;
        private readonly System.Windows.Forms.Timer _gestureTimer;
        private readonly System.Windows.Forms.Timer _focusMonitorTimer;

        private IntPtr _mouseHook = IntPtr.Zero;
        private IntPtr _kbdHook = IntPtr.Zero;
        private NativeMethods.LowLevelProc _mouseProc;
        private NativeMethods.LowLevelProc _kbdProc;

        // Lightweight mouse gesture state (updated on hook thread, consumed on UI thread).
        private bool _lButtonDown;
        private Point _downPoint;
        private uint _downTick;
        private bool _downWasIBeam;
        private bool _downInOwnOverlay;
        private IntPtr _downFgHwnd = IntPtr.Zero;
        private Rectangle _downFgRect = Rectangle.Empty;
        private uint _lastUpTick;
        private Point _lastUpPoint;
        private int _clickCount;
        private bool _swallowingAltRightClick;
        private uint _lastHotkeyTick;
        private volatile bool _physLCtrl, _physRCtrl, _physGenericCtrl;
        private volatile bool _physLAlt, _physRAlt, _physGenericAlt;
        private volatile bool _physLShift, _physRShift, _physGenericShift;
        private volatile bool _physLWin, _physRWin;
        private bool _physADown;
        private uint _physLCtrlTick, _physRCtrlTick, _physGenericCtrlTick;
        private uint _physLAltTick, _physRAltTick, _physGenericAltTick;
        private uint _physLShiftTick, _physRShiftTick, _physGenericShiftTick;
        private uint _physLWinTick, _physRWinTick;
        private uint _lastObsidianProbeTick;
        private int _selectAllSeq;
        private volatile bool _fgBlacklistedOrLocked;
        private IntPtr _lastCheckedFgHwnd = IntPtr.Zero;
        private uint _cancelFocusGraceUntilTick;
        private int _folderPickerInFlight;
        private string _copyInFlightToken = "";
        private string _draggedCardToken = "";
        private Rectangle _draggedCardAnchor = Rectangle.Empty;

        private PendingGesture _queuedGesture;
        private IntPtr _overlaySourceHwnd = IntPtr.Zero;
        private bool _previewMode;
        private bool _hotkeyPaused;
        private bool _captureActive;
        private CaptureOverlayForm _captureOverlay;
        private FrozenDesktopSnapshot _activeSnapshot;
        private PillRestoreSnapshot _preCapturePillSnapshot;
        private ScreenshotSession _screenshotSession;
        private List<string> _ocrLanguages = new List<string>();
        private bool _ocrAvailable;
        private bool _shuttingDown;
        private readonly HashSet<long> _floatingCardHwnds = new HashSet<long>();
        private bool _floatingHotkeyLatched;
        private readonly uint _fmtExcludeMonitor;
        private readonly uint _fmtViewerIgnore;
        private readonly uint _fmtHtml;
        private readonly uint _fmtRtf;

        private sealed class ScreenshotSession : IDisposable
        {
            public string TokenId;
            public Rectangle AnchorRect;
            public Bitmap SourceBitmap;
            public string Engine; // "local_ocr" | "vision_llm"
            public string OcrText;
            public bool BlacklistedForVision;
            public int Width;
            public int Height;
            public int Generation;
            public volatile bool Disposed;

            public void Dispose()
            {
                Disposed = true;
                HelperUtils.SafeDispose(ref SourceBitmap);
            }
        }

        private sealed class PendingContentRectProbe
        {
            public ManualResetEventSlim Done = new ManualResetEventSlim(false);
            public bool Ok;
            public int ClientX;
            public int ClientY;
            public int Width;
            public int Height;
        }

        private sealed class PendingObsidianRegionsProbe
        {
            public ManualResetEventSlim Done = new ManualResetEventSlim(false);
            public List<Rectangle> ClientRegions = new List<Rectangle>();
        }

        private sealed class PendingGesture
        {
            public Point DownPt;
            public Point UpPt;
            public bool HadIBeam;
            public bool WindowMovedOrResized;
            public IntPtr DownFgHwnd;
            public Rectangle DownFgRect;
            public string Trigger; // drag | dblclick | select_all
            public int SelectAllSeq;
        }

        private sealed class PendingObsidianProbe
        {
            public string ProbeId;
            public IntPtr Hwnd;
            public uint Pid;
            public string Trigger;
            public Point UpPt;
            public int SelectAllSeq;
            public bool IsFloatingCard;
            public DateTime CreatedUtc;
        }

        public HelperHost(int parentPid, uint obsidianPid)
        {
            _parentPid = parentPid;
            _obsidianPid = obsidianPid;
            _json.MaxJsonLength = 16 * 1024 * 1024;

            // Create hidden dummy control to establish WindowsFormsSynchronizationContext cleanly.
            _pill = new ActionPillForm(_config.Theme);
            _card = new ResultCardForm(_config.Theme);
            _card.SetLanguages(_config.Languages);
            // Force handle creation on STA thread.
            HelperUtils.ForceHandleCreated(_pill);
            HelperUtils.ForceHandleCreated(_card);
            _uiCtx = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            _fmtExcludeMonitor = NativeMethods.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
            _fmtViewerIgnore = NativeMethods.RegisterClipboardFormat("ClipboardViewerIgnore");
            _fmtHtml = NativeMethods.RegisterClipboardFormat("HTML Format");
            _fmtRtf = NativeMethods.RegisterClipboardFormat("Rich Text Format");

            WireOverlayEvents();
            _tts.StateChanged += OnTtsStateChanged;
            _tts.SherpaStatusChanged += OnSherpaStatusChanged;

            _gestureTimer = new System.Windows.Forms.Timer();
            _gestureTimer.Tick += OnGestureTimerTick;

            _focusMonitorTimer = new System.Windows.Forms.Timer();
            _focusMonitorTimer.Interval = 220;
            _focusMonitorTimer.Tick += OnFocusMonitorTick;
            _focusMonitorTimer.Start();

            _watchdogTimer = new System.Windows.Forms.Timer();
            _watchdogTimer.Interval = 1500;
            _watchdogTimer.Tick += OnWatchdogTick;
            _watchdogTimer.Start();

            StartStdoutWriter();
            InstallHooks();
            StartStdinReader();
            EmitReady();
        }

        private void WireOverlayEvents()
        {
            _pill.TranslateClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "translate");
            };
            _pill.ExplainClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "explain");
            };
            _pill.SummaryClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "summary");
            };
            _pill.OptimizePromptClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "optimize_prompt");
            };
            _pill.SpeakClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "speak");
            };
            _pill.StopSpeakClicked += delegate
            {
                _tts.Stop();
            };
            _pill.CopyClicked += delegate(string tokenId)
            {
                HandlePillAction(tokenId, "copy");
            };
            _pill.ScreenshotClicked += delegate(string tokenId)
            {
                StartScreenshotCapture(false);
            };
            _pill.ScreenshotTranslateClicked += delegate(string tokenId)
            {
                StartScreenshotCapture(true);
            };
            _pill.CopyAutoClosed += delegate
            {
                if (!_card.Visible && !_captureActive)
                {
                    _overlaySourceHwnd = IntPtr.Zero;
                }
            };

            _card.RetranslateRequested += delegate(string tokenId, string targetCode)
            {
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "retranslate_requested";
                msg["token"] = tokenId;
                msg["targetLanguage"] = targetCode;
                Emit(msg);
            };
            _card.ReplaceRequested += delegate(string tokenId, string text)
            {
                HandleReplaceRequest(tokenId, text);
            };
            _card.SwitchEngineRequested += delegate(string tokenId, string targetEngine)
            {
                HandleSwitchScreenshotEngine(tokenId, targetEngine);
            };
            _card.RetryRequested += delegate(string tokenId)
            {
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "retry_requested";
                msg["token"] = tokenId;
                Emit(msg);
            };
            _card.OpenSettingsRequested += delegate(string tab)
            {
                _previewMode = false;
                _tts.Stop();
                DisposeScreenshotSession();
                _engine.InvalidateActiveToken();
                _overlaySourceHwnd = IntPtr.Zero;
                TryBringObsidianToForeground();
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "open_settings";
                msg["tab"] = string.IsNullOrEmpty(tab) ? "translation" : tab;
                Emit(msg);
            };
            _card.SpeakSourceRequested += delegate(string text)
            {
                _tts.Speak(text, _config.TtsVoice, _config.TtsRate, _config.TtsVolume, "source");
            };
            _card.SpeakTranslationRequested += delegate(string text)
            {
                _tts.Speak(text, _config.TtsVoice, _config.TtsRate, _config.TtsVolume, "translation");
            };
            _card.StopSpeakRequested += delegate
            {
                _tts.Stop();
            };
            _card.CloseRequested += delegate(string tokenId)
            {
                _previewMode = false;
                if (_pill.Visible && string.Equals(_pill.ActiveTokenId, "preview", StringComparison.Ordinal))
                {
                    _pill.Hide();
                }
                _tts.Stop();
                DisposeScreenshotSession();
                _engine.InvalidateActiveToken();
                _overlaySourceHwnd = IntPtr.Zero;
                if (!string.IsNullOrEmpty(tokenId) &&
                    !string.Equals(tokenId, "preview", StringComparison.Ordinal) &&
                    !tokenId.StartsWith("ocr-", StringComparison.Ordinal))
                {
                    EmitCancelTranslation(tokenId, null);
                }
            };
            _card.PinToFloatingRequested += delegate(string tokenId, string src, string trans, string tgt, string mode, bool isComplete, bool isTruncated)
            {
                _previewMode = false;
                _tts.Stop();
                DisposeScreenshotSession();
                _engine.InvalidateActiveToken();
                _overlaySourceHwnd = IntPtr.Zero;
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "pin_to_floating_card";
                msg["token"] = tokenId ?? "";
                msg["sourceText"] = src ?? "";
                msg["translatedText"] = trans ?? "";
                msg["targetLanguage"] = tgt ?? "";
                msg["mode"] = string.IsNullOrEmpty(mode) ? "translate" : mode;
                msg["isComplete"] = isComplete;
                msg["isTruncated"] = isTruncated;
                Emit(msg);
            };
            _card.FontScaleChanged += delegate(int nextFontScale)
            {
                _config.TranslationFontScale = ScaleBounds.ClampFont(nextFontScale);
                PositionPreviewPillRelativeToCard();
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "ui_prefs_changed";
                msg["translationFontScale"] = _config.TranslationFontScale;
                Emit(msg);
            };
        }

        private void InstallHooks()
        {
            SyncInitialPhysicalModifiers();
            _mouseProc = LowLevelMouseCallback;
            _kbdProc = LowLevelKeyboardCallback;
            IntPtr hMod = NativeMethods.GetModuleHandle(null);
            _mouseHook = NativeMethods.SetWindowsHookEx(NativeMethods.WH_MOUSE_LL, _mouseProc, hMod, 0);
            _kbdHook = NativeMethods.SetWindowsHookEx(NativeMethods.WH_KEYBOARD_LL, _kbdProc, hMod, 0);
        }

        private void SyncInitialPhysicalModifiers()
        {
            uint nowTick = unchecked((uint)Environment.TickCount);
            _physLCtrl = NativeMethods.IsKeyDown(NativeMethods.VK_LCONTROL);
            _physRCtrl = NativeMethods.IsKeyDown(NativeMethods.VK_RCONTROL);
            _physGenericCtrl = false;
            _physLAlt = NativeMethods.IsKeyDown(NativeMethods.VK_LMENU);
            _physRAlt = NativeMethods.IsKeyDown(NativeMethods.VK_RMENU);
            _physGenericAlt = false;
            _physLShift = NativeMethods.IsKeyDown(NativeMethods.VK_LSHIFT);
            _physRShift = NativeMethods.IsKeyDown(NativeMethods.VK_RSHIFT);
            _physGenericShift = false;
            _physLWin = NativeMethods.IsKeyDown(NativeMethods.VK_LWIN);
            _physRWin = NativeMethods.IsKeyDown(NativeMethods.VK_RWIN);
            _physLCtrlTick = nowTick;
            _physRCtrlTick = nowTick;
            _physGenericCtrlTick = nowTick;
            _physLAltTick = nowTick;
            _physRAltTick = nowTick;
            _physGenericAltTick = nowTick;
            _physLShiftTick = nowTick;
            _physRShiftTick = nowTick;
            _physGenericShiftTick = nowTick;
            _physLWinTick = nowTick;
            _physRWinTick = nowTick;
        }

        private void ResetPhysicalModifiers()
        {
            _physLCtrl = false;
            _physRCtrl = false;
            _physGenericCtrl = false;
            _physLAlt = false;
            _physRAlt = false;
            _physGenericAlt = false;
            _physLShift = false;
            _physRShift = false;
            _physGenericShift = false;
            _physLWin = false;
            _physRWin = false;
            _physADown = false;
            _floatingHotkeyLatched = false;
        }

        private void UpdatePhysicalModifier(uint vk, bool isUp, uint nowTick)
        {
            bool down = !isUp;
            switch (vk)
            {
                case NativeMethods.VK_LCONTROL:
                    _physLCtrl = down;
                    if (down) _physLCtrlTick = nowTick;
                    else _physGenericCtrl = false;
                    break;
                case NativeMethods.VK_RCONTROL:
                    _physRCtrl = down;
                    if (down) _physRCtrlTick = nowTick;
                    else _physGenericCtrl = false;
                    break;
                case NativeMethods.VK_CONTROL:
                    _physGenericCtrl = down;
                    if (down) _physGenericCtrlTick = nowTick;
                    else { _physLCtrl = false; _physRCtrl = false; }
                    break;
                case NativeMethods.VK_LMENU:
                    _physLAlt = down;
                    if (down) _physLAltTick = nowTick;
                    else _physGenericAlt = false;
                    break;
                case NativeMethods.VK_RMENU:
                    _physRAlt = down;
                    if (down) _physRAltTick = nowTick;
                    else _physGenericAlt = false;
                    break;
                case NativeMethods.VK_MENU:
                    _physGenericAlt = down;
                    if (down) _physGenericAltTick = nowTick;
                    else { _physLAlt = false; _physRAlt = false; }
                    break;
                case NativeMethods.VK_LSHIFT:
                    _physLShift = down;
                    if (down) _physLShiftTick = nowTick;
                    else _physGenericShift = false;
                    break;
                case NativeMethods.VK_RSHIFT:
                    _physRShift = down;
                    if (down) _physRShiftTick = nowTick;
                    else _physGenericShift = false;
                    break;
                case NativeMethods.VK_SHIFT:
                    _physGenericShift = down;
                    if (down) _physGenericShiftTick = nowTick;
                    else { _physLShift = false; _physRShift = false; }
                    break;
                case NativeMethods.VK_LWIN:
                    _physLWin = down;
                    if (down) _physLWinTick = nowTick;
                    break;
                case NativeMethods.VK_RWIN:
                    _physRWin = down;
                    if (down) _physRWinTick = nowTick;
                    break;
            }
        }

        private void ResolvePhysicalHookModifiers(uint nowTick, out bool ctrl, out bool alt, out bool shift, out bool win)
        {
            const uint graceMs = 250u;
            const uint genericMaxHoldMs = 500u;

            if (_physLCtrl && unchecked(nowTick - _physLCtrlTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_LCONTROL)) _physLCtrl = false;
            if (_physRCtrl && unchecked(nowTick - _physRCtrlTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_RCONTROL)) _physRCtrl = false;
            if (_physLAlt && unchecked(nowTick - _physLAltTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_LMENU)) _physLAlt = false;
            if (_physRAlt && unchecked(nowTick - _physRAltTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_RMENU)) _physRAlt = false;
            if (_physLShift && unchecked(nowTick - _physLShiftTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_LSHIFT)) _physLShift = false;
            if (_physRShift && unchecked(nowTick - _physRShiftTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_RSHIFT)) _physRShift = false;
            if (_physLWin && unchecked(nowTick - _physLWinTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_LWIN)) _physLWin = false;
            if (_physRWin && unchecked(nowTick - _physRWinTick) >= graceMs && !NativeMethods.IsKeyDown(NativeMethods.VK_RWIN)) _physRWin = false;

            if (_physGenericCtrl && unchecked(nowTick - _physGenericCtrlTick) >= graceMs)
            {
                if (!NativeMethods.IsPhysicalCtrlDown() &&
                    (!NativeMethods.IsKeyDown(NativeMethods.VK_CONTROL) || unchecked(nowTick - _physGenericCtrlTick) >= genericMaxHoldMs))
                {
                    _physGenericCtrl = false;
                }
            }
            if (_physGenericAlt && unchecked(nowTick - _physGenericAltTick) >= graceMs)
            {
                if (!NativeMethods.IsPhysicalAltDown() &&
                    (!NativeMethods.IsKeyDown(NativeMethods.VK_MENU) || unchecked(nowTick - _physGenericAltTick) >= genericMaxHoldMs))
                {
                    _physGenericAlt = false;
                }
            }
            if (_physGenericShift && unchecked(nowTick - _physGenericShiftTick) >= graceMs)
            {
                if (!NativeMethods.IsPhysicalShiftDown() &&
                    (!NativeMethods.IsKeyDown(NativeMethods.VK_SHIFT) || unchecked(nowTick - _physGenericShiftTick) >= genericMaxHoldMs))
                {
                    _physGenericShift = false;
                }
            }

            ctrl = _physLCtrl || _physRCtrl || _physGenericCtrl;
            alt = _physLAlt || _physRAlt || _physGenericAlt;
            shift = _physLShift || _physRShift || _physGenericShift;
            win = _physLWin || _physRWin;
        }

        private static bool IsValidGlobalHotkey(bool ctrl, bool alt, bool shift, bool win, int vk)
        {
            if (vk <= 0 || vk == NativeMethods.VK_ESCAPE) return false;
            bool isStandalone = (vk == 0x2C) || (vk == 0x13) || (vk >= 0x70 && vk <= 0x87);
            if (!isStandalone && !ctrl && !alt && !shift && !win) return false;
            if (!isStandalone && shift && !ctrl && !alt && !win) return false;
            return true;
        }

        private bool IsOwnedObsidianWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !NativeMethods.IsWindow(hwnd)) return false;
            uint pid;
            string procName = NativeMethods.GetProcessNameForWindow(hwnd, out pid);
            if (pid == 0) return false;
            if (_parentPid > 0 && pid == (uint)_parentPid) return true;
            return HelperUtils.IsObsidianProcess(pid, _obsidianPid, procName);
        }

        private bool IsFloatingCardHwnd(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || _floatingCardHwnds.Count == 0) return false;
            if (_floatingCardHwnds.Contains(hwnd.ToInt64())) return true;
            IntPtr root = NativeMethods.GetAncestor(hwnd, NativeMethods.GA_ROOT);
            return root != IntPtr.Zero && _floatingCardHwnds.Contains(root.ToInt64());
        }

        private long ResolveFloatingCardRootAtPoint(Point pt)
        {
            if (_floatingCardHwnds.Count == 0) return 0;
            NativeMethods.POINT npt = new NativeMethods.POINT { X = pt.X, Y = pt.Y };
            IntPtr hitHwnd = NativeMethods.WindowFromPoint(npt);
            if (hitHwnd == IntPtr.Zero) return 0;
            IntPtr rootHwnd = NativeMethods.GetAncestor(hitHwnd, NativeMethods.GA_ROOT);
            long rootVal = rootHwnd != IntPtr.Zero ? rootHwnd.ToInt64() : 0;
            return (rootVal != 0 && _floatingCardHwnds.Contains(rootVal)) ? rootVal : 0;
        }

        private bool IsFloatingLatchReleaseKey(uint vk)
        {
            if (_config.FloatingHotkeyVk > 0 && vk == (uint)_config.FloatingHotkeyVk) return true;
            if (_config.FloatingHotkeyAlt && (vk == NativeMethods.VK_MENU || vk == NativeMethods.VK_LMENU || vk == NativeMethods.VK_RMENU)) return true;
            if (_config.FloatingHotkeyCtrl && (vk == NativeMethods.VK_CONTROL || vk == NativeMethods.VK_LCONTROL || vk == NativeMethods.VK_RCONTROL)) return true;
            if (_config.FloatingHotkeyShift && (vk == NativeMethods.VK_SHIFT || vk == NativeMethods.VK_LSHIFT || vk == NativeMethods.VK_RSHIFT)) return true;
            if (_config.FloatingHotkeyWin && (vk == NativeMethods.VK_LWIN || vk == NativeMethods.VK_RWIN)) return true;
            return false;
        }

        private bool IsOwnOverlayPoint(Point pt)
        {
            if (_pill.Visible && _pill.Bounds.Contains(pt)) return true;
            if (_pill.IsPointInHoverPopup(pt)) return true;
            if (_card.Visible && _card.Bounds.Contains(pt)) return true;
            if (_card.IsPointInSpeakMenu(pt)) return true;
            NativeMethods.POINT npt = new NativeMethods.POINT { X = pt.X, Y = pt.Y };
            IntPtr hit = NativeMethods.WindowFromPoint(npt);
            if (hit == IntPtr.Zero) return false;
            IntPtr root = NativeMethods.GetAncestor(hit, NativeMethods.GA_ROOT);
            IntPtr hoverHwnd = _pill.HoverPopupHandle;
            IntPtr menuHwnd = _card.SpeakMenuHandle;
            return root == _pill.Handle || root == _card.Handle ||
                   (hoverHwnd != IntPtr.Zero && (root == hoverHwnd || hit == hoverHwnd)) ||
                   (menuHwnd != IntPtr.Zero && (root == menuHwnd || hit == menuHwnd)) ||
                   hit == _pill.Handle || hit == _card.Handle;
        }

        private IntPtr LowLevelMouseCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && !_shuttingDown)
            {
                int msg = wParam.ToInt32();

                // Always unwind paired Alt+Right-Click suppression on WM_RBUTTONUP even if capture started mid-click.
                if (msg == NativeMethods.WM_RBUTTONUP && _swallowingAltRightClick)
                {
                    _swallowingAltRightClick = false;
                    return new IntPtr(1);
                }

                if (_captureActive)
                {
                    return NativeMethods.CallNextHookEx(_mouseHook, nCode, wParam, lParam);
                }

                // Paired interception for Alt + Right-Click to open compact screenshot toolbar over videos without triggering player menus.
                if (msg == NativeMethods.WM_RBUTTONDOWN && _config.Enabled && _config.AltRightClickToolbarEnabled && !_previewMode && !_fgBlacklistedOrLocked)
                {
                    bool altDown = NativeMethods.IsPhysicalAltDown();
                    bool ctrlDown = NativeMethods.IsPhysicalCtrlDown();
                    bool shiftDown = NativeMethods.IsPhysicalShiftDown();
                    bool winDown = NativeMethods.IsPhysicalWinDown();
                    if (altDown && !ctrlDown && !shiftDown && !winDown)
                    {
                        NativeMethods.MSLLHOOKSTRUCT hsAlt = (NativeMethods.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(NativeMethods.MSLLHOOKSTRUCT));
                        Point ptAlt = new Point(hsAlt.pt.X, hsAlt.pt.Y);
                        _swallowingAltRightClick = true;
                        NativeMethods.SuppressAltMenuActivation();
                        _uiCtx.Post(delegate { ShowContextlessToolbarAt(ptAlt, "alt_right_click"); }, null);
                        return new IntPtr(1);
                    }
                }

                if (msg == NativeMethods.WM_LBUTTONDOWN ||
                    msg == NativeMethods.WM_LBUTTONUP ||
                    msg == NativeMethods.WM_RBUTTONDOWN ||
                    msg == NativeMethods.WM_MBUTTONDOWN ||
                    msg == NativeMethods.WM_MOUSEWHEEL ||
                    msg == NativeMethods.WM_MOUSEHWHEEL)
                {
                    NativeMethods.MSLLHOOKSTRUCT hs = (NativeMethods.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(NativeMethods.MSLLHOOKSTRUCT));
                    Point pt = new Point(hs.pt.X, hs.pt.Y);
                    uint now = unchecked((uint)Environment.TickCount);
                    bool isIBeam = (msg == NativeMethods.WM_LBUTTONDOWN || msg == NativeMethods.WM_LBUTTONUP) && NativeMethods.IsIBeamCursor();
                    _uiCtx.Post(delegate { HandleMouseEventOnUi(msg, pt, now, isIBeam); }, null);
                }
            }
            return NativeMethods.CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private IntPtr LowLevelKeyboardCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && !_shuttingDown)
            {
                int msg = wParam.ToInt32();
                if (msg == NativeMethods.WM_KEYDOWN ||
                    msg == NativeMethods.WM_SYSKEYDOWN ||
                    msg == NativeMethods.WM_KEYUP ||
                    msg == NativeMethods.WM_SYSKEYUP)
                {
                    NativeMethods.KBDLLHOOKSTRUCT ks = (NativeMethods.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(NativeMethods.KBDLLHOOKSTRUCT));
                    // Ignore lower-IL injections and our own synthetic SendCtrlShortcut input while still supporting RDP/remote/OSK keyboards.
                    if ((ks.flags & NativeMethods.LLKHF_LOWER_IL_INJECTED) != 0 ||
                        ks.dwExtraInfo == NativeMethods.HelperSyntheticExtraInfo)
                    {
                        return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
                    }

                    uint nowTick = unchecked((uint)Environment.TickCount);
                    bool isUp = (msg == NativeMethods.WM_KEYUP || msg == NativeMethods.WM_SYSKEYUP || (ks.flags & NativeMethods.LLKHF_UP) != 0);
                    UpdatePhysicalModifier(ks.vkCode, isUp, nowTick);
                    bool isRepeatA = false;
                    if (ks.vkCode == NativeMethods.VK_A)
                    {
                        if (isUp) _physADown = false;
                        else { isRepeatA = _physADown; _physADown = true; }
                    }

                    if (isUp)
                    {
                        if (_floatingHotkeyLatched && IsFloatingLatchReleaseKey(ks.vkCode))
                        {
                            _floatingHotkeyLatched = false;
                        }
                        return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
                    }

                    if (!isUp && (msg == NativeMethods.WM_KEYDOWN || msg == NativeMethods.WM_SYSKEYDOWN))
                    {
                        if (_captureActive)
                        {
                            if (ks.vkCode == NativeMethods.VK_ESCAPE || ks.vkCode == NativeMethods.VK_RETURN)
                            {
                                uint vk = ks.vkCode;
                                _uiCtx.Post(delegate
                                {
                                    if (_captureOverlay != null && !_captureOverlay.IsDisposed)
                                    {
                                        _captureOverlay.HandleExternalKey(vk);
                                    }
                                }, null);
                                return new IntPtr(1);
                            }
                            return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
                        }

                        if (_config.Enabled &&
                            _config.FloatingHotkeyEnabled &&
                            !_hotkeyPaused &&
                            !_previewMode &&
                            _config.FloatingHotkeyVk > 0 &&
                            ks.vkCode == (uint)_config.FloatingHotkeyVk &&
                            IsValidGlobalHotkey(
                                _config.FloatingHotkeyCtrl,
                                _config.FloatingHotkeyAlt,
                                _config.FloatingHotkeyShift,
                                _config.FloatingHotkeyWin,
                                _config.FloatingHotkeyVk))
                        {
                            bool fCtrl, fAlt, fShift, fWin;
                            ResolvePhysicalHookModifiers(nowTick, out fCtrl, out fAlt, out fShift, out fWin);
                            if (fCtrl == _config.FloatingHotkeyCtrl &&
                                fAlt == _config.FloatingHotkeyAlt &&
                                fShift == _config.FloatingHotkeyShift &&
                                fWin == _config.FloatingHotkeyWin)
                            {
                                if (_floatingHotkeyLatched)
                                {
                                    return new IntPtr(1);
                                }
                                IntPtr curFg = NativeMethods.GetForegroundWindow();
                                bool fgIsCard = IsFloatingCardHwnd(curFg);
                                if (!fgIsCard)
                                {
                                    if (_fgBlacklistedOrLocked)
                                    {
                                        return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
                                    }
                                    string fgProc = NativeMethods.GetProcessNameForWindow(curFg);
                                    if (!string.IsNullOrEmpty(fgProc) &&
                                        (_config.Blacklist.Contains(fgProc) || _config.FloatingBypassProcesses.Contains(fgProc)))
                                    {
                                        return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
                                    }
                                }

                                _floatingHotkeyLatched = true;
                                if (_config.FloatingHotkeyAlt)
                                {
                                    NativeMethods.SuppressAltMenuActivation();
                                }
                                IntPtr capturedFg = curFg;
                                uint capturedTick = nowTick;
                                _uiCtx.Post(delegate { EmitFloatingHotkeyFired(capturedFg, capturedTick); }, null);
                                return new IntPtr(1);
                            }
                        }

                        if (_floatingCardHwnds.Count > 0)
                        {
                            bool isPlus = (ks.vkCode == NativeMethods.VK_OEM_PLUS || ks.vkCode == NativeMethods.VK_ADD);
                            bool isMinus = (ks.vkCode == NativeMethods.VK_OEM_MINUS || ks.vkCode == NativeMethods.VK_SUBTRACT);
                            bool isZero = (ks.vkCode == NativeMethods.VK_0 || ks.vkCode == NativeMethods.VK_NUMPAD0);
                            if (isPlus || isMinus || isZero)
                            {
                                bool zCtrl, zAlt, zShift, zWin;
                                ResolvePhysicalHookModifiers(nowTick, out zCtrl, out zAlt, out zShift, out zWin);
                                if (zCtrl && !zAlt && !zWin && !(isZero && zShift))
                                {
                                    long cardHwnd = ResolveFloatingCardRootAtPoint(Cursor.Position);
                                    if (cardHwnd != 0)
                                    {
                                        int zoomDelta = isPlus ? 10 : (isMinus ? -10 : 0);
                                        _uiCtx.Post(delegate { EmitFloatingCardZoom(cardHwnd, zoomDelta); }, null);
                                        return new IntPtr(1);
                                    }
                                }
                            }
                        }

                        if (ks.vkCode == NativeMethods.VK_ESCAPE)
                        {
                            _uiCtx.Post(delegate
                            {
                                _gestureTimer.Stop();
                                _queuedGesture = null;
                                DismissAll("esc-key");
                            }, null);
                        }
                        else if (_config.Enabled && !_hotkeyPaused && !_previewMode && !_fgBlacklistedOrLocked)
                        {
                            bool ctrl, alt, shift, win;
                            ResolvePhysicalHookModifiers(nowTick, out ctrl, out alt, out shift, out win);

                            bool matchShotVk = _config.ScreenshotHotkeyVk > 0 &&
                                ks.vkCode == (uint)_config.ScreenshotHotkeyVk &&
                                IsValidGlobalHotkey(
                                    _config.ScreenshotHotkeyCtrl,
                                    _config.ScreenshotHotkeyAlt,
                                    _config.ScreenshotHotkeyShift,
                                    _config.ScreenshotHotkeyWin,
                                    _config.ScreenshotHotkeyVk);
                            bool matchTransVk = _config.ScreenshotTranslateHotkeyVk > 0 &&
                                ks.vkCode == (uint)_config.ScreenshotTranslateHotkeyVk &&
                                IsValidGlobalHotkey(
                                    _config.ScreenshotTranslateHotkeyCtrl,
                                    _config.ScreenshotTranslateHotkeyAlt,
                                    _config.ScreenshotTranslateHotkeyShift,
                                    _config.ScreenshotTranslateHotkeyWin,
                                    _config.ScreenshotTranslateHotkeyVk);

                            if (matchShotVk &&
                                ctrl == _config.ScreenshotHotkeyCtrl &&
                                alt == _config.ScreenshotHotkeyAlt &&
                                shift == _config.ScreenshotHotkeyShift &&
                                win == _config.ScreenshotHotkeyWin)
                            {
                                uint now = unchecked((uint)Environment.TickCount);
                                if (unchecked(now - _lastHotkeyTick) >= 280u)
                                {
                                    _lastHotkeyTick = now;
                                    _uiCtx.Post(delegate { HandleGlobalScreenshotHotkey(); }, null);
                                }
                                return new IntPtr(1);
                            }

                            if (matchTransVk &&
                                ctrl == _config.ScreenshotTranslateHotkeyCtrl &&
                                alt == _config.ScreenshotTranslateHotkeyAlt &&
                                shift == _config.ScreenshotTranslateHotkeyShift &&
                                win == _config.ScreenshotTranslateHotkeyWin)
                            {
                                uint now = unchecked((uint)Environment.TickCount);
                                if (unchecked(now - _lastHotkeyTick) >= 280u)
                                {
                                    _lastHotkeyTick = now;
                                    _uiCtx.Post(delegate { StartScreenshotCapture(true); }, null);
                                }
                                return new IntPtr(1);
                            }

                            if (_config.SelectAllToolbarEnabled && ks.vkCode == NativeMethods.VK_A && ctrl && !alt && !shift && !win)
                            {
                                if (!isRepeatA)
                                {
                                    _uiCtx.Post(delegate { ScheduleSelectAllProbe(85); }, null);
                                }
                            }
                            else if (!NativeMethods.IsIgnorableNonTypingVk(ks.vkCode))
                            {
                                _uiCtx.Post(delegate { HandleNonSelectAllTypingKeyOnUi(); }, null);
                            }
                        }
                    }
                }
            }
            return NativeMethods.CallNextHookEx(_kbdHook, nCode, wParam, lParam);
        }

        private void HandleNonSelectAllTypingKeyOnUi()
        {
            Interlocked.Increment(ref _selectAllSeq);
            if (_queuedGesture != null && string.Equals(_queuedGesture.Trigger, "select_all", StringComparison.Ordinal))
            {
                _gestureTimer.Stop();
                _queuedGesture = null;
            }
            if (!_previewMode && _pill.Visible && !_card.Visible && _pill.DisplayMode == PillDisplayMode.SelectAllCompact)
            {
                DismissPillAndTokenIfNoCard();
            }
        }

        private void HandleMouseEventOnUi(int msg, Point pt, uint now, bool isIBeam)
        {
            if (_shuttingDown) return;

            if (msg == NativeMethods.WM_RBUTTONDOWN || msg == NativeMethods.WM_MBUTTONDOWN)
            {
                if (!IsOwnOverlayPoint(pt))
                {
                    _gestureTimer.Stop();
                    DismissAll("outside-click");
                }
                return;
            }

            if (msg == NativeMethods.WM_MOUSEWHEEL || msg == NativeMethods.WM_MOUSEHWHEEL)
            {
                if (_pill.IsDragging) return;
                bool outsideOverlay = !IsOwnOverlayPoint(pt);
                if (outsideOverlay)
                {
                    _pill.CloseHoverPopup();
                }
                if (_card.Visible && outsideOverlay)
                {
                    _card.CloseSpeakMenu();
                }
                if (!_previewMode && _pill.Visible && outsideOverlay)
                {
                    _pill.Hide();
                    _engine.InvalidateActiveToken();
                }
                return;
            }

            if (msg == NativeMethods.WM_LBUTTONDOWN)
            {
                _downInOwnOverlay = IsOwnOverlayPoint(pt);
                if (_downInOwnOverlay)
                {
                    _lButtonDown = false;
                    return;
                }

                // Cancel any pending debounce from an earlier click (e.g. turning a double-click into a triple-click).
                Interlocked.Increment(ref _selectAllSeq);
                _gestureTimer.Stop();

                // Clicking outside dismisses existing overlays (except during Settings live-preview so sliders can resize live).
                if (!_previewMode && (_pill.Visible || _card.Visible))
                {
                    DismissAll("outside-click");
                }

                _lButtonDown = true;
                _downPoint = pt;
                _downTick = now;
                _downWasIBeam = isIBeam;
                _downFgHwnd = NativeMethods.GetForegroundWindow();
                if (!NativeMethods.TryGetWindowRect(_downFgHwnd, out _downFgRect))
                {
                    _downFgRect = Rectangle.Empty;
                }

                uint dblTime = NativeMethods.GetDoubleClickTime();
                if (dblTime < 200 || dblTime > 1200) dblTime = 500;
                int dblDx = Math.Max(8, NativeMethods.GetSystemMetrics(NativeMethods.SM_CXDOUBLECLK) * 2);
                int dblDy = Math.Max(8, NativeMethods.GetSystemMetrics(NativeMethods.SM_CYDOUBLECLK) * 2);

                uint sinceLastUp = unchecked(now - _lastUpTick);
                if (sinceLastUp <= dblTime &&
                    Math.Abs(pt.X - _lastUpPoint.X) <= dblDx &&
                    Math.Abs(pt.Y - _lastUpPoint.Y) <= dblDy)
                {
                    _clickCount++;
                }
                else
                {
                    _clickCount = 1;
                }
                return;
            }

            if (msg == NativeMethods.WM_LBUTTONUP)
            {
                if (_downInOwnOverlay || !_lButtonDown)
                {
                    _downInOwnOverlay = false;
                    _lButtonDown = false;
                    return;
                }
                _lButtonDown = false;
                _lastUpTick = now;
                _lastUpPoint = pt;

                if (!_config.Enabled || _previewMode) return;

                int dx = pt.X - _downPoint.X;
                int dy = pt.Y - _downPoint.Y;
                double dist = Math.Sqrt((double)(dx * dx + dy * dy));
                uint heldMs = unchecked(now - _downTick);
                bool hadIBeam = _downWasIBeam || isIBeam;

                bool windowMoved = false;
                IntPtr upFg = NativeMethods.GetForegroundWindow();
                Rectangle upRect;
                if (_downFgHwnd != IntPtr.Zero && upFg == _downFgHwnd && !_downFgRect.IsEmpty && NativeMethods.TryGetWindowRect(upFg, out upRect))
                {
                    windowMoved = !upRect.Equals(_downFgRect);
                }

                if (dist >= 8.0 && heldMs >= 35u)
                {
                    if (!_config.DragEnabled) return;
                    _clickCount = 0;
                    ScheduleGestureProbe(_downPoint, pt, hadIBeam, windowMoved, "drag", 70);
                }
                else if (_clickCount >= 2 && dist < 8.0)
                {
                    if (!_config.DblClickEnabled) return;
                    // Short debounce allows target app to finish word selection and coalesces triple-clicks cleanly.
                    ScheduleGestureProbe(_downPoint, pt, hadIBeam, windowMoved, "dblclick", 125);
                }
            }
        }

        private void ScheduleGestureProbe(Point downPt, Point upPt, bool hadIBeam, bool windowMovedOrResized, string trigger, int delayMs)
        {
            PendingGesture g = new PendingGesture();
            g.DownPt = downPt;
            g.UpPt = upPt;
            g.HadIBeam = hadIBeam;
            g.WindowMovedOrResized = windowMovedOrResized;
            g.DownFgHwnd = _downFgHwnd;
            g.DownFgRect = _downFgRect;
            g.Trigger = trigger;
            _queuedGesture = g;
            _gestureTimer.Stop();
            _gestureTimer.Interval = delayMs;
            _gestureTimer.Start();
        }

        private void ScheduleSelectAllProbe(int delayMs)
        {
            if (_shuttingDown || !_config.Enabled || !_config.SelectAllToolbarEnabled || _previewMode || _captureActive) return;
            IntPtr fgHwnd = NativeMethods.GetForegroundWindow();
            if (fgHwnd == IntPtr.Zero || fgHwnd == _pill.Handle || fgHwnd == _card.Handle || IsFloatingCardHwnd(fgHwnd)) return;
            Point cur = Cursor.Position;
            int seq = Interlocked.Increment(ref _selectAllSeq);
            PendingGesture g = new PendingGesture();
            g.DownPt = cur;
            g.UpPt = cur;
            g.HadIBeam = false;
            g.WindowMovedOrResized = false;
            g.DownFgHwnd = fgHwnd;
            g.DownFgRect = Rectangle.Empty;
            g.Trigger = "select_all";
            g.SelectAllSeq = seq;
            _queuedGesture = g;
            _gestureTimer.Stop();
            _gestureTimer.Interval = delayMs;
            _gestureTimer.Start();
        }

        private void OnGestureTimerTick(object sender, EventArgs e)
        {
            _gestureTimer.Stop();
            PendingGesture g = _queuedGesture;
            _queuedGesture = null;
            if (g == null || !_config.Enabled || _previewMode || _shuttingDown) return;

            bool isSelectAll = string.Equals(g.Trigger, "select_all", StringComparison.Ordinal);
            if (isSelectAll && (!_config.SelectAllToolbarEnabled || g.SelectAllSeq != Interlocked.CompareExchange(ref _selectAllSeq, 0, 0))) return;
            IntPtr fgHwnd = NativeMethods.GetForegroundWindow();
            IntPtr hoverHwnd = _pill.HoverPopupHandle;
            if (fgHwnd == IntPtr.Zero || fgHwnd == _pill.Handle || fgHwnd == _card.Handle || (hoverHwnd != IntPtr.Zero && fgHwnd == hoverHwnd)) return;
            if (isSelectAll && fgHwnd != g.DownFgHwnd) return;
            uint fgPid;
            string procName = NativeMethods.GetProcessNameForWindow(fgHwnd, out fgPid);

            bool movedOrResized = g.WindowMovedOrResized;
            Rectangle curFgRect;
            if (!movedOrResized && g.DownFgHwnd == fgHwnd && !g.DownFgRect.IsEmpty && NativeMethods.TryGetWindowRect(fgHwnd, out curFgRect))
            {
                movedOrResized = !curFgRect.Equals(g.DownFgRect);
            }
            if (!isSelectAll && movedOrResized)
            {
                EmitDiagnostic("rejected", "window-moved-or-resized", procName, g.Trigger, "obsidian", "unknown");
                return;
            }

            // If selection happened inside Obsidian itself, ask the Obsidian plugin directly for exact native selection & editability!
            if (HelperUtils.IsObsidianProcess(fgPid, _obsidianPid, procName))
            {
                bool isFloatingCard = IsFloatingCardHwnd(fgHwnd);
                if (isFloatingCard && isSelectAll)
                {
                    return;
                }
                if (NativeMethods.IsWorkstationLocked())
                {
                    EmitDiagnostic("rejected", "workstation-locked", procName, g.Trigger, "obsidian", "unknown");
                    return;
                }
                if (SelectionEngine.IsBlacklisted(_config, procName))
                {
                    EmitDiagnostic("rejected", "rejected:blacklist", procName, g.Trigger, "obsidian", "unknown");
                    return;
                }
                if (isSelectAll)
                {
                    uint tickNow = unchecked((uint)Environment.TickCount);
                    if (_lastObsidianProbeTick != 0 && unchecked(tickNow - _lastObsidianProbeTick) < 220u)
                    {
                        return;
                    }
                    _lastObsidianProbeTick = tickNow == 0 ? 1u : tickNow;
                }
                string probeId = Guid.NewGuid().ToString("N");
                PendingObsidianProbe pending = new PendingObsidianProbe();
                pending.ProbeId = probeId;
                pending.Hwnd = fgHwnd;
                pending.Pid = fgPid;
                pending.Trigger = g.Trigger;
                pending.UpPt = g.UpPt;
                pending.SelectAllSeq = g.SelectAllSeq;
                pending.IsFloatingCard = isFloatingCard;
                pending.CreatedUtc = DateTime.UtcNow;
                lock (_probeLock)
                {
                    _pendingObsidianProbes[probeId] = pending;
                }
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "obsidian_probe";
                msg["probeId"] = probeId;
                msg["trigger"] = g.Trigger;
                msg["x"] = g.UpPt.X;
                msg["y"] = g.UpPt.Y;
                msg["hwnd"] = FormatHwnd(fgHwnd);
                msg["isFloatingCard"] = isFloatingCard;
                msg["hwndNum"] = fgHwnd.ToInt64();
                Emit(msg);
                return;
            }

            // Probe external app off the UI thread so slow UIA trees never freeze UI responsiveness.
            int expectedSelectAllSeq = g.SelectAllSeq;
            ThreadPool.QueueUserWorkItem(delegate
            {
                ProbeOutcome outcome = isSelectAll
                    ? _engine.ProbeSelectAllOffer(_config, fgHwnd, fgPid, procName)
                    : _engine.ProbeOffer(_config, fgHwnd, fgPid, procName, g.DownPt, g.UpPt, g.HadIBeam, movedOrResized, g.Trigger);
                _uiCtx.Post(delegate
                {
                    if (_shuttingDown || !_config.Enabled) return;
                    if (isSelectAll && (!_config.SelectAllToolbarEnabled || expectedSelectAllSeq != Interlocked.CompareExchange(ref _selectAllSeq, 0, 0))) return;
                    if (!outcome.Offered)
                    {
                        EmitDiagnostic("rejected", outcome.Reason, outcome.ProcessName, g.Trigger, outcome.Strategy, outcome.Editability);
                        return;
                    }
                    // Verify foreground hasn't changed while probing.
                    if (NativeMethods.GetForegroundWindow() != outcome.Hwnd)
                    {
                        EmitDiagnostic("rejected", "source-changed-during-probe", outcome.ProcessName, g.Trigger, outcome.Strategy, outcome.Editability);
                        return;
                    }
                    PresentOffer(outcome, g.Trigger, false, g.DownPt, g.UpPt);
                }, null);
            });
        }

        private void PresentOffer(ProbeOutcome outcome, string trigger, bool isObsidian, Point downPt, Point upPt, bool isFloatingCard = false)
        {
            DisposeScreenshotSession();
            SelectionToken tok = _engine.IssueToken(outcome, trigger, isObsidian, downPt, upPt, isFloatingCard);
            _overlaySourceHwnd = tok.Hwnd;
            PillDisplayMode mode = string.Equals(trigger, "select_all", StringComparison.Ordinal)
                ? PillDisplayMode.SelectAllCompact
                : PillDisplayMode.Standard;
            _pill.ShowForOffer(tok.TokenId, tok.AnchorRect, mode);
            EmitOffer(tok);
            EmitDiagnostic("offer", "offered", tok.ProcessName, tok.Trigger, tok.Strategy, tok.Editability);
        }

        private Rectangle ResolveCardAnchor(string tokenId, Rectangle fallbackRect)
        {
            if (string.Equals(_draggedCardToken, tokenId, StringComparison.Ordinal) && !_draggedCardAnchor.IsEmpty)
            {
                return _draggedCardAnchor;
            }
            return fallbackRect;
        }

        private void DismissPillAndTokenIfNoCard()
        {
            _pill.Hide();
            _engine.InvalidateActiveToken();
            if (!_card.Visible) _overlaySourceHwnd = IntPtr.Zero;
        }

        private void CompleteCopyAction(string text, string processName, string trigger, string strategy, string editability)
        {
            // Show brief "✓ 已复制" toast feedback on the Copy button, then auto-close Floating Toolbar.
            if (ClipboardGuard.SetUnicodeText(text, false))
            {
                _engine.InvalidateActiveToken();
                _pill.ShowCopiedFeedbackAndAutoClose(500);
                EmitDiagnostic("copy", "ok", processName, trigger, strategy, editability);
            }
            else
            {
                _pill.ClearPendingHoverCopyTarget();
                EmitDiagnostic("copy", "clipboard-busy", processName, trigger, strategy, editability);
            }
        }

        private void HandleObsidianGestureCommand(Dictionary<string, object> cmd)
        {
            if (_shuttingDown || !_config.Enabled || _previewMode || _captureActive) return;
            string trigger = HelperUtils.GetString(cmd, "trigger", "drag");
            if (!string.Equals(trigger, "select_all", StringComparison.Ordinal)) return;
            if (!_config.SelectAllToolbarEnabled) return;

            uint tickNow = unchecked((uint)Environment.TickCount);
            if (_lastObsidianProbeTick != 0 && unchecked(tickNow - _lastObsidianProbeTick) < 220u)
            {
                return;
            }

            IntPtr fgHwnd = NativeMethods.GetForegroundWindow();
            if (fgHwnd == IntPtr.Zero || fgHwnd == _pill.Handle || fgHwnd == _card.Handle) return;
            if (IsFloatingCardHwnd(fgHwnd) && string.Equals(trigger, "select_all", StringComparison.Ordinal)) return;
            uint fgPid;
            string procName = NativeMethods.GetProcessNameForWindow(fgHwnd, out fgPid);
            if (!HelperUtils.IsObsidianProcess(fgPid, _obsidianPid, procName)) return;

            if (NativeMethods.IsWorkstationLocked())
            {
                EmitDiagnostic("rejected", "workstation-locked", procName, trigger, "obsidian", "unknown");
                return;
            }
            if (SelectionEngine.IsBlacklisted(_config, procName))
            {
                EmitDiagnostic("rejected", "rejected:blacklist", procName, trigger, "obsidian", "unknown");
                return;
            }

            if (_queuedGesture != null && string.Equals(_queuedGesture.Trigger, "select_all", StringComparison.Ordinal))
            {
                _queuedGesture = null;
                _gestureTimer.Stop();
            }
            _lastObsidianProbeTick = tickNow == 0 ? 1u : tickNow;

            int x = HelperUtils.GetInt(cmd, "x", Cursor.Position.X);
            int y = HelperUtils.GetInt(cmd, "y", Cursor.Position.Y);
            string probeId = Guid.NewGuid().ToString("N");
            PendingObsidianProbe pending = new PendingObsidianProbe();
            pending.ProbeId = probeId;
            pending.Hwnd = fgHwnd;
            pending.Pid = fgPid;
            pending.Trigger = trigger;
            pending.UpPt = new Point(x, y);
            pending.SelectAllSeq = Interlocked.CompareExchange(ref _selectAllSeq, 0, 0);
            pending.CreatedUtc = DateTime.UtcNow;
            lock (_probeLock)
            {
                _pendingObsidianProbes[probeId] = pending;
            }
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "obsidian_probe";
            msg["probeId"] = probeId;
            msg["trigger"] = trigger;
            msg["x"] = x;
            msg["y"] = y;
            msg["hwnd"] = FormatHwnd(fgHwnd);
            Emit(msg);
        }

        private void HandleObsidianProbeResult(Dictionary<string, object> cmd)
        {
            string probeId = HelperUtils.GetString(cmd, "probeId", "");
            PendingObsidianProbe pending = null;
            lock (_probeLock)
            {
                if (_pendingObsidianProbes.TryGetValue(probeId, out pending))
                {
                    _pendingObsidianProbes.Remove(probeId);
                }
            }
            if (pending == null) return;
            if ((DateTime.UtcNow - pending.CreatedUtc).TotalSeconds > 2) return;
            bool isSelectAllProbe = string.Equals(pending.Trigger, "select_all", StringComparison.Ordinal);
            if (isSelectAllProbe && (!_config.SelectAllToolbarEnabled || pending.SelectAllSeq != Interlocked.CompareExchange(ref _selectAllSeq, 0, 0))) return;

            bool isPassword = HelperUtils.GetBool(cmd, "isPassword", false);
            if (isPassword)
            {
                EmitDiagnostic("rejected", "rejected:password", "obsidian", pending.Trigger, "obsidian", "readonly");
                return;
            }

            bool hasSelection = HelperUtils.GetBool(cmd, "hasSelection", false);
            if (!hasSelection)
            {
                EmitDiagnostic("rejected", "rejected:no-selection", "obsidian", pending.Trigger, "obsidian", "unknown");
                return;
            }

            if (NativeMethods.GetForegroundWindow() != pending.Hwnd)
            {
                EmitDiagnostic("rejected", "source-changed-during-probe", "obsidian", pending.Trigger, "obsidian", "unknown");
                return;
            }

            bool isEditable = HelperUtils.GetBool(cmd, "isEditable", false);
            if (isSelectAllProbe && !isEditable)
            {
                EmitDiagnostic("rejected", "rejected:not-editable", "obsidian", pending.Trigger, "obsidian", "readonly");
                return;
            }

            Rectangle anchorRect = new Rectangle(pending.UpPt.X, pending.UpPt.Y, 4, 20);
            object rawAnchor;
            if (isSelectAllProbe && cmd.TryGetValue("anchor", out rawAnchor))
            {
                Dictionary<string, object> anchorDict = rawAnchor as Dictionary<string, object>;
                if (anchorDict != null)
                {
                    int cx = HelperUtils.GetInt(anchorDict, "clientX", 0);
                    int cy = HelperUtils.GetInt(anchorDict, "clientY", 0);
                    int cw = HelperUtils.GetInt(anchorDict, "clientW", 0);
                    int ch = HelperUtils.GetInt(anchorDict, "clientH", 0);
                    if (cw > 0 && ch > 0)
                    {
                        NativeMethods.POINT pt = new NativeMethods.POINT { X = cx, Y = cy };
                        if (NativeMethods.ClientToScreen(pending.Hwnd, ref pt))
                        {
                            anchorRect = new Rectangle(pt.X, pt.Y, cw, Math.Min(ch, 36));
                        }
                    }
                }
            }

            ProbeOutcome outcome = new ProbeOutcome();
            outcome.Offered = true;
            outcome.Reason = "offered";
            outcome.Hwnd = pending.Hwnd;
            outcome.Pid = pending.Pid;
            outcome.ProcessName = "obsidian";
            outcome.Strategy = "obsidian";
            outcome.Editability = isEditable ? "editable" : "readonly";
            outcome.AnchorRect = anchorRect;

            PresentOffer(outcome, pending.Trigger, true, pending.UpPt, pending.UpPt, pending.IsFloatingCard);
        }

        private void HandlePillAction(string tokenId, string action)
        {
            if (string.Equals(tokenId, "preview", StringComparison.Ordinal))
            {
                return;
            }
            if (string.Equals(action, "screenshot", StringComparison.Ordinal))
            {
                StartScreenshotCapture(false);
                return;
            }
            if (string.Equals(action, "screenshot_translate", StringComparison.Ordinal))
            {
                StartScreenshotCapture(true);
                return;
            }
            SelectionToken snap = _engine.GetActiveTokenSnapshot();
            if (snap == null || !string.Equals(snap.TokenId, tokenId, StringComparison.Ordinal))
            {
                _pill.Hide();
                EmitDiagnostic("rejected", "token-stale", "", "none", "none", "unknown");
                return;
            }

            if (string.Equals(action, "copy", StringComparison.Ordinal))
            {
                if (string.Equals(_copyInFlightToken, tokenId, StringComparison.Ordinal))
                {
                    return;
                }
                _copyInFlightToken = tokenId;
            }

            bool isCardAction = string.Equals(action, "translate", StringComparison.Ordinal) ||
                                string.Equals(action, "explain", StringComparison.Ordinal) ||
                                string.Equals(action, "summary", StringComparison.Ordinal) ||
                                string.Equals(action, "optimize_prompt", StringComparison.Ordinal);

            if (isCardAction)
            {
                DisposeScreenshotSession();
                if (_pill.Visible && _pill.HasUserMoved)
                {
                    _draggedCardToken = tokenId;
                    _draggedCardAnchor = new Rectangle(_pill.Location.X, _pill.Location.Y, _pill.Width, _pill.Height);
                }
                else
                {
                    _draggedCardToken = "";
                    _draggedCardAnchor = Rectangle.Empty;
                }
            }

            if (snap.IsObsidian)
            {
                bool consumeToken = !string.Equals(action, "copy", StringComparison.Ordinal);
                SelectionToken validated = _engine.ValidateTokenForObsidianAction(tokenId, consumeToken);
                if (validated == null)
                {
                    if (string.Equals(_copyInFlightToken, tokenId, StringComparison.Ordinal)) _copyInFlightToken = "";
                    _pill.Hide();
                    EmitDiagnostic("rejected", "token-invalid-or-expired", "obsidian", snap.Trigger, "obsidian", snap.Editability);
                    return;
                }
                if (isCardAction)
                {
                    _pill.Hide();
                }
                EmitActionClicked(validated.TokenId, action, "", "obsidian", validated.Hwnd, validated.Editability, "obsidian", true, validated.IsFloatingCard);
                if (!string.Equals(action, "copy", StringComparison.Ordinal))
                {
                    EmitDiagnostic("action", "clicked:" + action, "obsidian", validated.Trigger, "obsidian", validated.Editability);
                }
                return;
            }

            if (isCardAction)
            {
                _pill.Hide();
            }

            bool consumeExternal = !string.Equals(action, "copy", StringComparison.Ordinal);
            ThreadPool.QueueUserWorkItem(delegate
            {
                ReadOutcome read = _engine.ReadSelectionForToken(_config, tokenId, consumeExternal);
                _uiCtx.Post(delegate
                {
                    if (string.Equals(_copyInFlightToken, tokenId, StringComparison.Ordinal))
                    {
                        _copyInFlightToken = "";
                    }
                    if (_shuttingDown) return;
                    // Guard against post-dismissal / Esc / window-switch / lock races while background read was in flight.
                    if (!_engine.IsTokenActive(tokenId) || NativeMethods.IsWorkstationLocked() || NativeMethods.GetForegroundWindow() != snap.Hwnd)
                    {
                        DismissPillAndTokenIfNoCard();
                        EmitDiagnostic("rejected", "dismissed-during-read", snap.ProcessName, snap.Trigger, read.Strategy ?? snap.Strategy, snap.Editability);
                        return;
                    }
                    if (!read.Ok)
                    {
                        DismissPillAndTokenIfNoCard();
                        EmitDiagnostic("rejected", read.Reason, snap.ProcessName, snap.Trigger, read.Strategy ?? snap.Strategy, snap.Editability);
                        if (isCardAction && read.Reason == "no-selection-found")
                        {
                            _overlaySourceHwnd = snap.Hwnd;
                            Rectangle errAnchor = ResolveCardAnchor(tokenId, snap.AnchorRect);
                            _card.BeginTranslation(tokenId, errAnchor, "检测失败", "zh-Hans", "简体中文", false, "", action);
                            _card.ShowError(tokenId, "未读取到选中的文本。请重新划选或双击文本后再试。", true);
                        }
                        return;
                    }

                    if (action == "copy")
                    {
                        CompleteCopyAction(read.Text, snap.ProcessName, snap.Trigger, read.Strategy, snap.Editability);
                        return;
                    }

                    if (action == "speak")
                    {
                        _tts.Speak(read.Text, _config.TtsVoice, _config.TtsRate, _config.TtsVolume, "selection");
                    }

                    EmitActionClicked(tokenId, action, isCardAction ? read.Text : "", snap.ProcessName, snap.Hwnd, read.Editability, read.Strategy, false);
                    EmitDiagnostic("action", "clicked:" + action, snap.ProcessName, snap.Trigger, read.Strategy, read.Editability);
                }, null);
            });
        }

        private void HandleReplaceRequest(string tokenId, string text)
        {
            SelectionToken tok;
            string reason;
            if (!_engine.TryBeginReplace(tokenId, out tok, out reason))
            {
                _card.ShowReplaceError(reason);
                return;
            }

            if (tok.IsObsidian)
            {
                if (NativeMethods.IsWorkstationLocked())
                {
                    _engine.EndReplace(tokenId, false);
                    _card.ShowReplaceError("workstation-locked");
                    return;
                }
                IntPtr fg = NativeMethods.GetForegroundWindow();
                IntPtr menuHwnd = _card.SpeakMenuHandle;
                bool fgMatches = fg != IntPtr.Zero &&
                                 (fg == tok.Hwnd ||
                                  fg == _card.Handle ||
                                  (menuHwnd != IntPtr.Zero && fg == menuHwnd));
                if (!fgMatches)
                {
                    _engine.EndReplace(tokenId, false);
                    _card.ShowReplaceError("source-window-changed");
                    EmitDiagnostic("replace", "source-window-changed", "obsidian", tok.Trigger, tok.Strategy, tok.Editability);
                    return;
                }
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "replace_obsidian";
                msg["token"] = tokenId;
                msg["text"] = text;
                Emit(msg);
                return;
            }

            ThreadPool.QueueUserWorkItem(delegate
            {
                ReplaceOutcome res = _engine.ReplaceSelectionInExternalApp(_config, tok, text);
                _uiCtx.Post(delegate
                {
                    _engine.EndReplace(tokenId, res.Ok);
                    Dictionary<string, object> msg = new Dictionary<string, object>();
                    msg["type"] = "replace_result";
                    msg["token"] = tokenId;
                    msg["ok"] = res.Ok;
                    msg["reason"] = res.Reason;
                    Emit(msg);
                    EmitDiagnostic("replace", res.Reason, tok.ProcessName, tok.Trigger, tok.Strategy, tok.Editability);

                    if (res.Ok)
                    {
                        _card.ClearVolatileSourceAndHide();
                        _overlaySourceHwnd = IntPtr.Zero;
                    }
                    else
                    {
                        _card.ShowReplaceError(res.Reason);
                    }
                }, null);
            });
        }

        private void OnFocusMonitorTick(object sender, EventArgs e)
        {
            if (_shuttingDown) return;

            bool locked = NativeMethods.IsWorkstationLocked();
            IntPtr fg = NativeMethods.GetForegroundWindow();
            if (locked)
            {
                ResetPhysicalModifiers();
                _fgBlacklistedOrLocked = true;
            }
            else if (fg != _lastCheckedFgHwnd)
            {
                _lastCheckedFgHwnd = fg;
                string fgProc = NativeMethods.GetProcessNameForWindow(fg);
                _fgBlacklistedOrLocked = SelectionEngine.IsBlacklisted(_config, fgProc);
            }

            if (_captureActive) return;
            if (!_pill.Visible && !_card.Visible) return;
            if (locked)
            {
                DismissAll("workstation-locked");
                return;
            }
            if (_screenshotSession != null && _card.Visible)
            {
                return;
            }
            if (_cancelFocusGraceUntilTick != 0)
            {
                uint now = unchecked((uint)Environment.TickCount);
                if (unchecked((int)(_cancelFocusGraceUntilTick - now)) > 0)
                {
                    return;
                }
                _cancelFocusGraceUntilTick = 0;
            }
            IntPtr hoverHwnd = _pill.HoverPopupHandle;
            IntPtr menuHwnd = _card.SpeakMenuHandle;
            if (_overlaySourceHwnd != IntPtr.Zero &&
                fg != _overlaySourceHwnd &&
                fg != _pill.Handle &&
                fg != _card.Handle &&
                (hoverHwnd == IntPtr.Zero || fg != hoverHwnd) &&
                (menuHwnd == IntPtr.Zero || fg != menuHwnd))
            {
                DismissAll("window-switched");
            }
        }

        private void OnWatchdogTick(object sender, EventArgs e)
        {
            if (_parentPid <= 0) return;
            try
            {
                using (Process p = Process.GetProcessById(_parentPid))
                {
                    if (p.HasExited) Shutdown();
                }
            }
            catch
            {
                Shutdown();
            }
        }

        private void HandleGlobalScreenshotHotkey()
        {
            if (_shuttingDown || _captureActive || !_config.Enabled) return;
            if (_config.ScreenshotHotkeyDirectCapture)
            {
                StartScreenshotCapture();
            }
            else
            {
                ShowContextlessToolbarAt(Cursor.Position, "hotkey");
            }
        }

        private void ShowContextlessToolbarAt(Point cursorPt, string trigger)
        {
            if (_shuttingDown || _captureActive || !_config.Enabled) return;
            if (NativeMethods.IsWorkstationLocked()) return;
            IntPtr fg = NativeMethods.GetForegroundWindow();
            string procName = NativeMethods.GetProcessNameForWindow(fg);
            if (SelectionEngine.IsBlacklisted(_config, procName))
            {
                EmitDiagnostic("rejected", "rejected:blacklist", procName, trigger, "contextless", "unknown");
                return;
            }
            _previewMode = false;
            DisposeScreenshotSession();
            _card.ClearVolatileSourceAndHide();
            _tts.Stop();
            _engine.InvalidateActiveToken();
            _overlaySourceHwnd = fg;
            _pill.ShowForContextless(cursorPt);
            EmitDiagnostic("offer", "contextless-toolbar", procName, trigger, "contextless", "unknown");
        }

        private void DisposeScreenshotSession()
        {
            ScreenshotSession s = _screenshotSession;
            _screenshotSession = null;
            if (s != null)
            {
                s.Dispose();
            }
        }

        private bool IsEngineSwitchAllowed(ScreenshotSession session, string currentEngine)
        {
            if (session == null) return false;
            if (string.Equals(currentEngine, "local_ocr", StringComparison.Ordinal))
            {
                return !session.BlacklistedForVision;
            }
            return _ocrAvailable;
        }

        private void StartScreenshotCapture(bool directTranslateMode = false)
        {
            if (_shuttingDown || _captureActive) return;
            if (NativeMethods.IsWorkstationLocked())
            {
                EmitScreenshotResult(false, false, "standard", "", false, 0, 0, "workstation-locked");
                return;
            }

            _swallowingAltRightClick = false;
            _captureActive = true;
            _gestureTimer.Stop();
            _focusMonitorTimer.Stop();

            // Preserve Toolbar state so cancelling screenshot restores it seamlessly.
            _preCapturePillSnapshot = _pill.CaptureRestoreSnapshot();
            _pill.CloseHoverPopup();
            if (_pill.Visible) _pill.Hide();
            if (_card.Visible &&
                !string.IsNullOrEmpty(_card.ActiveTokenId) &&
                !string.Equals(_card.ActiveTokenId, "preview", StringComparison.Ordinal))
            {
                EmitCancelTranslation(_card.ActiveTokenId, "screenshot-started");
            }
            DisposeScreenshotSession();
            _card.ClearVolatileSourceAndHide();
            _tts.Stop();

            HashSet<IntPtr> excluded = new HashSet<IntPtr>();
            if (_pill != null && !_pill.IsDisposed)
            {
                excluded.Add(_pill.Handle);
                IntPtr hh = _pill.HoverPopupHandle;
                if (hh != IntPtr.Zero) excluded.Add(hh);
            }
            if (_card != null && !_card.IsDisposed)
            {
                excluded.Add(_card.Handle);
                IntPtr mh = _card.SpeakMenuHandle;
                if (mh != IntPtr.Zero) excluded.Add(mh);
            }

            _activeSnapshot = CaptureEngine.CaptureFrozenDesktop(excluded);
            if (_activeSnapshot == null)
            {
                _captureActive = false;
                _pill.RestoreSnapshot(_preCapturePillSnapshot);
                _preCapturePillSnapshot = null;
                _focusMonitorTimer.Start();
                EmitScreenshotResult(false, false, "standard", "", false, 0, 0, "desktop-capture-failed");
                return;
            }

            _captureOverlay = new CaptureOverlayForm(
                _activeSnapshot,
                _config.ScreenshotWindowFocusEnabled,
                _config.Theme,
                _config.ActivePalette ?? ThemePalette.ForTheme(_config.Theme),
                _obsidianPid,
                _overlaySourceHwnd,
                ResolveObsidianContentRectSync,
                ResolveObsidianSubRegionsSync,
                directTranslateMode,
                _config.ToolbarHoverEnabled);
            _captureOverlay.SessionFinished += OnCaptureSessionFinished;
            _captureOverlay.Show();
            _captureOverlay.Activate();
        }

        private void OnCaptureSessionFinished(CaptureSessionResult res)
        {
            CaptureOverlayForm overlay = _captureOverlay;
            _captureOverlay = null;
            FrozenDesktopSnapshot snap = _activeSnapshot;
            _activeSnapshot = null;
            PillRestoreSnapshot pillSnap = _preCapturePillSnapshot;
            _preCapturePillSnapshot = null;
            _captureActive = false;

            if (overlay != null)
            {
                _uiCtx.Post(delegate { if (!overlay.IsDisposed) HelperUtils.SafeDispose(overlay); }, null);
            }

            if (res == null || res.Cancelled)
            {
                HelperUtils.SafeDispose(snap);
                // Restore original foreground window so _focusMonitorTimer and subsequent pill actions stay bound to it.
                if (_overlaySourceHwnd != IntPtr.Zero && NativeMethods.IsWindowVisible(_overlaySourceHwnd))
                {
                    NativeMethods.SetForegroundWindow(_overlaySourceHwnd);
                }
                _cancelFocusGraceUntilTick = unchecked((uint)Environment.TickCount + 500u);
                // Cancel keeps previously open Floating Toolbar open.
                _pill.RestoreSnapshot(pillSnap);
                // For contextless toolbar (no text token bound to a specific HWND), re-anchor focus tracking to current live foreground.
                if (pillSnap != null && pillSnap.DisplayMode == PillDisplayMode.Contextless)
                {
                    _overlaySourceHwnd = NativeMethods.GetForegroundWindow();
                }
                _focusMonitorTimer.Start();
                EmitScreenshotResult(false, true, "standard", "", false, 0, 0, "cancelled");
                return;
            }

            // Confirm auto-closes Floating Toolbar (User Decision #1) and exits preview mode cleanly.
            _previewMode = false;
            _engine.InvalidateActiveToken();
            _overlaySourceHwnd = IntPtr.Zero;

            if (res.Intent == CaptureIntent.Translate)
            {
                // Inspect Z-order window blacklist BEFORE disposing the frozen desktop snapshot.
                string blacklistedProc = CaptureEngine.FindBlacklistedWindowInRect(snap, res.SelectionScreenRect, _config.Blacklist);
                HelperUtils.SafeDispose(snap);
                HandleScreenshotTranslateCapture(res, blacklistedProc);
                return;
            }

            HelperUtils.SafeDispose(snap);

            if (res.Intent == CaptureIntent.ExtractText)
            {
                HandleScreenshotTextCapture(res);
                return;
            }

            Bitmap finalBmp = res.FinalBitmap;
            CaptureSaveOutcome saveOutcome;
            try
            {
                saveOutcome = CaptureEngine.CommitCapturedBitmap(finalBmp, _config.ScreenshotSaveDir);
            }
            finally
            {
                HelperUtils.SafeDispose(finalBmp);
            }

            string finalReason = saveOutcome.Reason;
            if (string.Equals(res.Reason, "protected-drm-black-frame", StringComparison.Ordinal))
            {
                finalReason = "检测到受版权保护的硬件视频层，系统禁止捕获该画面（已输出黑帧）";
            }

            EmitScreenshotResult(
                saveOutcome.Ok,
                false,
                res.Mode ?? "standard",
                saveOutcome.SavedPath ?? "",
                saveOutcome.CopiedToClipboard,
                saveOutcome.Width,
                saveOutcome.Height,
                finalReason);

            _focusMonitorTimer.Start();
        }

        private void HandleScreenshotTextCapture(CaptureSessionResult res)
        {
            string token = "ocr-" + Guid.NewGuid().ToString("N");
            _card.BeginScreenshotPending(token, res.SelectionScreenRect, "本地 OCR 识别中…",
                "local_ocr", false, extractText: true);
            _focusMonitorTimer.Start();

            Bitmap bmp = res.FinalBitmap;
            bool protectedFrame = res.Reason == "protected-drm-black-frame";
            if (bmp == null || protectedFrame)
            {
                HelperUtils.SafeDispose(bmp);
                _card.ShowError(token, protectedFrame
                    ? "无法识别受版权保护的画面。"
                    : "截图图像为空，请重新选区。", true);
                EmitDiagnostic("screenshot_extract_text", protectedFrame ? "protected-frame" : "empty-image",
                    "", "none", "local_ocr", "readonly");
                return;
            }

            string ocrLang = _config.ScreenshotOcrLanguage;
            string primaryLang = _config.PrimaryTargetLanguage;
            string secondaryLang = _config.SecondaryTargetLanguage;
            Thread worker = new Thread(delegate()
            {
                WinRtOcrResult result;
                using (bmp)
                {
                    result = WinRtOcrBridge.RecognizeBitmapSafe(bmp, ocrLang, primaryLang, secondaryLang);
                }
                _uiCtx.Post(delegate
                {
                    if (_shuttingDown || _card.IsDisposed || !_card.Visible || _card.ActiveTokenId != token) return;
                    bool success = result.Ok && !string.IsNullOrWhiteSpace(result.Text);
                    if (success)
                    {
                        _card.CompleteTranslation(token, result.Text, false);
                    }
                    else
                    {
                        _card.ShowError(token, string.IsNullOrEmpty(result.Error)
                            ? "截图中未识别到文字。"
                            : result.Error, true);
                    }
                    EmitDiagnostic("screenshot_extract_text", success ? "ok" : "ocr-failed",
                        "", "none", "local_ocr", "readonly");
                }, null);
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        private void HandleScreenshotTranslateCapture(CaptureSessionResult res, string blacklistedProc)
        {
            Bitmap bmp = res.FinalBitmap;
            if (string.Equals(res.Reason, "protected-drm-black-frame", StringComparison.Ordinal))
            {
                HelperUtils.SafeDispose(bmp);
                string drmToken = "shot-" + Guid.NewGuid().ToString("N");
                _card.BeginScreenshotPending(drmToken, res.SelectionScreenRect, "无法识别", _config.ScreenshotTranslateEngine, false);
                _card.ShowError(drmToken, "检测到受版权保护的硬件视频层，无法识别该画面。", true, "none", "");
                EmitDiagnostic("screenshot_translate", "protected-drm-black-frame", "", "none", "screenshot", "readonly");
                _focusMonitorTimer.Start();
                return;
            }

            if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0)
            {
                HelperUtils.SafeDispose(bmp);
                _focusMonitorTimer.Start();
                return;
            }

            DisposeScreenshotSession();
            ScreenshotSession session = new ScreenshotSession();
            session.TokenId = "shot-" + Guid.NewGuid().ToString("N");
            session.AnchorRect = res.SelectionScreenRect;
            session.SourceBitmap = bmp;
            session.Width = bmp.Width;
            session.Height = bmp.Height;
            session.BlacklistedForVision = !string.IsNullOrEmpty(blacklistedProc);
            session.Engine = string.Equals(_config.ScreenshotTranslateEngine, "vision_llm", StringComparison.Ordinal)
                ? "vision_llm"
                : "local_ocr";
            session.Generation = 1;
            _screenshotSession = session;

            if (session.BlacklistedForVision && string.Equals(session.Engine, "vision_llm", StringComparison.Ordinal))
            {
                if (_ocrAvailable)
                {
                    session.Engine = "local_ocr";
                }
                else
                {
                    _card.BeginScreenshotPending(session.TokenId, session.AnchorRect, "安全策略拦截", "vision_llm", false);
                    _card.ShowError(
                        session.TokenId,
                        "安全策略：截屏区域包含受保护应用 (" + blacklistedProc + ")，禁止上传图像。",
                        true,
                        "none",
                        "");
                    EmitDiagnostic("rejected", "rejected:blacklist-screenshot-vision", blacklistedProc, "none", "vision_llm", "readonly");
                    DisposeScreenshotSession();
                    _focusMonitorTimer.Start();
                    return;
                }
            }

            string pendingStatus = string.Equals(session.Engine, "local_ocr", StringComparison.Ordinal)
                ? "本地 OCR 识别中…"
                : "准备图像并发送视觉模型…";
            _card.BeginScreenshotPending(
                session.TokenId,
                session.AnchorRect,
                pendingStatus,
                session.Engine,
                IsEngineSwitchAllowed(session, session.Engine));
            _focusMonitorTimer.Start();
            RunScreenshotSessionWorker(session, true);
        }

        private void HandleSwitchScreenshotEngine(string tokenId, string targetEngine)
        {
            if (_shuttingDown) return;
            ScreenshotSession session = _screenshotSession;
            if (session == null ||
                session.Disposed ||
                session.SourceBitmap == null ||
                !string.Equals(session.TokenId, tokenId, StringComparison.Ordinal))
            {
                _card.ShowError(tokenId, "当前截图会话已失效，请重新截屏。", true, "none", "");
                return;
            }

            string normalized = string.Equals(targetEngine, "vision_llm", StringComparison.Ordinal)
                ? "vision_llm"
                : "local_ocr";

            if (string.Equals(normalized, "vision_llm", StringComparison.Ordinal) && session.BlacklistedForVision)
            {
                _card.ShowError(tokenId, "安全策略：截屏区域包含受保护应用，禁止上传图像。", false, "none", "");
                return;
            }

            EmitCancelTranslation(tokenId, "switch-engine");
            // Rotate TokenId so any in-flight translation_start / translation_error from the superseded engine cannot match.
            session.TokenId = "shot-" + Guid.NewGuid().ToString("N");
            session.Engine = normalized;
            if (string.Equals(normalized, "vision_llm", StringComparison.Ordinal))
            {
                session.OcrText = "";
            }
            session.Generation++;

            string pendingStatus = string.Equals(normalized, "local_ocr", StringComparison.Ordinal)
                ? "本地 OCR 识别中…"
                : "准备图像并发送视觉模型…";
            _card.BeginScreenshotPending(
                session.TokenId,
                session.AnchorRect,
                pendingStatus,
                normalized,
                IsEngineSwitchAllowed(session, normalized),
                true);
            RunScreenshotSessionWorker(session, false);
        }

        private void RunScreenshotSessionWorker(ScreenshotSession session, bool allowSaveImage)
        {
            if (session == null || session.Disposed || session.SourceBitmap == null) return;

            // Clone bitmap on UI thread so the MTA worker owns its GDI+ handle exclusively with zero race on Dispose.
            Bitmap workBmp;
            try
            {
                workBmp = new Bitmap(session.SourceBitmap);
            }
            catch
            {
                _card.ShowError(session.TokenId, "截图图像初始化失败，请重新截屏。", true, "none", "");
                return;
            }

            int gen = session.Generation;
            string tokenId = session.TokenId;
            string engine = session.Engine;
            bool blacklistedForVision = session.BlacklistedForVision;
            int origW = session.Width;
            int origH = session.Height;
            string ocrLang = _config.ScreenshotOcrLanguage;
            string primaryLang = _config.PrimaryTargetLanguage;
            string secondaryLang = _config.SecondaryTargetLanguage;
            bool shouldSave = allowSaveImage && _config.ScreenshotTranslateSaveImage;
            string saveDir = _config.ScreenshotSaveDir;

            Thread worker = new Thread(delegate()
            {
                try
                {
                    if (shouldSave)
                    {
                        try { CaptureEngine.SaveBitmapOnly(workBmp, saveDir); } catch { }
                    }

                    if (session.Disposed || session.Generation != gen || _shuttingDown) return;

                    if (string.Equals(engine, "local_ocr", StringComparison.Ordinal))
                    {
                        WinRtOcrResult ocr = WinRtOcrBridge.RecognizeBitmapSafe(workBmp, ocrLang, primaryLang, secondaryLang);
                        if (session.Disposed || session.Generation != gen || _shuttingDown) return;

                        Dictionary<string, object> msg = new Dictionary<string, object>();
                        msg["type"] = "screenshot_translate_request";
                        msg["token"] = tokenId;
                        msg["engine"] = "local_ocr";
                        msg["width"] = origW;
                        msg["height"] = origH;
                        msg["blockedByBlacklist"] = blacklistedForVision;

                        if (ocr != null && ocr.Ok && !string.IsNullOrWhiteSpace(ocr.Text))
                        {
                            session.OcrText = ocr.Text;
                            msg["ocrText"] = ocr.Text;
                            msg["ocrLanguage"] = ocr.LanguageTag ?? "";
                        }
                        else
                        {
                            msg["error"] = (ocr != null && !string.IsNullOrEmpty(ocr.Error))
                                ? ocr.Error
                                : "图片中未识别到清晰文字";
                            if (!blacklistedForVision)
                            {
                                msg["fallbackEngine"] = "vision_llm";
                            }
                        }
                        Emit(msg);
                    }
                    else
                    {
                        string mimeType;
                        string base64;
                        int encW;
                        int encH;
                        bool encoded = CaptureEngine.EncodeForVisionLlm(workBmp, out mimeType, out base64, out encW, out encH);
                        if (session.Disposed || session.Generation != gen || _shuttingDown) return;

                        Dictionary<string, object> msg = new Dictionary<string, object>();
                        msg["type"] = "screenshot_translate_request";
                        msg["token"] = tokenId;
                        msg["engine"] = "vision_llm";
                        msg["width"] = encoded ? encW : origW;
                        msg["height"] = encoded ? encH : origH;
                        msg["blockedByBlacklist"] = blacklistedForVision;

                        if (encoded && !string.IsNullOrEmpty(base64))
                        {
                            msg["imageBase64"] = base64;
                            msg["imageMimeType"] = mimeType;
                        }
                        else
                        {
                            msg["error"] = "截图编码失败，请重试。";
                            if (_ocrAvailable)
                            {
                                msg["fallbackEngine"] = "local_ocr";
                            }
                        }
                        Emit(msg);
                    }
                }
                catch (Exception ex)
                {
                    if (!session.Disposed && session.Generation == gen && !_shuttingDown)
                    {
                        Dictionary<string, object> msg = new Dictionary<string, object>();
                        msg["type"] = "screenshot_translate_request";
                        msg["token"] = tokenId;
                        msg["engine"] = engine;
                        msg["width"] = origW;
                        msg["height"] = origH;
                        msg["blockedByBlacklist"] = blacklistedForVision;
                        msg["error"] = "截图处理失败：" + ex.Message;
                        Emit(msg);
                    }
                }
                finally
                {
                    HelperUtils.SafeDispose(workBmp);
                }
            });
            worker.SetApartmentState(ApartmentState.MTA);
            worker.IsBackground = true;
            worker.Start();
        }

        private void SendObsidianWindowProbe(string type, string probeId, IntPtr obsidianHwnd, Rectangle winBounds)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = type;
            msg["probeId"] = probeId;
            msg["hwnd"] = FormatHwnd(obsidianHwnd);
            if (winBounds.Width > 0 && winBounds.Height > 0)
            {
                msg["winX"] = winBounds.X;
                msg["winY"] = winBounds.Y;
                msg["winW"] = winBounds.Width;
                msg["winH"] = winBounds.Height;
            }
            Emit(msg);
        }

        private static bool TryGetClientScreenOrigin(IntPtr hwnd, out NativeMethods.POINT origin)
        {
            origin = new NativeMethods.POINT { X = 0, Y = 0 };
            return NativeMethods.ClientToScreen(hwnd, ref origin);
        }

        private Rectangle ResolveObsidianContentRectSync(IntPtr obsidianHwnd)
        {
            if (obsidianHwnd == IntPtr.Zero) return Rectangle.Empty;
            string probeId = Guid.NewGuid().ToString("N");
            PendingContentRectProbe pending = new PendingContentRectProbe();
            lock (_probeLock)
            {
                _pendingContentRectProbes[probeId] = pending;
            }
            try
            {
                Rectangle winRect;
                NativeMethods.TryGetVisibleWindowBounds(obsidianHwnd, out winRect);
                SendObsidianWindowProbe("obsidian_content_rect_probe", probeId, obsidianHwnd, winRect);

                NativeMethods.POINT origin;
                if (pending.Done.Wait(140) && pending.Ok && pending.Width >= 160 && pending.Height >= 120 &&
                    TryGetClientScreenOrigin(obsidianHwnd, out origin))
                {
                    return new Rectangle(origin.X + pending.ClientX, origin.Y + pending.ClientY, pending.Width, pending.Height);
                }
            }
            catch
            {
            }
            finally
            {
                lock (_probeLock)
                {
                    _pendingContentRectProbes.Remove(probeId);
                }
                HelperUtils.SafeDispose(pending.Done);
            }
            return Rectangle.Empty;
        }

        private List<Rectangle> ResolveObsidianSubRegionsSync(IntPtr obsidianHwnd, Rectangle winBounds)
        {
            List<Rectangle> screenRegions = new List<Rectangle>();
            if (obsidianHwnd == IntPtr.Zero) return screenRegions;

            string probeId = Guid.NewGuid().ToString("N");
            PendingObsidianRegionsProbe pending = new PendingObsidianRegionsProbe();
            lock (_probeLock)
            {
                _pendingRegionsProbes[probeId] = pending;
            }
            try
            {
                SendObsidianWindowProbe("obsidian_regions_probe", probeId, obsidianHwnd, winBounds);

                NativeMethods.POINT origin;
                if (pending.Done.Wait(180) && pending.ClientRegions.Count > 0 &&
                    TryGetClientScreenOrigin(obsidianHwnd, out origin))
                {
                    for (int i = 0; i < pending.ClientRegions.Count; i++)
                    {
                        Rectangle r = pending.ClientRegions[i];
                        screenRegions.Add(new Rectangle(origin.X + r.X, origin.Y + r.Y, r.Width, r.Height));
                    }
                }
            }
            catch
            {
            }
            finally
            {
                lock (_probeLock)
                {
                    _pendingRegionsProbes.Remove(probeId);
                }
                HelperUtils.SafeDispose(pending.Done);
            }
            return screenRegions;
        }

        private void EmitScreenshotResult(
            bool ok,
            bool cancelled,
            string mode,
            string savedPath,
            bool copiedToClipboard,
            int width,
            int height,
            string reason)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "screenshot_result";
            msg["ok"] = ok;
            msg["cancelled"] = cancelled;
            msg["mode"] = mode ?? "standard";
            msg["savedPath"] = savedPath ?? "";
            msg["copiedToClipboard"] = copiedToClipboard;
            msg["width"] = width;
            msg["height"] = height;
            msg["reason"] = reason ?? "";
            Emit(msg);
        }

        private void DismissAll(string reason)
        {
            Interlocked.Increment(ref _selectAllSeq);
            _previewMode = false;
            _copyInFlightToken = "";
            _draggedCardToken = "";
            _draggedCardAnchor = Rectangle.Empty;
            string activeCardToken = _card.Visible ? _card.ActiveTokenId : "";
            _pill.CloseHoverPopup();
            if (_pill.Visible) _pill.Hide();
            DisposeScreenshotSession();
            _card.ClearVolatileSourceAndHide();
            _tts.Stop();
            _engine.InvalidateActiveToken();
            _overlaySourceHwnd = IntPtr.Zero;

            if (!string.IsNullOrEmpty(activeCardToken) &&
                !string.Equals(activeCardToken, "preview", StringComparison.Ordinal) &&
                !activeCardToken.StartsWith("ocr-", StringComparison.Ordinal))
            {
                EmitCancelTranslation(activeCardToken, reason);
            }
        }

        private void OnTtsStateChanged(string state, string message, string target)
        {
            _uiCtx.Post(delegate
            {
                bool speaking = string.Equals(state, "speaking", StringComparison.OrdinalIgnoreCase);
                bool isSelectionTarget = string.IsNullOrEmpty(target) || string.Equals(target, "selection", StringComparison.Ordinal);
                _pill.SetSpeakingState(speaking && isSelectionTarget);
                _card.SetTtsState(state, target, message);

                if (!speaking && isSelectionTarget && _pill.Visible)
                {
                    SelectionToken tok = _engine.GetActiveTokenSnapshot();
                    if (tok != null && tok.ConsumedForAction)
                    {
                        _pill.Hide();
                        _engine.InvalidateActiveToken();
                    }
                }
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "tts_state";
                msg["state"] = state;
                msg["target"] = target ?? "";
                msg["message"] = message ?? "";
                Emit(msg);
            }, null);
        }

        private void OnSherpaStatusChanged(SherpaStatusInfo info)
        {
            if (info == null) return;
            _uiCtx.Post(delegate
            {
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "sherpa_status";
                msg["ready"] = info.Ready;
                msg["loaded"] = info.Loaded;
                msg["modelId"] = info.ModelId ?? "";
                msg["numSpeakers"] = info.NumSpeakers;
                msg["sampleRate"] = info.SampleRate;
                msg["error"] = info.Error ?? "";
                Emit(msg);
            }, null);
        }

        private void StartStdinReader()
        {
            Thread t = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        try
                        {
                            Dictionary<string, object> cmd = _json.Deserialize<Dictionary<string, object>>(trimmed);
                            if (cmd != null)
                            {
                                string msgType = HelperUtils.GetString(cmd, "type", "");
                                // Resolve synchronous Obsidian Tier-0 probes directly on reader thread to avoid UI deadlock.
                                if (string.Equals(msgType, "obsidian_content_rect_result", StringComparison.Ordinal))
                                {
                                    HandleObsidianContentRectResult(cmd);
                                    continue;
                                }
                                if (string.Equals(msgType, "obsidian_regions_result", StringComparison.Ordinal))
                                {
                                    HandleObsidianRegionsResult(cmd);
                                    continue;
                                }
                                if (string.Equals(msgType, "translation_delta", StringComparison.Ordinal))
                                {
                                    EnqueueCoalescedDelta(
                                        HelperUtils.GetString(cmd, "token", ""),
                                        HelperUtils.GetString(cmd, "delta", ""));
                                    continue;
                                }
                                lock (_deltaLock)
                                {
                                    _coalescingTailBatch = null;
                                }
                                _uiCtx.Post(delegate { HandleCommandOnUi(cmd); }, null);
                            }
                        }
                        catch { }
                    }
                }
                catch { }
                finally
                {
                    _uiCtx.Post(delegate { Shutdown(); }, null);
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void HandleObsidianContentRectResult(Dictionary<string, object> cmd)
        {
            string pid = HelperUtils.GetString(cmd, "probeId", "");
            lock (_probeLock)
            {
                PendingContentRectProbe pending;
                if (_pendingContentRectProbes.TryGetValue(pid, out pending) && pending != null)
                {
                    pending.Ok = HelperUtils.GetBool(cmd, "ok", false);
                    pending.ClientX = HelperUtils.GetInt(cmd, "clientX", 0);
                    pending.ClientY = HelperUtils.GetInt(cmd, "clientY", 0);
                    pending.Width = HelperUtils.GetInt(cmd, "width", 0);
                    pending.Height = HelperUtils.GetInt(cmd, "height", 0);
                    try { pending.Done.Set(); } catch { }
                }
            }
        }

        private void HandleObsidianRegionsResult(Dictionary<string, object> cmd)
        {
            string pid = HelperUtils.GetString(cmd, "probeId", "");
            lock (_probeLock)
            {
                PendingObsidianRegionsProbe pendingReg;
                if (_pendingRegionsProbes.TryGetValue(pid, out pendingReg) && pendingReg != null)
                {
                    object rawRegs;
                    if (cmd.TryGetValue("regions", out rawRegs) && rawRegs != null && !(rawRegs is string))
                    {
                        System.Collections.IEnumerable regSeq = rawRegs as System.Collections.IEnumerable;
                        if (regSeq != null)
                        {
                            foreach (object regObj in regSeq)
                            {
                                Dictionary<string, object> item = regObj as Dictionary<string, object>;
                                if (item == null) continue;
                                int rx = HelperUtils.GetInt(item, "x", 0);
                                int ry = HelperUtils.GetInt(item, "y", 0);
                                int rw = HelperUtils.GetInt(item, "w", 0);
                                int rh = HelperUtils.GetInt(item, "h", 0);
                                if (rw >= 24 && rh >= 24)
                                {
                                    pendingReg.ClientRegions.Add(new Rectangle(rx, ry, rw, rh));
                                }
                            }
                        }
                    }
                    try { pendingReg.Done.Set(); } catch { }
                }
            }
        }

        private void EnqueueCoalescedDelta(string token, string delta)
        {
            if (string.IsNullOrEmpty(delta)) return;
            bool needPost = false;
            lock (_deltaLock)
            {
                if (_coalescingTailBatch != null && string.Equals(_coalescingTailBatch.Token, token, StringComparison.Ordinal))
                {
                    _coalescingTailBatch.Text.Append(delta);
                }
                else
                {
                    PendingDeltaBatch batch = new PendingDeltaBatch();
                    batch.Token = token ?? "";
                    batch.Text = new StringBuilder(delta);
                    _pendingDeltaBatches.Enqueue(batch);
                    _coalescingTailBatch = batch;
                    needPost = true;
                }
            }
            if (needPost)
            {
                _uiCtx.Post(delegate { FlushNextDeltaBatchOnUi(); }, null);
            }
        }

        private void FlushNextDeltaBatchOnUi()
        {
            if (_shuttingDown) return;
            PendingDeltaBatch batch = null;
            lock (_deltaLock)
            {
                if (_pendingDeltaBatches.Count > 0)
                {
                    batch = _pendingDeltaBatches.Dequeue();
                    if (ReferenceEquals(_coalescingTailBatch, batch))
                    {
                        _coalescingTailBatch = null;
                    }
                }
            }
            if (batch != null)
            {
                _card.AppendDelta(batch.Token, batch.Text.ToString());
            }
        }

        private void HandleCommandOnUi(Dictionary<string, object> cmd)
        {
            string type = HelperUtils.GetString(cmd, "type", "");
            switch (type)
            {
                case "configure":
                    ApplyConfiguration(cmd);
                    break;
                case "obsidian_probe_result":
                    HandleObsidianProbeResult(cmd);
                    break;
                case "obsidian_gesture":
                    HandleObsidianGestureCommand(cmd);
                    break;
                case "translation_start":
                    HandleTranslationStart(cmd);
                    break;
                case "copy_text":
                    HandleCopyTextCommand(cmd);
                    break;
                case "start_screenshot":
                    StartScreenshotCapture(false);
                    break;
                case "start_screenshot_translate":
                    StartScreenshotCapture(true);
                    break;
                case "show_quick_toolbar":
                    ShowContextlessToolbarAt(Cursor.Position, "hotkey");
                    break;
                case "pause_hotkey":
                    _hotkeyPaused = HelperUtils.GetBool(cmd, "paused", false);
                    _floatingHotkeyLatched = false;
                    break;
                case "sync_card_hwnds":
                    RebuildFloatingCardHwnds(cmd.ContainsKey("hwnds") ? cmd["hwnds"] : null);
                    break;
                case "focus_hwnd":
                    HandleFocusHwndCommand(cmd);
                    break;
                case "set_topmost":
                    HandleSetTopmostCommand(cmd);
                    break;
                case "pick_folder":
                    HandlePickFolderCommand(cmd);
                    break;
                case "translation_delta":
                    _card.AppendDelta(HelperUtils.GetString(cmd, "token", ""), HelperUtils.GetString(cmd, "delta", ""));
                    break;
                case "translation_status":
                    _card.SetStatus(HelperUtils.GetString(cmd, "token", ""), HelperUtils.GetString(cmd, "status", ""));
                    break;
                case "translation_done":
                    _card.CompleteTranslation(HelperUtils.GetString(cmd, "token", ""), HelperUtils.GetString(cmd, "text", ""), HelperUtils.GetBool(cmd, "truncated", false));
                    break;
                case "translation_error":
                    HandleTranslationError(cmd);
                    break;
                case "obsidian_replace_done":
                    HandleObsidianReplaceDone(cmd);
                    break;
                case "speak":
                    _tts.Speak(
                        HelperUtils.GetString(cmd, "text", ""),
                        HelperUtils.GetString(cmd, "voice", _config.TtsVoice),
                        HelperUtils.GetInt(cmd, "rate", _config.TtsRate),
                        HelperUtils.GetInt(cmd, "volume", _config.TtsVolume),
                        HelperUtils.GetString(cmd, "target", "selection"));
                    break;
                case "stop_speak":
                    _tts.Stop();
                    break;
                case "unload_sherpa":
                    _tts.UnloadSherpa();
                    break;
                case "dismiss":
                    DismissAll("host-dismiss");
                    break;
                case "preview_ui":
                    ShowUiPreview();
                    break;
                case "self_test":
                    EmitSelfTest();
                    break;
                case "shutdown":
                    Shutdown();
                    break;
            }
        }

        private void HandleTranslationStart(Dictionary<string, object> cmd)
        {
            string token = HelperUtils.GetString(cmd, "token", "");
            string sourceText = HelperUtils.GetString(cmd, "sourceText", "");
            string sourceLabel = HelperUtils.GetString(cmd, "sourceLabel", "自动检测");
            string targetCode = HelperUtils.GetString(cmd, "targetCode", "zh-Hans");
            string targetLabel = HelperUtils.GetString(cmd, "targetLabel", "简体中文");
            bool canReplace = HelperUtils.GetBool(cmd, "canReplace", false);
            string mode = HelperUtils.GetString(cmd, "mode", "translate");

            // Dedicated screenshot translation branch (never dereferences SelectionToken).
            if (_screenshotSession != null && string.Equals(_screenshotSession.TokenId, token, StringComparison.Ordinal))
            {
                if (NativeMethods.IsWorkstationLocked())
                {
                    DisposeScreenshotSession();
                    _card.ClearVolatileSourceAndHide();
                    EmitCancelTranslation(token, "workstation-locked");
                    return;
                }
                string screenshotEngine = HelperUtils.GetString(cmd, "screenshotEngine", _screenshotSession.Engine);
                if (string.IsNullOrEmpty(screenshotEngine))
                {
                    screenshotEngine = _screenshotSession.Engine;
                }
                bool defaultAllowSwitch = IsEngineSwitchAllowed(_screenshotSession, screenshotEngine);
                bool allowEngineSwitch = cmd.ContainsKey("allowEngineSwitch")
                    ? HelperUtils.GetBool(cmd, "allowEngineSwitch", defaultAllowSwitch)
                    : defaultAllowSwitch;
                if (_screenshotSession.BlacklistedForVision &&
                    string.Equals(screenshotEngine, "local_ocr", StringComparison.Ordinal))
                {
                    allowEngineSwitch = false;
                }
                string effectiveSourceText = !string.IsNullOrEmpty(sourceText)
                    ? sourceText
                    : (string.Equals(screenshotEngine, "local_ocr", StringComparison.Ordinal) ? (_screenshotSession.OcrText ?? "") : "");
                _overlaySourceHwnd = IntPtr.Zero;
                _pill.Hide();
                _card.BeginTranslation(
                    token,
                    _screenshotSession.AnchorRect,
                    sourceLabel,
                    targetCode,
                    targetLabel,
                    false,
                    effectiveSourceText,
                    mode,
                    true,
                    screenshotEngine,
                    allowEngineSwitch);
                return;
            }

            SelectionToken tok = _engine.GetActiveTokenSnapshot();
            IntPtr fg = NativeMethods.GetForegroundWindow();
            IntPtr menuHwnd = _card.SpeakMenuHandle;
            bool fgAllowed = tok != null &&
                             fg != IntPtr.Zero &&
                             (fg == tok.Hwnd ||
                              fg == _card.Handle ||
                              (menuHwnd != IntPtr.Zero && fg == menuHwnd));
            if (tok == null ||
                !_engine.IsTokenActive(token) ||
                !string.Equals(tok.TokenId, token, StringComparison.Ordinal) ||
                NativeMethods.IsWorkstationLocked() ||
                !fgAllowed)
            {
                if (_card.Visible && string.Equals(_card.ActiveTokenId, token, StringComparison.Ordinal))
                {
                    _card.ShowError(token, "当前选区已失效，请重新划选。", true, "none");
                }
                EmitCancelTranslation(token, "stale-before-card");
                return;
            }
            _overlaySourceHwnd = tok.Hwnd;
            _pill.Hide();
            Rectangle cardAnchor = ResolveCardAnchor(token, tok.AnchorRect);
            _card.BeginTranslation(token, cardAnchor, sourceLabel, targetCode, targetLabel, canReplace, sourceText, mode);
        }

        private void HandleCopyTextCommand(Dictionary<string, object> cmd)
        {
            string token = HelperUtils.GetString(cmd, "token", "");
            string text = HelperUtils.GetString(cmd, "text", "");
            if (string.Equals(_copyInFlightToken, token, StringComparison.Ordinal))
            {
                _copyInFlightToken = "";
            }
            SelectionToken activeTok = _engine.GetActiveTokenSnapshot();
            string trigger = activeTok != null ? activeTok.Trigger : "none";
            string editability = activeTok != null ? activeTok.Editability : "unknown";
            if (!_pill.Visible ||
                !string.Equals(token, _pill.ActiveTokenId, StringComparison.Ordinal) ||
                !_engine.IsTokenActive(token) ||
                NativeMethods.IsWorkstationLocked())
            {
                if (_pill.Visible && string.Equals(token, _pill.ActiveTokenId, StringComparison.Ordinal))
                {
                    DismissPillAndTokenIfNoCard();
                }
                EmitDiagnostic("rejected", "stale-or-locked-copy", "obsidian", trigger, "obsidian", editability);
                return;
            }
            if (string.IsNullOrEmpty(text))
            {
                DismissPillAndTokenIfNoCard();
                EmitDiagnostic("copy", "empty-selection", "obsidian", trigger, "obsidian", editability);
                return;
            }
            CompleteCopyAction(text, "obsidian", trigger, "obsidian", editability);
        }

        private void HandlePickFolderCommand(Dictionary<string, object> cmd)
        {
            string reqId = HelperUtils.GetString(cmd, "requestId", "");
            string initialDir = HelperUtils.GetString(cmd, "initialDir", "");
            if (Interlocked.CompareExchange(ref _folderPickerInFlight, 1, 0) != 0)
            {
                EmitFolderPicked(reqId, null);
                return;
            }
            Thread pickThread = new Thread(delegate()
            {
                string picked = null;
                try
                {
                    picked = CaptureEngine.PickFolderDialog(initialDir);
                }
                catch { }
                finally
                {
                    Interlocked.Exchange(ref _folderPickerInFlight, 0);
                }
                EmitFolderPicked(reqId, picked);
            });
            pickThread.SetApartmentState(ApartmentState.STA);
            pickThread.IsBackground = true;
            pickThread.Start();
        }

        private void HandleTranslationError(Dictionary<string, object> cmd)
        {
            string errToken = HelperUtils.GetString(cmd, "token", "");
            string errText = HelperUtils.GetString(cmd, "error", "翻译失败");
            string errMode = HelperUtils.GetString(cmd, "mode", "translate");
            string errAction = HelperUtils.GetString(cmd, "errorAction", "none");
            string fallbackEngine = HelperUtils.GetString(cmd, "fallbackEngine", "");
            string settingsTab = HelperUtils.GetString(cmd, "settingsTab", "translation");

            if (_screenshotSession != null && string.Equals(_screenshotSession.TokenId, errToken, StringComparison.Ordinal))
            {
                if (NativeMethods.IsWorkstationLocked())
                {
                    DisposeScreenshotSession();
                    _card.ClearVolatileSourceAndHide();
                    return;
                }
                if (_screenshotSession.BlacklistedForVision &&
                    string.Equals(fallbackEngine, "vision_llm", StringComparison.Ordinal))
                {
                    fallbackEngine = "";
                    if (string.Equals(errAction, "switch_engine", StringComparison.Ordinal))
                    {
                        errAction = "none";
                    }
                }
                if (!_card.Visible || !string.Equals(_card.ActiveTokenId, errToken, StringComparison.Ordinal))
                {
                    _overlaySourceHwnd = IntPtr.Zero;
                    _pill.Hide();
                    _card.BeginScreenshotPending(
                        errToken,
                        _screenshotSession.AnchorRect,
                        "失败",
                        _screenshotSession.Engine,
                        IsEngineSwitchAllowed(_screenshotSession, _screenshotSession.Engine));
                }
                _card.ShowError(errToken, errText, false, errAction, fallbackEngine, settingsTab);
                return;
            }

            if (!_card.Visible || !string.Equals(_card.ActiveTokenId, errToken, StringComparison.Ordinal))
            {
                SelectionToken activeTok = _engine.GetActiveTokenSnapshot();
                if (!string.IsNullOrEmpty(errToken) &&
                    activeTok != null &&
                    string.Equals(activeTok.TokenId, errToken, StringComparison.Ordinal) &&
                    !NativeMethods.IsWorkstationLocked())
                {
                    _overlaySourceHwnd = activeTok.Hwnd;
                    _pill.Hide();
                    Rectangle errAnchor = ResolveCardAnchor(errToken, activeTok.AnchorRect);
                    _card.BeginTranslation(errToken, errAnchor, "检测失败", "zh-Hans", "简体中文", false, "", errMode);
                    _card.ShowError(errToken, errText, true, "none", "", settingsTab);
                    return;
                }
            }
            _card.ShowError(errToken, errText, false, errAction, fallbackEngine, settingsTab);
        }

        private void HandleObsidianReplaceDone(Dictionary<string, object> cmd)
        {
            string token = HelperUtils.GetString(cmd, "token", "");
            bool ok = HelperUtils.GetBool(cmd, "ok", false);
            _engine.EndReplace(token, ok);
            if (ok)
            {
                _card.ClearVolatileSourceAndHide();
                _overlaySourceHwnd = IntPtr.Zero;
            }
            else
            {
                _card.ShowReplaceError(HelperUtils.GetString(cmd, "reason", "无法替换"));
            }
        }

        private void ApplyConfiguration(Dictionary<string, object> cmd)
        {
            _config.Enabled = HelperUtils.GetBool(cmd, "enabled", _config.Enabled);
            _config.DragEnabled = HelperUtils.GetBool(cmd, "dragEnabled", _config.DragEnabled);
            _config.DblClickEnabled = HelperUtils.GetBool(cmd, "dblClickEnabled", _config.DblClickEnabled);
            _config.SelectAllToolbarEnabled = HelperUtils.GetBool(cmd, "selectAllToolbarEnabled", _config.SelectAllToolbarEnabled);
            if (!_config.SelectAllToolbarEnabled)
            {
                Interlocked.Increment(ref _selectAllSeq);
            }
            _config.CompatFallbackEnabled = HelperUtils.GetBool(cmd, "compatFallbackEnabled", _config.CompatFallbackEnabled);
            _config.TtsVoice = HelperUtils.GetString(cmd, "ttsVoice", _config.TtsVoice);
            _config.TtsRate = HelperUtils.GetInt(cmd, "ttsRate", _config.TtsRate);
            _config.TtsVolume = HelperUtils.GetInt(cmd, "ttsVolume", _config.TtsVolume);
            if (cmd.ContainsKey("sherpaTts"))
            {
                _tts.ConfigureSherpa(ParseSherpaSpec(cmd["sherpaTts"] as Dictionary<string, object>));
            }
            _config.ToolbarScale = ScaleBounds.ClampToolbar(HelperUtils.GetInt(cmd, "toolbarScale", _config.ToolbarScale));
            _config.TranslationFontScale = ScaleBounds.ClampFont(HelperUtils.GetInt(cmd, "translationFontScale", _config.TranslationFontScale));
            _config.ToolbarFontBold = HelperUtils.GetBool(cmd, "toolbarFontBold", _config.ToolbarFontBold);
            _config.ToolbarTextColor = HelperUtils.GetString(cmd, "toolbarTextColor", _config.ToolbarTextColor);
            if (cmd.ContainsKey("toolbarOrder"))
            {
                List<string> rawOrder = HelperUtils.GetStringList(cmd["toolbarOrder"]);
                _config.ToolbarOrder = ActionPillForm.NormalizeButtonOrder(rawOrder);
            }
            _config.ToolbarHoverEnabled = HelperUtils.GetBool(cmd, "toolbarHoverEnabled", _config.ToolbarHoverEnabled);
            if (cmd.ContainsKey("toolbarHoverMap"))
            {
                Dictionary<string, object> rawHoverMap = cmd["toolbarHoverMap"] as Dictionary<string, object>;
                if (rawHoverMap != null)
                {
                    _config.ToolbarHoverMap = ActionPillForm.NormalizeHoverMap(rawHoverMap);
                }
            }
            _config.ScreenshotSaveDir = HelperUtils.GetString(cmd, "screenshotSaveDir", _config.ScreenshotSaveDir);
            _config.ScreenshotWindowFocusEnabled = HelperUtils.GetBool(cmd, "screenshotWindowFocusEnabled", _config.ScreenshotWindowFocusEnabled);
            _config.ScreenshotHotkey = HelperUtils.GetString(cmd, "screenshotHotkey", _config.ScreenshotHotkey);
            _config.ScreenshotHotkeyCtrl = HelperUtils.GetBool(cmd, "screenshotHotkeyCtrl", _config.ScreenshotHotkeyCtrl);
            _config.ScreenshotHotkeyAlt = HelperUtils.GetBool(cmd, "screenshotHotkeyAlt", _config.ScreenshotHotkeyAlt);
            _config.ScreenshotHotkeyShift = HelperUtils.GetBool(cmd, "screenshotHotkeyShift", _config.ScreenshotHotkeyShift);
            _config.ScreenshotHotkeyWin = HelperUtils.GetBool(cmd, "screenshotHotkeyWin", _config.ScreenshotHotkeyWin);
            _config.ScreenshotHotkeyVk = HelperUtils.GetInt(cmd, "screenshotHotkeyVk", _config.ScreenshotHotkeyVk);
            if (!IsValidGlobalHotkey(
                _config.ScreenshotHotkeyCtrl,
                _config.ScreenshotHotkeyAlt,
                _config.ScreenshotHotkeyShift,
                _config.ScreenshotHotkeyWin,
                _config.ScreenshotHotkeyVk))
            {
                _config.ScreenshotHotkey = "Ctrl+Shift+A";
                _config.ScreenshotHotkeyCtrl = true;
                _config.ScreenshotHotkeyAlt = false;
                _config.ScreenshotHotkeyShift = true;
                _config.ScreenshotHotkeyWin = false;
                _config.ScreenshotHotkeyVk = 0x41;
            }
            _config.ScreenshotHotkeyDirectCapture = HelperUtils.GetBool(cmd, "screenshotHotkeyDirectCapture", _config.ScreenshotHotkeyDirectCapture);
            _config.ScreenshotTranslateEngine = HelperUtils.GetString(cmd, "screenshotTranslateEngine", _config.ScreenshotTranslateEngine);
            _config.ScreenshotOcrLanguage = HelperUtils.GetString(cmd, "screenshotOcrLanguage", _config.ScreenshotOcrLanguage);
            _config.ScreenshotTranslateSaveImage = HelperUtils.GetBool(cmd, "screenshotTranslateSaveImage", _config.ScreenshotTranslateSaveImage);
            _config.ScreenshotTranslateHotkey = HelperUtils.GetString(cmd, "screenshotTranslateHotkey", _config.ScreenshotTranslateHotkey);
            _config.ScreenshotTranslateHotkeyCtrl = HelperUtils.GetBool(cmd, "screenshotTranslateHotkeyCtrl", _config.ScreenshotTranslateHotkeyCtrl);
            _config.ScreenshotTranslateHotkeyAlt = HelperUtils.GetBool(cmd, "screenshotTranslateHotkeyAlt", _config.ScreenshotTranslateHotkeyAlt);
            _config.ScreenshotTranslateHotkeyShift = HelperUtils.GetBool(cmd, "screenshotTranslateHotkeyShift", _config.ScreenshotTranslateHotkeyShift);
            _config.ScreenshotTranslateHotkeyWin = HelperUtils.GetBool(cmd, "screenshotTranslateHotkeyWin", _config.ScreenshotTranslateHotkeyWin);
            _config.ScreenshotTranslateHotkeyVk = HelperUtils.GetInt(cmd, "screenshotTranslateHotkeyVk", _config.ScreenshotTranslateHotkeyVk);
            if (!IsValidGlobalHotkey(
                _config.ScreenshotTranslateHotkeyCtrl,
                _config.ScreenshotTranslateHotkeyAlt,
                _config.ScreenshotTranslateHotkeyShift,
                _config.ScreenshotTranslateHotkeyWin,
                _config.ScreenshotTranslateHotkeyVk))
            {
                _config.ScreenshotTranslateHotkeyVk = 0;
            }
            _config.PrimaryTargetLanguage = HelperUtils.GetString(cmd, "primaryTargetLanguage", _config.PrimaryTargetLanguage);
            _config.SecondaryTargetLanguage = HelperUtils.GetString(cmd, "secondaryTargetLanguage", _config.SecondaryTargetLanguage);
            _config.AltRightClickToolbarEnabled = HelperUtils.GetBool(cmd, "altRightClickToolbarEnabled", _config.AltRightClickToolbarEnabled);
            _config.FloatingHotkeyEnabled = HelperUtils.GetBool(cmd, "floatingHotkeyEnabled", _config.FloatingHotkeyEnabled);
            _config.FloatingHotkey = HelperUtils.GetString(cmd, "floatingHotkey", _config.FloatingHotkey);
            _config.FloatingHotkeyCtrl = HelperUtils.GetBool(cmd, "floatingHotkeyCtrl", _config.FloatingHotkeyCtrl);
            _config.FloatingHotkeyAlt = HelperUtils.GetBool(cmd, "floatingHotkeyAlt", _config.FloatingHotkeyAlt);
            _config.FloatingHotkeyShift = HelperUtils.GetBool(cmd, "floatingHotkeyShift", _config.FloatingHotkeyShift);
            _config.FloatingHotkeyWin = HelperUtils.GetBool(cmd, "floatingHotkeyWin", _config.FloatingHotkeyWin);
            _config.FloatingHotkeyVk = HelperUtils.GetInt(cmd, "floatingHotkeyVk", _config.FloatingHotkeyVk);
            if (!IsValidGlobalHotkey(
                _config.FloatingHotkeyCtrl,
                _config.FloatingHotkeyAlt,
                _config.FloatingHotkeyShift,
                _config.FloatingHotkeyWin,
                _config.FloatingHotkeyVk))
            {
                _config.FloatingHotkeyVk = 0;
            }
            _floatingHotkeyLatched = false;
            if (cmd.ContainsKey("floatingBypassProcesses"))
            {
                ReplaceNormalizedProcessSet(_config.FloatingBypassProcesses, cmd["floatingBypassProcesses"]);
            }
            _config.Theme = HelperUtils.GetString(cmd, "theme", _config.Theme);
            _config.SkinId = HelperUtils.GetString(cmd, "skinId", "default");
            Dictionary<string, object> skinPaletteDict = null;
            object rawSkinPalette;
            if (cmd.TryGetValue("skinPalette", out rawSkinPalette))
            {
                skinPaletteDict = rawSkinPalette as Dictionary<string, object>;
            }
            _config.ActivePalette = ThemePalette.FromSkinDictionary(skinPaletteDict, _config.SkinId, _config.Theme);

            if (cmd.ContainsKey("blacklist"))
            {
                ReplaceNormalizedProcessSet(_config.Blacklist, cmd["blacklist"]);
            }
            if (cmd.ContainsKey("terminals"))
            {
                ReplaceNormalizedProcessSet(_config.Terminals, cmd["terminals"]);
            }
            if (cmd.ContainsKey("languages"))
            {
                List<LanguageOption> langs = ParseLanguages(cmd["languages"]);
                if (langs != null && langs.Count > 0)
                {
                    _config.Languages = langs;
                    _card.SetLanguages(langs);
                }
            }

            _pill.ApplyScale(_config.ToolbarScale);
            _pill.ApplyButtonOrder(_config.ToolbarOrder);
            _pill.ApplyHoverConfig(_config.ToolbarHoverEnabled, _config.ToolbarHoverMap);
            _card.ApplyScale(_config.ToolbarScale, _config.TranslationFontScale);
            ThemePalette activePalette = _config.ActivePalette ?? ThemePalette.ForTheme(_config.Theme);
            _pill.ApplyPalette(activePalette);
            _pill.ApplyTypography(_config.ToolbarFontBold, _config.ToolbarTextColor);
            _card.ApplyPalette(activePalette);
            PositionPreviewPillRelativeToCard();
            _lastCheckedFgHwnd = IntPtr.Zero;
            if (!_config.Enabled)
            {
                DismissAll("disabled");
            }
        }

        private static void ReplaceNormalizedProcessSet(HashSet<string> target, object rawValue)
        {
            List<string> items = HelperUtils.GetStringList(rawValue);
            if (items == null) return;
            target.Clear();
            for (int i = 0; i < items.Count; i++)
            {
                string v = items[i].Trim().ToLowerInvariant();
                if (v.EndsWith(".exe")) v = v.Substring(0, v.Length - 4);
                if (v.Length > 0) target.Add(v);
            }
        }

        private void RebuildFloatingCardHwnds(object rawValue)
        {
            _floatingCardHwnds.Clear();
            if (rawValue == null || rawValue is string) return;
            System.Collections.IEnumerable seq = rawValue as System.Collections.IEnumerable;
            if (seq == null) return;
            foreach (object item in seq)
            {
                long val;
                if (TryParseHwndLong(item, out val) && val != 0 && IsOwnedObsidianWindow(new IntPtr(val)))
                {
                    _floatingCardHwnds.Add(val);
                }
            }
        }

        private void HandleFocusHwndCommand(Dictionary<string, object> cmd)
        {
            long hwndVal = GetLongFromCmd(cmd, "hwnd", 0);
            if (hwndVal == 0) return;
            IntPtr targetHwnd = new IntPtr(hwndVal);
            if (!IsOwnedObsidianWindow(targetHwnd)) return;
            bool? topmost = null;
            if (cmd.ContainsKey("topmost") && cmd["topmost"] != null)
            {
                topmost = HelperUtils.GetBool(cmd, "topmost", false);
            }
            NativeMethods.FocusWindowRobust(targetHwnd, topmost);
        }

        private void HandleSetTopmostCommand(Dictionary<string, object> cmd)
        {
            long hwndVal = GetLongFromCmd(cmd, "hwnd", 0);
            if (hwndVal == 0) return;
            IntPtr targetHwnd = new IntPtr(hwndVal);
            if (!IsOwnedObsidianWindow(targetHwnd)) return;
            bool topmost = HelperUtils.GetBool(cmd, "topmost", false);
            NativeMethods.SetWindowPos(
                targetHwnd,
                topmost ? NativeMethods.HWND_TOPMOST : NativeMethods.HWND_NOTOPMOST,
                0, 0, 0, 0,
                NativeMethods.SWP_NOMOVE | NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOACTIVATE);
        }

        private static bool TryParseHwndLong(object raw, out long val)
        {
            val = 0;
            if (raw == null) return false;
            if (raw is double)
            {
                double d = (double)raw;
                if (double.IsNaN(d) || double.IsInfinity(d)) return false;
            }
            else if (raw is float)
            {
                float f = (float)raw;
                if (float.IsNaN(f) || float.IsInfinity(f)) return false;
            }
            try
            {
                val = Convert.ToInt64(raw);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static long GetLongFromCmd(Dictionary<string, object> cmd, string key, long fallback)
        {
            object raw;
            long val;
            if (cmd != null && cmd.TryGetValue(key, out raw) && TryParseHwndLong(raw, out val))
            {
                return val;
            }
            return fallback;
        }

        private void EmitFloatingHotkeyFired(IntPtr fgHwnd, uint tick)
        {
            if (_shuttingDown) return;
            if (_pill.Visible)
            {
                DismissPillAndTokenIfNoCard();
            }
            string fgProc = fgHwnd != IntPtr.Zero ? NativeMethods.GetProcessNameForWindow(fgHwnd) : "";
            bool clipboardExcluded =
                (_fmtExcludeMonitor != 0 && NativeMethods.IsClipboardFormatAvailable(_fmtExcludeMonitor)) ||
                (_fmtViewerIgnore != 0 && NativeMethods.IsClipboardFormatAvailable(_fmtViewerIgnore));
            bool hasRichFormat =
                (_fmtHtml != 0 && NativeMethods.IsClipboardFormatAvailable(_fmtHtml)) ||
                (_fmtRtf != 0 && NativeMethods.IsClipboardFormatAvailable(_fmtRtf));

            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "floating_hotkey_fired";
            msg["fgProcess"] = fgProc ?? "";
            msg["fgHwnd"] = fgHwnd.ToInt64();
            msg["clipboardExcluded"] = clipboardExcluded;
            msg["hasRichFormat"] = hasRichFormat;
            msg["tick"] = tick;
            Emit(msg);
        }

        private void EmitFloatingCardZoom(long hwnd, int delta)
        {
            if (_shuttingDown) return;
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "floating_card_zoom";
            msg["hwnd"] = hwnd;
            msg["delta"] = delta;
            Emit(msg);
        }

        private static SherpaTtsSpec ParseSherpaSpec(Dictionary<string, object> st)
        {
            if (st == null || !HelperUtils.GetBool(st, "enabled", false))
            {
                return new SherpaTtsSpec();
            }
            SherpaTtsSpec spec = new SherpaTtsSpec();
            spec.Enabled = true;
            spec.ModelId = HelperUtils.GetString(st, "modelId", "");
            spec.RuntimeDir = HelperUtils.GetString(st, "runtimeDir", "");
            spec.Family = HelperUtils.GetString(st, "family", "vits");
            spec.ModelPath = HelperUtils.GetString(st, "modelPath", "");
            spec.VoicesPath = HelperUtils.GetString(st, "voicesPath", "");
            spec.TokensPath = HelperUtils.GetString(st, "tokensPath", "");
            spec.DataDir = HelperUtils.GetString(st, "dataDir", "");
            spec.LexiconPath = HelperUtils.GetString(st, "lexiconPath", "");
            spec.VocoderPath = HelperUtils.GetString(st, "vocoderPath", "");
            spec.RuleFsts = HelperUtils.GetString(st, "ruleFsts", "");
            spec.RuleFars = HelperUtils.GetString(st, "ruleFars", "");
            spec.SpeakerId = HelperUtils.GetInt(st, "speakerId", -1);
            spec.ZhSpeakerId = HelperUtils.GetInt(st, "zhSpeakerId", 0);
            spec.EnSpeakerId = HelperUtils.GetInt(st, "enSpeakerId", 0);
            spec.Threads = HelperUtils.GetInt(st, "threads", 2);
            spec.IdleUnloadSec = HelperUtils.GetInt(st, "idleUnloadSec", 300);
            return spec;
        }

        private static List<LanguageOption> ParseLanguages(object rawValue)
        {
            if (rawValue == null || rawValue is string) return null;
            System.Collections.IEnumerable langSeq = rawValue as System.Collections.IEnumerable;
            if (langSeq == null) return null;
            List<LanguageOption> langs = new List<LanguageOption>();
            foreach (object rawLang in langSeq)
            {
                Dictionary<string, object> item = rawLang as Dictionary<string, object>;
                if (item == null) continue;
                string code = HelperUtils.GetString(item, "code", "");
                string label = HelperUtils.GetString(item, "label", code);
                if (code.Length > 0) langs.Add(new LanguageOption(code, label));
            }
            return langs;
        }

        private void PositionPreviewPillRelativeToCard()
        {
            if (!_previewMode || !_pill.Visible || !_card.Visible) return;
            _pill.CloseHoverPopup();
            Rectangle wa = Screen.FromPoint(_card.Location).WorkingArea;
            int pillX = Math.Max(wa.Left + 8, Math.Min(wa.Right - _pill.Width - 8, _card.Left));
            int pillY = _card.Top - _pill.Height - 10;
            if (pillY < wa.Top + 8)
            {
                pillY = Math.Min(wa.Bottom - _pill.Height - 8, _card.Bottom + 10);
            }
            _pill.ShowTopMostNoActivate(new Point(pillX, pillY));
        }

        private void ShowUiPreview()
        {
            DisposeScreenshotSession();
            _engine.InvalidateActiveToken();
            _previewMode = true;
            _overlaySourceHwnd = NativeMethods.GetForegroundWindow();
            Point cursor = Cursor.Position;
            Rectangle anchor = new Rectangle(cursor.X, cursor.Y, 4, 24);
            _card.ShowPreview(anchor);
            _pill.ShowForOffer("preview", anchor);
            PositionPreviewPillRelativeToCard();
        }

        private void EmitReady()
        {
            List<Dictionary<string, object>> voices = new List<Dictionary<string, object>>();
            List<VoiceDescriptor> list = _tts.GetVoices();
            for (int i = 0; i < list.Count; i++)
            {
                Dictionary<string, object> v = new Dictionary<string, object>();
                v["name"] = list[i].Name;
                v["culture"] = list[i].Culture;
                v["gender"] = list[i].Gender;
                voices.Add(v);
            }
            _ocrLanguages = WinRtOcrBridge.GetAvailableLanguagesSafe();
            _ocrAvailable = _ocrLanguages != null && _ocrLanguages.Count > 0;

            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "ready";
            msg["pid"] = Process.GetCurrentProcess().Id;
            msg["version"] = "2.0.0";
            msg["mouseHookActive"] = _mouseHook != IntPtr.Zero;
            msg["kbdHookActive"] = _kbdHook != IntPtr.Zero;
            msg["defaultPicturesDir"] = NativeMethods.GetPicturesFolderPath();
            msg["voices"] = voices;
            msg["ocrAvailable"] = _ocrAvailable;
            msg["ocrLanguages"] = _ocrLanguages ?? new List<string>();
            Emit(msg);
        }

        private void EmitSelfTest()
        {
            IntPtr fg = NativeMethods.GetForegroundWindow();
            string procName = NativeMethods.GetProcessNameForWindow(fg);
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "self_test_result";
            msg["pid"] = Process.GetCurrentProcess().Id;
            msg["mouseHookActive"] = _mouseHook != IntPtr.Zero;
            msg["kbdHookActive"] = _kbdHook != IntPtr.Zero;
            msg["foregroundProcess"] = procName;
            msg["foregroundBlacklisted"] = SelectionEngine.IsBlacklisted(_config, procName);
            msg["foregroundTerminal"] = SelectionEngine.IsTerminal(_config, procName);
            msg["voiceCount"] = _tts.GetVoices().Count;
            msg["locked"] = NativeMethods.IsWorkstationLocked();
            Emit(msg);
        }

        private void EmitCancelTranslation(string token, string reason)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "cancel_translation";
            msg["token"] = token;
            if (!string.IsNullOrEmpty(reason)) msg["reason"] = reason;
            Emit(msg);
        }

        private void EmitActionClicked(
            string token,
            string action,
            string text,
            string processName,
            IntPtr hwnd,
            string editability,
            string strategy,
            bool isObsidian,
            bool isFloatingCard = false)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "action_clicked";
            msg["token"] = token;
            msg["action"] = action;
            msg["text"] = text ?? "";
            msg["processName"] = processName ?? "";
            msg["hwnd"] = FormatHwnd(hwnd);
            msg["editability"] = editability ?? "unknown";
            msg["strategy"] = strategy ?? "none";
            msg["isObsidian"] = isObsidian;
            msg["isFloatingCard"] = isFloatingCard;
            Emit(msg);
        }

        private void EmitFolderPicked(string requestId, string path)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "folder_picked";
            msg["requestId"] = requestId;
            msg["ok"] = !string.IsNullOrEmpty(path);
            msg["path"] = path ?? "";
            Emit(msg);
        }

        private void EmitOffer(SelectionToken tok)
        {
            Dictionary<string, object> rect = new Dictionary<string, object>();
            rect["x"] = tok.AnchorRect.X;
            rect["y"] = tok.AnchorRect.Y;
            rect["w"] = tok.AnchorRect.Width;
            rect["h"] = tok.AnchorRect.Height;

            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "selection_offer";
            msg["token"] = tok.TokenId;
            msg["trigger"] = tok.Trigger;
            msg["processName"] = tok.ProcessName;
            msg["hwnd"] = FormatHwnd(tok.Hwnd);
            msg["pid"] = tok.Pid;
            msg["strategy"] = tok.Strategy;
            msg["editability"] = tok.Editability;
            msg["isObsidian"] = tok.IsObsidian;
            msg["rect"] = rect;
            Emit(msg);
        }

        private void EmitDiagnostic(string ev, string reason, string processName, string trigger, string strategy, string editability)
        {
            Dictionary<string, object> msg = new Dictionary<string, object>();
            msg["type"] = "diagnostic";
            msg["timestamp"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            msg["event"] = ev;
            msg["reason"] = reason ?? "";
            msg["processName"] = processName ?? "";
            msg["trigger"] = trigger ?? "none";
            msg["strategy"] = strategy ?? "none";
            msg["editability"] = editability ?? "unknown";
            Emit(msg);
        }

        private void StartStdoutWriter()
        {
            _emitThread = new Thread(StdoutWriterLoop);
            _emitThread.IsBackground = true;
            _emitThread.Start();
        }

        private void StdoutWriterLoop()
        {
            while (true)
            {
                string line = null;
                bool shouldExit = false;
                lock (_emitLock)
                {
                    if (_emitQueue.Count > 0)
                    {
                        line = _emitQueue.Dequeue();
                    }
                    else if (_emitStopping)
                    {
                        shouldExit = true;
                    }
                }

                if (line != null)
                {
                    try
                    {
                        Console.Out.WriteLine(line);
                        Console.Out.Flush();
                    }
                    catch
                    {
                        return;
                    }
                    continue;
                }

                if (shouldExit)
                {
                    return;
                }

                try
                {
                    _emitSignal.WaitOne(250);
                }
                catch
                {
                    return;
                }
            }
        }

        private void Emit(Dictionary<string, object> payload)
        {
            if (_emitStopping) return;
            try
            {
                JavaScriptSerializer ser = new JavaScriptSerializer();
                ser.MaxJsonLength = 16 * 1024 * 1024;
                string line = ser.Serialize(payload);
                lock (_emitLock)
                {
                    if (_emitStopping) return;
                    _emitQueue.Enqueue(line);
                }
                try { _emitSignal.Set(); } catch { }
            }
            catch { }
        }

        private void Shutdown()
        {
            if (_shuttingDown) return;
            _shuttingDown = true;
            try { _watchdogTimer.Stop(); } catch { }
            HelperUtils.SafeDispose(_watchdogTimer);
            try { _gestureTimer.Stop(); } catch { }
            HelperUtils.SafeDispose(_gestureTimer);
            try { _focusMonitorTimer.Stop(); } catch { }
            HelperUtils.SafeDispose(_focusMonitorTimer);
            try { if (_mouseHook != IntPtr.Zero) NativeMethods.UnhookWindowsHookEx(_mouseHook); } catch { }
            try { if (_kbdHook != IntPtr.Zero) NativeMethods.UnhookWindowsHookEx(_kbdHook); } catch { }
            _mouseHook = IntPtr.Zero;
            _kbdHook = IntPtr.Zero;
            try { if (_captureOverlay != null && !_captureOverlay.IsDisposed) _captureOverlay.Close(); } catch { }
            DisposeScreenshotSession();
            HelperUtils.SafeDispose(ref _activeSnapshot);
            HelperUtils.SafeDispose(_tts);
            try { _pill.Close(); } catch { }
            HelperUtils.SafeDispose(_pill);
            try { _card.Close(); } catch { }
            HelperUtils.SafeDispose(_card);

            _emitStopping = true;
            try { _emitSignal.Set(); } catch { }
            if (_emitThread != null && _emitThread.IsAlive)
            {
                try { _emitThread.Join(600); } catch { }
            }
            if (_emitThread == null || !_emitThread.IsAlive)
            {
                HelperUtils.SafeDispose(_emitSignal);
            }
            ExitThread();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Shutdown();
            }
            base.Dispose(disposing);
        }

        private void TryBringObsidianToForeground()
        {
            if (_obsidianPid == 0 || _obsidianPid > (uint)int.MaxValue) return;
            try
            {
                IntPtr targetHwnd = IntPtr.Zero;
                try
                {
                    using (Process p = Process.GetProcessById((int)_obsidianPid))
                    {
                        IntPtr mainHwnd = p.MainWindowHandle;
                        if (mainHwnd != IntPtr.Zero && NativeMethods.IsWindowVisible(mainHwnd) && !NativeMethods.IsWindowCloaked(mainHwnd))
                        {
                            targetHwnd = mainHwnd;
                        }
                    }
                }
                catch { }

                if (targetHwnd == IntPtr.Zero)
                {
                    IntPtr found = IntPtr.Zero;
                    NativeMethods.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                    {
                        if (!NativeMethods.IsWindowVisible(hWnd) || NativeMethods.IsWindowCloaked(hWnd)) return true;
                        uint pid;
                        NativeMethods.GetWindowThreadProcessId(hWnd, out pid);
                        if (pid != _obsidianPid) return true;
                        Rectangle rect;
                        if (!NativeMethods.TryGetWindowRect(hWnd, out rect) || rect.Width < 100 || rect.Height < 100) return true;
                        found = hWnd;
                        return false;
                    }, IntPtr.Zero);
                    targetHwnd = found;
                }

                if (targetHwnd != IntPtr.Zero)
                {
                    if (NativeMethods.IsIconic(targetHwnd))
                    {
                        NativeMethods.ShowWindow(targetHwnd, NativeMethods.SW_RESTORE);
                    }
                    NativeMethods.SetForegroundWindow(targetHwnd);
                }
            }
            catch { }
        }

        private static string FormatHwnd(IntPtr hwnd)
        {
            return "0x" + hwnd.ToInt64().ToString("X");
        }
    }

    internal static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            Console.InputEncoding = Encoding.UTF8;
            Console.OutputEncoding = new UTF8Encoding(false);

            NativeMethods.EnablePerMonitorDpiAwareness();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs argsEx)
            {
                try { Console.Error.WriteLine("[ui-exception] " + (argsEx.Exception != null ? argsEx.Exception.Message : "unknown")); } catch { }
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs argsEx)
            {
                try { Console.Error.WriteLine("[unhandled] " + Convert.ToString(argsEx.ExceptionObject)); } catch { }
            };

            int parentPid = 0;
            uint obsidianPid = 0;
            bool probeOnly = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--parent-pid" && i + 1 < args.Length)
                {
                    int.TryParse(args[++i], out parentPid);
                }
                else if (args[i] == "--obsidian-pid" && i + 1 < args.Length)
                {
                    uint.TryParse(args[++i], out obsidianPid);
                }
                else if (args[i] == "--check")
                {
                    probeOnly = true;
                }
            }

            if (probeOnly)
            {
                using (TtsEngine tts = new TtsEngine())
                {
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    Dictionary<string, object> info = new Dictionary<string, object>();
                    info["ok"] = true;
                    info["pid"] = Process.GetCurrentProcess().Id;
                    info["voiceCount"] = tts.GetVoices().Count;
                    info["locked"] = NativeMethods.IsWorkstationLocked();
                    Console.Out.WriteLine(ser.Serialize(info));
                }
                return 0;
            }

            using (HelperHost host = new HelperHost(parentPid, obsidianPid))
            {
                Application.Run(host);
            }
            return 0;
        }
    }
}

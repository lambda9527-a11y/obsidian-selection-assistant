using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace SelectionHelper
{
    internal enum CaptureIntent
    {
        Save,
        Translate,
        ExtractText
    }

    internal sealed class CaptureSessionResult
    {
        public bool Cancelled;
        public bool Ok;
        public CaptureIntent Intent = CaptureIntent.Save;
        public Rectangle SelectionScreenRect;
        public string Mode; // standard | content_only | scroll
        public Bitmap FinalBitmap;
        public string Reason;
    }

    /// <summary>
    /// Click-through 2px border frame strictly outside the scrolling capture ROI
    /// so zero overlay pixels ever pollute captured frames.
    /// </summary>
    internal sealed class HollowFrameForm : Form
    {
        private const int BorderThickness = 3;

        public HollowFrameForm(Rectangle roiScreen, Color borderColor)
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            BackColor = borderColor.A > 0 ? borderColor : Color.FromArgb(59, 130, 246);

            Rectangle outer = Rectangle.Inflate(roiScreen, BorderThickness, BorderThickness);
            Bounds = outer;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= NativeMethods.WS_EX_TOPMOST | NativeMethods.WS_EX_TOOLWINDOW |
                              NativeMethods.WS_EX_NOACTIVATE | NativeMethods.WS_EX_TRANSPARENT;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyHollowRegion();
            NativeMethods.ExcludeFromCapture(Handle);
        }

        private void ApplyHollowRegion()
        {
            IntPtr outerRgn = NativeMethods.CreateRectRgn(0, 0, Width, Height);
            IntPtr innerRgn = NativeMethods.CreateRectRgn(
                BorderThickness,
                BorderThickness,
                Math.Max(BorderThickness + 1, Width - BorderThickness),
                Math.Max(BorderThickness + 1, Height - BorderThickness));
            IntPtr diffRgn = NativeMethods.CreateRectRgn(0, 0, 1, 1);
            NativeMethods.CombineRgn(diffRgn, outerRgn, innerRgn, NativeMethods.RGN_DIFF);
            NativeMethods.DeleteObject(outerRgn);
            NativeMethods.DeleteObject(innerRgn);
            // Ownership of diffRgn transfers to Windows on SetWindowRgn success.
            if (NativeMethods.SetWindowRgn(Handle, diffRgn, true) == 0)
            {
                NativeMethods.DeleteObject(diffRgn);
            }
        }
    }

    /// <summary>
    /// Live scrolling long-screenshot control HUD and real-time stitched preview thumbnail,
    /// positioned outside the capture ROI so it never overlaps captured content.
    /// </summary>
    internal sealed class ScrollHudForm : NonActivatingOverlayForm
    {
        private readonly ThemePalette _palette;
        private readonly Label _titleLabel;
        private readonly Label _sizeLabel;
        private readonly Label _statusLabel;
        private readonly PictureBox _previewBox;
        private readonly PillButton _modeBtn;
        private readonly PillButton _finishBtn;
        private readonly PillButton _cancelBtn;
        private readonly Font _titleFont;
        private readonly Font _metaFont;
        private Bitmap _previewBmp;

        public event Action ToggleModeClicked;
        public event Action FinishClicked;
        public event Action CancelClicked;

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeMethods.ExcludeFromCapture(Handle);
        }

        public ScrollHudForm(ThemePalette palette, Rectangle roiScreen)
        {
            _palette = palette ?? ThemePalette.ForTheme("dark");
            BackColor = _palette.Surface;
            UpdateElevatedFrameBorder(_palette.Border);
            float dpi = NativeMethods.GetMonitorDpiScaleAt(HelperUtils.RectCenter(roiScreen));

            int w = (int)Math.Round(216 * dpi);
            int h = (int)Math.Round(348 * dpi);
            int pad = (int)Math.Round(10 * dpi);
            Size = new Size(w, h);

            _titleFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold, GraphicsUnit.Point);
            _metaFont = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Regular, GraphicsUnit.Point);

            _titleLabel = new Label();
            _titleLabel.Font = _titleFont;
            _titleLabel.ForeColor = _palette.TextPrimary;
            _titleLabel.BackColor = Color.Transparent;
            _titleLabel.Text = "长图拼接中";
            _titleLabel.Bounds = new Rectangle(pad, pad, w - pad * 2, (int)Math.Round(22 * dpi));

            _sizeLabel = new Label();
            _sizeLabel.Font = _metaFont;
            _sizeLabel.ForeColor = _palette.TextMuted;
            _sizeLabel.BackColor = Color.Transparent;
            _sizeLabel.Text = "准备捕获…";
            _sizeLabel.Bounds = new Rectangle(pad, _titleLabel.Bottom + 2, w - pad * 2, (int)Math.Round(18 * dpi));

            int previewH = (int)Math.Round(182 * dpi);
            _previewBox = new PictureBox();
            _previewBox.BackColor = _palette.SurfaceAlt;
            _previewBox.SizeMode = PictureBoxSizeMode.Zoom;
            _previewBox.Bounds = new Rectangle(pad, _sizeLabel.Bottom + (int)Math.Round(6 * dpi), w - pad * 2, previewH);

            _statusLabel = new Label();
            _statusLabel.Font = _metaFont;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.BackColor = Color.Transparent;
            _statusLabel.Text = "自动滚动采样中…";
            _statusLabel.Bounds = new Rectangle(pad, _previewBox.Bottom + (int)Math.Round(6 * dpi), w - pad * 2, (int)Math.Round(34 * dpi));

            int btnH = (int)Math.Round(28 * dpi);
            int btnY1 = _statusLabel.Bottom + (int)Math.Round(4 * dpi);
            int btnWFull = w - pad * 2;
            int gap = Math.Max(4, (int)Math.Round(6 * dpi));
            int halfW = (btnWFull - gap) / 2;

            _modeBtn = new PillButton();
            _modeBtn.Font = _metaFont;
            _modeBtn.Text = "切换手动滚动";
            _modeBtn.Bounds = new Rectangle(pad, btnY1, btnWFull, btnH);
            _modeBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            _modeBtn.Click += delegate
            {
                Action hnd = ToggleModeClicked;
                if (hnd != null) hnd();
            };

            int btnY2 = btnY1 + btnH + gap;
            _finishBtn = new PillButton();
            _finishBtn.Font = _titleFont;
            _finishBtn.Text = "✓ 完成长图";
            _finishBtn.Bounds = new Rectangle(pad, btnY2, halfW, btnH);
            _finishBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            _finishBtn.Click += delegate
            {
                Action hnd = FinishClicked;
                if (hnd != null) hnd();
            };

            _cancelBtn = new PillButton();
            _cancelBtn.Font = _metaFont;
            _cancelBtn.Text = "✕ 取消";
            _cancelBtn.Bounds = new Rectangle(pad + halfW + gap, btnY2, halfW, btnH);
            _cancelBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            _cancelBtn.Click += delegate
            {
                Action hnd = CancelClicked;
                if (hnd != null) hnd();
            };

            Controls.Add(_titleLabel);
            Controls.Add(_sizeLabel);
            Controls.Add(_previewBox);
            Controls.Add(_statusLabel);
            Controls.Add(_modeBtn);
            Controls.Add(_finishBtn);
            Controls.Add(_cancelBtn);

            Point loc = ComputeNonOverlappingPosition(roiScreen, Size);
            Location = loc;
        }

        public void UpdateProgress(int width, int height, int frames, bool manualMode, string statusText, bool warn, Bitmap thumbnail)
        {
            _sizeLabel.Text = width + " × " + height + " px  (" + frames + " 帧 / 上限 " + ScrollStitcher.MaxStitchedHeight + ")";
            _modeBtn.Text = manualMode ? "切换自动滚动" : "切换手动滚动";
            Color warnColor = _palette.IsDark ? Color.FromArgb(245, 158, 11) : Color.FromArgb(180, 83, 9);
            _statusLabel.ForeColor = warn ? warnColor : _palette.TextMuted;
            _statusLabel.Text = statusText ?? "";

            if (thumbnail != null)
            {
                Bitmap old = _previewBmp;
                _previewBmp = thumbnail;
                _previewBox.Image = thumbnail;
                HelperUtils.SafeDispose(old);
            }
        }

        private static Point ComputeNonOverlappingPosition(Rectangle roi, Size hudSize)
        {
            Screen scr = Screen.FromPoint(HelperUtils.RectCenter(roi));
            Rectangle wa = scr != null ? scr.WorkingArea : Screen.PrimaryScreen.WorkingArea;
            int gap = 14;
            int centeredY = HelperUtils.Clamp(roi.Top + (roi.Height - hudSize.Height) / 2, wa.Top + 10, wa.Bottom - hudSize.Height - 10);
            int centeredX = HelperUtils.Clamp(roi.Left + (roi.Width - hudSize.Width) / 2, wa.Left + 10, wa.Right - hudSize.Width - 10);

            // 1. Right / Left of ROI on active monitor.
            if (roi.Right + gap + hudSize.Width <= wa.Right - 6)
            {
                return new Point(roi.Right + gap, centeredY);
            }
            if (roi.Left - gap - hudSize.Width >= wa.Left + 6)
            {
                return new Point(roi.Left - gap - hudSize.Width, centeredY);
            }

            // 2. Below / Above ROI on active monitor.
            if (roi.Bottom + gap + hudSize.Height <= wa.Bottom - 6)
            {
                return new Point(centeredX, roi.Bottom + gap);
            }
            if (roi.Top - gap - hudSize.Height >= wa.Top + 6)
            {
                return new Point(centeredX, roi.Top - gap - hudSize.Height);
            }

            // 3. Adjacent monitor if multi-monitor setup exists (never overlaps ROI).
            Screen[] all = Screen.AllScreens;
            for (int i = 0; i < all.Length; i++)
            {
                if (scr != null && all[i].DeviceName == scr.DeviceName) continue;
                Rectangle alt = all[i].WorkingArea;
                if (alt.Width >= hudSize.Width + 20 && alt.Height >= hudSize.Height + 20)
                {
                    int ax = alt.Left >= wa.Right ? alt.Left + 14 : alt.Right - hudSize.Width - 14;
                    int ay = HelperUtils.Clamp(centeredY, alt.Top + 14, alt.Bottom - hudSize.Height - 14);
                    return new Point(ax, ay);
                }
            }

            // 4. Fallback inside active monitor (still invisible to capture via WDA_EXCLUDEFROMCAPTURE).
            return new Point(wa.Right - hudSize.Width - 10, wa.Top + 10);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            OverlayVisuals.PaintElevatedWindowBackground(e.Graphics, ClientSize, _palette);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                HelperUtils.SafeDispose(ref _previewBmp);
                SafeDisposeFont(_titleFont);
                SafeDisposeFont(_metaFont);
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>
    /// Full-screen interactive screenshot overlay implementing:
    /// - Default active-monitor full-screen capture
    /// - Optional mouse-move window auto-focus (from frozen Z-order window snapshot)
    /// - Click-to-lock + 8-handle resize & interior move
    /// - Screen-centered top-most Confirm / Cancel / Main-Content-Only / Long-Scroll action bar
    /// - Live scrolling long-screenshot sub-session.
    /// </summary>
    internal sealed class CaptureOverlayForm : Form
    {
        private enum OverlayPhase
        {
            PreviewSelect,
            LockedAdjust,
            ScrollCapture
        }

        private enum DragHandle
        {
            None,
            DrawNew,
            Move,
            N, S, E, W, NW, NE, SW, SE
        }

        private const int HandleHitSize = 10;

        private readonly FrozenDesktopSnapshot _snap;
        private readonly bool _windowFocusEnabled;
        private readonly bool _directTranslateMode;
        private readonly bool _toolbarHoverEnabled;
        private readonly ThemePalette _palette;
        private readonly uint _obsidianPid;
        private readonly IntPtr _restoreFocusHwnd;
        private readonly Func<IntPtr, Rectangle> _obsidianContentResolver;
        private readonly Func<IntPtr, Rectangle, List<Rectangle>> _obsidianRegionsResolver;

        private OverlayPhase _phase = OverlayPhase.PreviewSelect;
        private Rectangle _activeMonitorBounds;
        private Rectangle _selectionRect; // Screen physical coords
        private WindowSnapItem _focusedWindow;
        private List<Rectangle> _hoverRegionStack = new List<Rectangle>();
        private int _hoverDepthIndex;
        private Rectangle _lastInnermostHoverRect = Rectangle.Empty;
        private bool _contentOnlyEnabled;
        private bool _contentOnlyAdjusted;
        private Rectangle _savedRectBeforeContentOnly;
        private string _hintText = "";
        private readonly System.Windows.Forms.Timer _hintTimer;

        private DragHandle _dragHandle = DragHandle.None;
        private Point _dragStartScreen;
        private Rectangle _dragStartRect;
        private bool _previewMouseDown;
        private Point _previewDownScreen;

        // Screen-centered Confirm / Cancel / Main-Content / Long-Scroll / Translate bar (local overlay coordinates).
        private readonly Panel _confirmBar;
        private readonly PillButton _contentOnlyBtn;
        private readonly PillButton _scrollBtn;
        private readonly PillButton _translateBtn;
        private readonly PillButton _confirmBtn;
        private readonly PillButton _cancelBtn;
        private readonly HoverSubActionForm _extractHover;
        private readonly System.Windows.Forms.Timer _extractHoverTimer;
        private uint _outsideExtractHoverSince;
        private Font _barFont;
        private Font _barBoldFont;
        private Font _hudFont;
        private float _appliedBarDpi = -1f;
        private int _confirmBarRadius = 12;

        // Pre-baked 32bppPArgb surfaces eliminate per-MouseMove software alpha blending and pixel-format conversion.
        private Bitmap _crispPArgb;
        private Bitmap _dimmedPArgb;
        private Rectangle _lastPaintedBadgeRect = Rectangle.Empty;
        private Rectangle _lastPaintedHintRect = Rectangle.Empty;
        private Point _lastHoverScreenPt = new Point(int.MinValue, int.MinValue);

        // Live scrolling long-screenshot state
        private ScrollStitcher _stitcher;
        private HollowFrameForm _hollowFrame;
        private ScrollHudForm _scrollHud;
        private System.Windows.Forms.Timer _scrollTimer;
        private bool _scrollManualMode;
        private bool _scrollAwaitSettle;
        private bool _scrollPaused;
        private bool _scrollCursorParked;
        private int _consecutiveNoMove;
        private int _autoScrollDelta = 120; // Raw Windows wheel units (30..360, where 120 = 1 notch)
        private int _lastSentDelta = 120;
        private int _subNotchNoMoveStreak;
        private int _autoBacktrackAttempts;
        private int _autoBacktrackCycles;
        private int _scrollSettleChecks;
        private Bitmap _scrollSettleProbe;
        private Bitmap _manualFallbackBaseline;
        private IntPtr _scrollTargetHwnd;

        private bool _completed;
        public event Action<CaptureSessionResult> SessionFinished;

        public CaptureOverlayForm(
            FrozenDesktopSnapshot snap,
            bool windowFocusEnabled,
            string theme,
            ThemePalette palette,
            uint obsidianPid,
            IntPtr restoreFocusHwnd,
            Func<IntPtr, Rectangle> obsidianContentResolver,
            Func<IntPtr, Rectangle, List<Rectangle>> obsidianRegionsResolver,
            bool directTranslateMode = false,
            bool toolbarHoverEnabled = true)
        {
            _snap = snap;
            _windowFocusEnabled = windowFocusEnabled;
            _directTranslateMode = directTranslateMode;
            _toolbarHoverEnabled = toolbarHoverEnabled;
            _palette = palette ?? ThemePalette.ForTheme(theme);
            _obsidianPid = obsidianPid;
            _restoreFocusHwnd = restoreFocusHwnd;
            _obsidianContentResolver = obsidianContentResolver;
            _obsidianRegionsResolver = obsidianRegionsResolver;

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            SetStyle(
                ControlStyles.Opaque |
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer,
                true);
            DoubleBuffered = true;
            KeyPreview = true;
            Cursor = Cursors.Cross;

            PrebakeOverlaySurfaces();

            Bounds = _snap.VirtualBounds;
            MaximumSize = Size.Empty;

            Point startCursor = Cursor.Position;
            Screen curScreen = Screen.FromPoint(startCursor);
            _activeMonitorBounds = curScreen != null ? Rectangle.Intersect(curScreen.Bounds, _snap.VirtualBounds) : _snap.VirtualBounds;
            _selectionRect = _activeMonitorBounds;

            if (_windowFocusEnabled)
            {
                WindowSnapItem win = _snap.HitTestWindow(startCursor);
                _focusedWindow = win;
                _hoverRegionStack = SubRegionScanner.GetRegionStackAt(win, startCursor, _activeMonitorBounds);
                _hoverDepthIndex = 0;
                if (_hoverRegionStack.Count > 0)
                {
                    _selectionRect = _hoverRegionStack[0];
                    _lastInnermostHoverRect = _selectionRect;
                }
            }

            float dpi = NativeMethods.GetMonitorDpiScaleAt(startCursor);

            _confirmBar = new Panel();
            _confirmBar.BackColor = _palette.Surface;
            _confirmBar.Visible = false;
            _confirmBar.Cursor = Cursors.Default;
            _confirmBar.Paint += delegate(object s, PaintEventArgs pe)
            {
                OverlayVisuals.PaintElevatedRoundedPanel(pe.Graphics, _confirmBar.Size, _confirmBarRadius, _palette);
            };

            _contentOnlyBtn = new PillButton();
            _contentOnlyBtn.Text = "仅正文";
            _contentOnlyBtn.Click += delegate { ToggleContentOnly(); };

            _scrollBtn = new PillButton();
            _scrollBtn.Text = "⤓ 长图";
            _scrollBtn.Click += delegate { EnterScrollCaptureMode(); };

            _translateBtn = new PillButton();
            _translateBtn.Text = "🌐 翻译";
            _translateBtn.Click += delegate { ConfirmTranslateCapture(); };

            _confirmBtn = new PillButton();
            _confirmBtn.Text = "✓ 确认";
            _confirmBtn.Click += delegate { ConfirmStandardCapture(); };

            _cancelBtn = new PillButton();
            _cancelBtn.Text = "✕ 取消";
            _cancelBtn.Click += delegate { CancelCapture(); };

            _confirmBar.Controls.Add(_contentOnlyBtn);
            _confirmBar.Controls.Add(_scrollBtn);
            _confirmBar.Controls.Add(_translateBtn);
            _confirmBar.Controls.Add(_confirmBtn);
            _confirmBar.Controls.Add(_cancelBtn);
            Controls.Add(_confirmBar);

            _extractHover = new HoverSubActionForm(theme);
            _extractHover.ApplyPalette(_palette, _palette.TextPrimary);
            _extractHover.ConfigureAction("extract_text", "提取全文", true, false, false);
            _extractHover.ActionClicked += delegate { ConfirmCapture(CaptureIntent.ExtractText); };

            _extractHoverTimer = new System.Windows.Forms.Timer();
            _extractHoverTimer.Tick += OnExtractHoverTick;
            if (toolbarHoverEnabled)
            {
                _contentOnlyBtn.MouseEnter += delegate
                {
                    if (_extractHover.Visible) return;
                    _extractHoverTimer.Interval = HoverSubActionForm.OpenDelayMs;
                    _extractHoverTimer.Start();
                };
                _contentOnlyBtn.MouseLeave += delegate
                {
                    if (!_extractHover.Visible) _extractHoverTimer.Stop();
                };
                _contentOnlyBtn.Click += delegate { CloseExtractHover(); };
                foreach (PillButton button in new[] { _scrollBtn, _translateBtn, _confirmBtn, _cancelBtn })
                {
                    button.MouseEnter += delegate { CloseExtractHover(); };
                }
            }
            _confirmBar.VisibleChanged += delegate
            {
                if (!_confirmBar.Visible && !Disposing) CloseExtractHover();
            };

            LayoutConfirmBar(dpi);
            UpdateConfirmBarColors();

            _hintTimer = new System.Windows.Forms.Timer();
            _hintTimer.Interval = 3600;
            _hintTimer.Tick += delegate
            {
                _hintTimer.Stop();
                _hintText = "";
                if (Visible)
                {
                    if (!_lastPaintedHintRect.IsEmpty)
                    {
                        Rectangle r = Rectangle.Inflate(_lastPaintedHintRect, 16, 16);
                        _lastPaintedHintRect = Rectangle.Empty;
                        Invalidate(r);
                    }
                    else
                    {
                        Invalidate();
                    }
                }
            };
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            // OnPaint covers 100% of e.ClipRectangle opaquely from pre-baked surfaces.
        }

        private void PrebakeOverlaySurfaces()
        {
            if (_snap == null) return;
            lock (_snap.BitmapLock)
            {
                Bitmap src = _snap.DesktopBitmap;
                if (_snap.IsDisposed || src == null) return;
                int w = src.Width;
                int h = src.Height;
                if (w <= 0 || h <= 0 || (long)w * (long)h > 36000000L) return;

                Bitmap crisp = null;
                Bitmap dimmed = null;
                try
                {
                    crisp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
                    dimmed = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
                    Rectangle rect = new Rectangle(0, 0, w, h);

                    BitmapData bdSrc = null;
                    BitmapData bdCrisp = null;
                    BitmapData bdDim = null;
                    try
                    {
                        bdSrc = src.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                        bdCrisp = crisp.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
                        bdDim = dimmed.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);

                        int srcStride = bdSrc.Stride;
                        int crispStride = bdCrisp.Stride;
                        int dimStride = bdDim.Stride;
                        int rowBytes = w * 4;
                        byte[] crispRow = new byte[rowBytes];
                        byte[] dimRow = new byte[rowBytes];

                        // Matches Color.FromArgb(118, 0, 0, 0) over opaque desktop: factor = 255 - 118 = 137 (~0.537).
                        for (int y = 0; y < h; y++)
                        {
                            Marshal.Copy(IntPtr.Add(bdSrc.Scan0, y * srcStride), crispRow, 0, rowBytes);
                            for (int off = 0; off < rowBytes; off += 4)
                            {
                                byte b = crispRow[off];
                                byte g = crispRow[off + 1];
                                byte r = crispRow[off + 2];
                                crispRow[off + 3] = 255;

                                dimRow[off] = (byte)((b * 137) >> 8);
                                dimRow[off + 1] = (byte)((g * 137) >> 8);
                                dimRow[off + 2] = (byte)((r * 137) >> 8);
                                dimRow[off + 3] = 255;
                            }
                            Marshal.Copy(crispRow, 0, IntPtr.Add(bdCrisp.Scan0, y * crispStride), rowBytes);
                            Marshal.Copy(dimRow, 0, IntPtr.Add(bdDim.Scan0, y * dimStride), rowBytes);
                        }
                    }
                    finally
                    {
                        if (bdSrc != null) { try { src.UnlockBits(bdSrc); } catch { } }
                        if (bdCrisp != null) { try { crisp.UnlockBits(bdCrisp); } catch { } }
                        if (bdDim != null) { try { dimmed.UnlockBits(bdDim); } catch { } }
                    }

                    _crispPArgb = crisp;
                    _dimmedPArgb = dimmed;
                    crisp = null;
                    dimmed = null;
                }
                catch
                {
                    HelperUtils.SafeDispose(ref crisp);
                    HelperUtils.SafeDispose(ref dimmed);
                }
            }
        }

        private void InvalidateSelectionTransition(Rectangle oldSelScreen, Rectangle newSelScreen)
        {
            if (!Visible || IsDisposed) return;

            Rectangle oldLocal = ScreenToLocal(oldSelScreen);
            Rectangle newLocal = ScreenToLocal(newSelScreen);
            Rectangle oldOuter = Rectangle.Inflate(oldLocal, 14, 14);
            Rectangle newOuter = Rectangle.Inflate(newLocal, 14, 14);

            string unusedText;
            Rectangle nextBadge = ComputeDimensionBadgeRect(newLocal, out unusedText);

            using (Region dirty = new Region(oldOuter))
            {
                dirty.Union(newOuter);

                // Exclude the unchanged interior intersection during smooth drag/resize so GDI skips painting it.
                Rectangle oldInner = Rectangle.Inflate(oldLocal, -14, -14);
                Rectangle newInner = Rectangle.Inflate(newLocal, -14, -14);
                if (oldInner.Width > 48 && oldInner.Height > 48 && newInner.Width > 48 && newInner.Height > 48)
                {
                    Rectangle stableCore = Rectangle.Intersect(oldInner, newInner);
                    if (stableCore.Width > 48 && stableCore.Height > 48)
                    {
                        dirty.Exclude(stableCore);
                    }
                }

                if (!_lastPaintedBadgeRect.IsEmpty)
                {
                    dirty.Union(Rectangle.Inflate(_lastPaintedBadgeRect, 18, 18));
                }
                if (!nextBadge.IsEmpty)
                {
                    dirty.Union(Rectangle.Inflate(nextBadge, 18, 18));
                }
                if (!_lastPaintedHintRect.IsEmpty)
                {
                    dirty.Union(Rectangle.Inflate(_lastPaintedHintRect, 18, 18));
                }
                Rectangle nextHint = ComputeHintRect();
                if (!nextHint.IsEmpty)
                {
                    dirty.Union(Rectangle.Inflate(nextHint, 18, 18));
                }
                if (_confirmBar != null && _confirmBar.Visible)
                {
                    dirty.Union(Rectangle.Inflate(_confirmBar.Bounds, 18, 18));
                }

                Invalidate(dirty, false);
            }
        }

        public void HandleExternalKey(uint vkCode)
        {
            if (_completed) return;
            if (vkCode == NativeMethods.VK_ESCAPE)
            {
                if (_phase == OverlayPhase.ScrollCapture)
                {
                    ExitScrollModeToLocked();
                }
                else
                {
                    CancelCapture();
                }
            }
            else if (vkCode == NativeMethods.VK_RETURN)
            {
                if (_phase == OverlayPhase.ScrollCapture)
                {
                    FinishScrollCapture();
                }
                else if (_phase == OverlayPhase.LockedAdjust)
                {
                    if (_directTranslateMode)
                    {
                        ConfirmTranslateCapture();
                    }
                    else
                    {
                        ConfirmStandardCapture();
                    }
                }
            }
        }

        private void LayoutConfirmBar(float dpi)
        {
            if (Math.Abs(dpi - _appliedBarDpi) > 0.05f)
            {
                Font oldBar = _barFont;
                Font oldBold = _barBoldFont;
                Font oldHud = _hudFont;
                _barFont = new Font("Microsoft YaHei UI", Math.Max(11f, 12.5f * dpi), FontStyle.Regular, GraphicsUnit.Pixel);
                _barBoldFont = new Font("Microsoft YaHei UI", Math.Max(11f, 12.5f * dpi), FontStyle.Bold, GraphicsUnit.Pixel);
                _hudFont = new Font("Microsoft YaHei UI", Math.Max(11f, 12f * dpi), FontStyle.Bold, GraphicsUnit.Pixel);
                _contentOnlyBtn.Font = _barFont;
                _scrollBtn.Font = _barFont;
                _translateBtn.Font = _directTranslateMode ? _barBoldFont : _barFont;
                _confirmBtn.Font = _directTranslateMode ? _barFont : _barBoldFont;
                _cancelBtn.Font = _barFont;
                _appliedBarDpi = dpi;
                HelperUtils.SafeDispose(oldBar);
                HelperUtils.SafeDispose(oldBold);
                HelperUtils.SafeDispose(oldHud);
            }

            int pad = Math.Max(6, (int)Math.Round(8 * dpi));
            int gap = Math.Max(6, (int)Math.Round(8 * dpi));
            int btnH = (int)Math.Round(34 * dpi);
            int wContent = (int)Math.Round(80 * dpi);
            int wScroll = (int)Math.Round(74 * dpi);
            int wTranslate = (int)Math.Round(84 * dpi);
            int wConfirm = (int)Math.Round(80 * dpi);
            int wCancel = (int)Math.Round(74 * dpi);

            int totalW = pad * 2 + wContent + wScroll + wTranslate + wConfirm + wCancel + gap * 4;
            int totalH = btnH + pad * 2;
            _confirmBar.Size = new Size(totalW, totalH);
            _confirmBarRadius = Math.Max(10, (int)Math.Round(12 * dpi));
            Region oldRgn = _confirmBar.Region;
            using (GraphicsPath clipPath = OverlayVisuals.CreateRoundedPath(new Rectangle(0, 0, totalW, totalH), _confirmBarRadius))
            {
                _confirmBar.Region = new Region(clipPath);
            }
            HelperUtils.SafeDispose(oldRgn);

            int x = pad;
            _contentOnlyBtn.Bounds = new Rectangle(x, pad, wContent, btnH);
            x += wContent + gap;
            _scrollBtn.Bounds = new Rectangle(x, pad, wScroll, btnH);
            x += wScroll + gap;
            _translateBtn.Bounds = new Rectangle(x, pad, wTranslate, btnH);
            x += wTranslate + gap;
            _confirmBtn.Bounds = new Rectangle(x, pad, wConfirm, btnH);
            x += wConfirm + gap;
            _cancelBtn.Bounds = new Rectangle(x, pad, wCancel, btnH);

            PositionConfirmBarAtSelectionBottomRight();
        }

        private void PositionConfirmBarAtSelectionBottomRight()
        {
            Rectangle mon = _activeMonitorBounds;
            if (mon.Width <= 0 || mon.Height <= 0) mon = _snap.VirtualBounds;

            int barW = _confirmBar.Width;
            int barH = _confirmBar.Height;
            int gap = 8;
            int margin = 8;

            // Default: right-aligned directly below selection's bottom-right corner (Snipaste/WeChat convention).
            int screenX = _selectionRect.Right - barW;
            if (screenX < mon.Left + margin) screenX = mon.Left + margin;
            if (screenX + barW > mon.Right - margin) screenX = mon.Right - barW - margin;

            int screenY;
            if (_selectionRect.Bottom + gap + barH <= mon.Bottom - margin)
            {
                // Fits below selection.
                screenY = _selectionRect.Bottom + gap;
            }
            else if (_selectionRect.Top - gap - barH >= mon.Top + margin)
            {
                // Selection touches screen bottom -> flip cleanly above top-right of selection.
                screenY = _selectionRect.Top - gap - barH;
            }
            else
            {
                // Full-screen selection touching both top & bottom -> anchor inside bottom-right corner.
                screenX = Math.Max(mon.Left + margin, Math.Min(mon.Right - barW - margin, _selectionRect.Right - barW - 12));
                screenY = Math.Max(mon.Top + margin, Math.Min(mon.Bottom - barH - margin, _selectionRect.Bottom - barH - 12));
            }

            Point nextLocation = new Point(screenX - _snap.VirtualBounds.X, screenY - _snap.VirtualBounds.Y);
            if (_confirmBar.Location != nextLocation) CloseExtractHover();
            _confirmBar.Location = nextLocation;
            _confirmBar.BringToFront();
        }

        private void OnExtractHoverTick(object sender, EventArgs e)
        {
            if (!_confirmBar.Visible || _completed)
            {
                CloseExtractHover();
                return;
            }

            Rectangle host = _contentOnlyBtn.RectangleToScreen(_contentOnlyBtn.ClientRectangle);
            if (!_extractHover.Visible)
            {
                _extractHoverTimer.Stop();
                if (!host.Contains(Cursor.Position)) return;

                float dpi = NativeMethods.GetMonitorDpiScaleAt(HelperUtils.RectCenter(host));
                int pad = Math.Max(3, (int)Math.Round(5 * dpi));
                int gap = Math.Max(3, (int)Math.Round(4 * dpi));
                _extractHover.ApplyMetrics(host.Width, host.Height, pad, 9.5f, true);
                Rectangle toolbar = _confirmBar.RectangleToScreen(_confirmBar.ClientRectangle);
                _extractHover.ShowTopMostNoActivate(_extractHover.GetPopupLocation(host, toolbar, gap));
                _outsideExtractHoverSince = 0;
                _extractHoverTimer.Interval = HoverSubActionForm.WatchIntervalMs;
                _extractHoverTimer.Start();
                return;
            }

            if (HoverSubActionForm.ContainsPointer(host, _extractHover.Bounds, Cursor.Position))
            {
                _outsideExtractHoverSince = 0;
                return;
            }

            uint now = unchecked((uint)Environment.TickCount);
            if (_outsideExtractHoverSince == 0)
            {
                _outsideExtractHoverSince = now == 0 ? 1u : now;
            }
            else if (unchecked(now - _outsideExtractHoverSince) >= HoverSubActionForm.CloseDelayMs)
            {
                CloseExtractHover();
            }
        }

        private void CloseExtractHover()
        {
            _extractHoverTimer.Stop();
            _outsideExtractHoverSince = 0;
            if (_extractHover.Visible) _extractHover.Hide();
        }

        private void UpdateConfirmBarColors()
        {
            if (_contentOnlyEnabled)
            {
                _contentOnlyBtn.Text = _contentOnlyAdjusted ? "仅正文*" : "✓ 仅正文";
                _contentOnlyBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            }
            else
            {
                _contentOnlyBtn.Text = "仅正文";
                _contentOnlyBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            }
            _contentOnlyBtn.SetHasHoverIndicator(
                _toolbarHoverEnabled,
                _contentOnlyEnabled ? _palette.AccentText : _palette.TextPrimary);
            _scrollBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            if (_directTranslateMode)
            {
                _translateBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
                _confirmBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            }
            else
            {
                _translateBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
                _confirmBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            }
            _cancelBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
        }

        private void ShowHint(string text)
        {
            _hintText = text ?? "";
            _hintTimer.Stop();
            if (!string.IsNullOrEmpty(_hintText))
            {
                _hintTimer.Start();
            }
            Invalidate();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            SnapOverlayToVirtualBounds();
            if (_windowFocusEnabled && _focusedWindow != null)
            {
                SubRegionScanner.EnsureDeepScanAsync(_snap, _focusedWindow, _obsidianPid, _obsidianRegionsResolver, OnWindowDeepScanReady);
            }
        }

        private void OnWindowDeepScanReady(WindowSnapItem win, List<Rectangle> discovered)
        {
            if (_completed || IsDisposed) return;
            try
            {
                BeginInvoke(new Action(delegate
                {
                    if (_completed || IsDisposed || win == null) return;
                    SubRegionScanner.MergeRegionsIntoWindow(win, discovered);

                    if (_phase == OverlayPhase.PreviewSelect && _windowFocusEnabled && !_previewMouseDown && _focusedWindow == win)
                    {
                        UpdatePreviewHoverTarget(Cursor.Position, true);
                    }
                }));
            }
            catch
            {
            }
        }

        private void UpdatePreviewHoverTarget(Point screenPt, bool preserveDepth)
        {
            UpdateActiveMonitor(screenPt);
            WindowSnapItem win = _snap.HitTestWindow(screenPt);
            _focusedWindow = win;

            if (win != null)
            {
                SubRegionScanner.EnsureDeepScanAsync(_snap, win, _obsidianPid, _obsidianRegionsResolver, OnWindowDeepScanReady);
            }

            List<Rectangle> stack = SubRegionScanner.GetRegionStackAt(win, screenPt, _activeMonitorBounds);
            if (stack.Count == 0)
            {
                stack.Add(_activeMonitorBounds);
            }

            int prevCount = _hoverRegionStack.Count;
            Rectangle prevSelected = _selectionRect;
            Rectangle innermost = stack[0];

            if (preserveDepth && _hoverDepthIndex > 0)
            {
                // Preserve user's explicit wheel/Tab selection by matching its rectangle in the updated stack.
                int matchedIdx = -1;
                for (int i = 0; i < stack.Count; i++)
                {
                    if (stack[i].Equals(prevSelected))
                    {
                        matchedIdx = i;
                        break;
                    }
                }
                if (matchedIdx >= 0)
                {
                    _hoverDepthIndex = matchedIdx;
                }
            }
            else if (!preserveDepth && !innermost.Equals(_lastInnermostHoverRect))
            {
                _hoverDepthIndex = 0;
            }
            _lastInnermostHoverRect = innermost;
            if (_hoverDepthIndex >= stack.Count)
            {
                _hoverDepthIndex = stack.Count - 1;
            }
            else if (_hoverDepthIndex < 0)
            {
                _hoverDepthIndex = 0;
            }

            _hoverRegionStack = stack;
            Rectangle nextRect = stack[_hoverDepthIndex];
            if (!nextRect.Equals(_selectionRect) || stack.Count != prevCount)
            {
                Rectangle oldSel = _selectionRect;
                _selectionRect = nextRect;
                InvalidateSelectionTransition(oldSel, nextRect);
            }
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (!_completed && _phase == OverlayPhase.PreviewSelect && _windowFocusEnabled && !_previewMouseDown && _hoverRegionStack.Count > 1)
            {
                if (keyData == Keys.Tab)
                {
                    Rectangle oldSel = _selectionRect;
                    _hoverDepthIndex = (_hoverDepthIndex + 1) % _hoverRegionStack.Count;
                    _selectionRect = _hoverRegionStack[_hoverDepthIndex];
                    InvalidateSelectionTransition(oldSel, _selectionRect);
                    return true;
                }
                if (keyData == (Keys.Shift | Keys.Tab))
                {
                    Rectangle oldSel = _selectionRect;
                    _hoverDepthIndex = (_hoverDepthIndex - 1 + _hoverRegionStack.Count) % _hoverRegionStack.Count;
                    _selectionRect = _hoverRegionStack[_hoverDepthIndex];
                    InvalidateSelectionTransition(oldSel, _selectionRect);
                    return true;
                }
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            if (_completed || _phase != OverlayPhase.PreviewSelect || !_windowFocusEnabled || _previewMouseDown) return;
            if (_hoverRegionStack.Count <= 1) return;

            int next = _hoverDepthIndex;
            if (e.Delta > 0)
            {
                next = Math.Min(_hoverRegionStack.Count - 1, _hoverDepthIndex + 1);
            }
            else if (e.Delta < 0)
            {
                next = Math.Max(0, _hoverDepthIndex - 1);
            }

            if (next != _hoverDepthIndex)
            {
                Rectangle oldSel = _selectionRect;
                _hoverDepthIndex = next;
                _selectionRect = _hoverRegionStack[_hoverDepthIndex];
                InvalidateSelectionTransition(oldSel, _selectionRect);
            }
        }

        private void SnapOverlayToVirtualBounds()
        {
            NativeMethods.SetWindowPos(
                Handle,
                NativeMethods.HWND_TOPMOST,
                _snap.VirtualBounds.X,
                _snap.VirtualBounds.Y,
                _snap.VirtualBounds.Width,
                _snap.VirtualBounds.Height,
                NativeMethods.SWP_SHOWWINDOW);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (_completed) return;
            if (e.KeyCode == Keys.Escape)
            {
                e.Handled = true;
                CancelCapture();
                return;
            }
            if (e.KeyCode == Keys.Enter && _phase == OverlayPhase.LockedAdjust)
            {
                e.Handled = true;
                if (_directTranslateMode)
                {
                    ConfirmTranslateCapture();
                }
                else
                {
                    ConfirmStandardCapture();
                }
                return;
            }
            if (_phase == OverlayPhase.LockedAdjust)
            {
                int delta = e.Shift ? 10 : 1;
                if (e.KeyCode == Keys.Left) { MoveSelectionBy(-delta, 0); e.Handled = true; }
                else if (e.KeyCode == Keys.Right) { MoveSelectionBy(delta, 0); e.Handled = true; }
                else if (e.KeyCode == Keys.Up) { MoveSelectionBy(0, -delta); e.Handled = true; }
                else if (e.KeyCode == Keys.Down) { MoveSelectionBy(0, delta); e.Handled = true; }
            }
        }

        private void MoveSelectionBy(int dx, int dy)
        {
            Rectangle oldSel = _selectionRect;
            Rectangle oldBar = _confirmBar.Visible ? _confirmBar.Bounds : Rectangle.Empty;
            int nx = Math.Max(_snap.VirtualBounds.Left, Math.Min(_snap.VirtualBounds.Right - _selectionRect.Width, _selectionRect.X + dx));
            int ny = Math.Max(_snap.VirtualBounds.Top, Math.Min(_snap.VirtualBounds.Bottom - _selectionRect.Height, _selectionRect.Y + dy));
            _selectionRect = new Rectangle(nx, ny, _selectionRect.Width, _selectionRect.Height);
            if (_contentOnlyEnabled)
            {
                _contentOnlyAdjusted = true;
                UpdateConfirmBarColors();
            }
            PositionConfirmBarAtSelectionBottomRight();
            InvalidateSelectionTransition(oldSel, _selectionRect);
            if (!oldBar.IsEmpty) Invalidate(Rectangle.Inflate(oldBar, 18, 18), false);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (_completed) return;
            if (e.Button == MouseButtons.Right)
            {
                CancelCapture();
                return;
            }
            if (e.Button != MouseButtons.Left) return;

            Point screenPt = LocalToScreen(e.Location);
            if (_phase == OverlayPhase.PreviewSelect)
            {
                _previewMouseDown = true;
                _previewDownScreen = screenPt;
                _dragHandle = DragHandle.None;
                return;
            }

            if (_phase == OverlayPhase.LockedAdjust)
            {
                DragHandle hit = HitTestLockedHandles(screenPt);
                if (hit != DragHandle.None)
                {
                    _dragHandle = hit;
                    _dragStartScreen = screenPt;
                    _dragStartRect = _selectionRect;
                    // Hide center confirm bar transiently during drag so center-screen pixels can be aligned cleanly.
                    Rectangle oldBarShadow = Rectangle.Inflate(_confirmBar.Bounds, 18, 18);
                    Rectangle oldHintShadow = !_lastPaintedHintRect.IsEmpty
                        ? Rectangle.Inflate(_lastPaintedHintRect, 18, 18)
                        : Rectangle.Empty;
                    _confirmBar.Visible = false;
                    _lastPaintedHintRect = Rectangle.Empty;
                    Invalidate(oldBarShadow, false);
                    if (!oldHintShadow.IsEmpty)
                    {
                        Invalidate(oldHintShadow, false);
                    }
                }
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (_completed) return;
            Point screenPt = LocalToScreen(e.Location);

            if (_phase == OverlayPhase.PreviewSelect)
            {
                if (_previewMouseDown)
                {
                    int dx = Math.Abs(screenPt.X - _previewDownScreen.X);
                    int dy = Math.Abs(screenPt.Y - _previewDownScreen.Y);
                    if (dx >= 5 || dy >= 5)
                    {
                        Rectangle oldSel = _selectionRect;
                        _dragHandle = DragHandle.DrawNew;
                        _focusedWindow = null;
                        _selectionRect = NormalizeRect(_previewDownScreen, screenPt);
                        UpdateActiveMonitor(screenPt);
                        InvalidateSelectionTransition(oldSel, _selectionRect);
                        return;
                    }
                }
                else
                {
                    if (_windowFocusEnabled)
                    {
                        if (Math.Abs(screenPt.X - _lastHoverScreenPt.X) >= 2 ||
                            Math.Abs(screenPt.Y - _lastHoverScreenPt.Y) >= 2)
                        {
                            _lastHoverScreenPt = screenPt;
                            UpdatePreviewHoverTarget(screenPt, false);
                        }
                    }
                    else
                    {
                        UpdateActiveMonitor(screenPt);
                        _focusedWindow = null;
                        if (!_activeMonitorBounds.Equals(_selectionRect))
                        {
                            Rectangle oldSel = _selectionRect;
                            _selectionRect = _activeMonitorBounds;
                            InvalidateSelectionTransition(oldSel, _selectionRect);
                        }
                    }
                }
                return;
            }

            if (_phase == OverlayPhase.LockedAdjust)
            {
                if (_dragHandle == DragHandle.None)
                {
                    Cursor = CursorForHandle(HitTestLockedHandles(screenPt));
                    return;
                }

                Rectangle oldSel = _selectionRect;
                ApplyHandleDrag(screenPt);
                if (_contentOnlyEnabled)
                {
                    _contentOnlyAdjusted = true;
                    UpdateConfirmBarColors();
                }
                if (!oldSel.Equals(_selectionRect))
                {
                    InvalidateSelectionTransition(oldSel, _selectionRect);
                }
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (_completed || e.Button != MouseButtons.Left) return;
            Point screenPt = LocalToScreen(e.Location);

            if (_phase == OverlayPhase.PreviewSelect)
            {
                _previewMouseDown = false;
                bool draggedRect = false;
                if (_dragHandle == DragHandle.DrawNew)
                {
                    _dragHandle = DragHandle.None;
                    Rectangle drawn = NormalizeRect(_previewDownScreen, screenPt);
                    if (drawn.Width >= 8 && drawn.Height >= 8)
                    {
                        _selectionRect = Rectangle.Intersect(drawn, _snap.VirtualBounds);
                        draggedRect = _selectionRect.Width >= 16 && _selectionRect.Height >= 16;
                    }
                }
                if (_directTranslateMode && draggedRect)
                {
                    ConfirmTranslateCapture();
                    return;
                }
                EnterLockedAdjustPhase();
                return;
            }

            if (_phase == OverlayPhase.LockedAdjust && _dragHandle != DragHandle.None)
            {
                _dragHandle = DragHandle.None;
                ShowConfirmBarForSelection();
                Invalidate();
            }
        }

        private void ShowConfirmBarForSelection()
        {
            Point anchor = new Point(_selectionRect.Right - 4, _selectionRect.Bottom - 4);
            UpdateActiveMonitor(anchor);
            float dpi = NativeMethods.GetMonitorDpiScaleAt(anchor);
            LayoutConfirmBar(dpi);
            _confirmBar.Visible = true;
            _confirmBar.BringToFront();
        }

        private void EnterLockedAdjustPhase()
        {
            _phase = OverlayPhase.LockedAdjust;
            _contentOnlyEnabled = false;
            _contentOnlyAdjusted = false;
            UpdateConfirmBarColors();
            ShowConfirmBarForSelection();
            Cursor = Cursors.Default;
            Invalidate();
        }

        private void ToggleContentOnly()
        {
            if (_phase != OverlayPhase.LockedAdjust) return;
            if (_contentOnlyEnabled)
            {
                _contentOnlyEnabled = false;
                _contentOnlyAdjusted = false;
                if (_savedRectBeforeContentOnly.Width >= 16 && _savedRectBeforeContentOnly.Height >= 16)
                {
                    _selectionRect = _savedRectBeforeContentOnly;
                }
                PositionConfirmBarAtSelectionBottomRight();
                UpdateConfirmBarColors();
                ShowHint("已恢复原选区范围");
                return;
            }

            _savedRectBeforeContentOnly = _selectionRect;
            WindowSnapItem targetWin = _focusedWindow ?? FindBestMatchingWindowForRect(_selectionRect);
            ContentDetectResult det = ContentRegionDetector.Detect(_snap, targetWin, _selectionRect, _obsidianPid, _obsidianContentResolver);
            _contentOnlyEnabled = true;
            _contentOnlyAdjusted = false;
            if (det != null && det.ContentRect.Width >= 40 && det.ContentRect.Height >= 40)
            {
                _selectionRect = Rectangle.Intersect(det.ContentRect, _snap.VirtualBounds);
            }
            PositionConfirmBarAtSelectionBottomRight();
            UpdateConfirmBarColors();
            ShowHint(det != null ? det.Hint : "已保留窗口内容区（可手动拖拽调整）");
        }

        private WindowSnapItem FindBestMatchingWindowForRect(Rectangle rect)
        {
            return _snap.HitTestWindow(HelperUtils.RectCenter(rect));
        }

        private void ConfirmStandardCapture()
        {
            ConfirmCapture(CaptureIntent.Save);
        }

        private void ConfirmTranslateCapture()
        {
            ConfirmCapture(CaptureIntent.Translate);
        }

        private void ConfirmCapture(CaptureIntent intent)
        {
            if (_completed) return;
            Bitmap cropped = _snap.CropPhysicalRect(_selectionRect);
            string reason = "ok";
            if (cropped != null && CaptureEngine.IsLikelyProtectedBlackFrame(cropped))
            {
                reason = "protected-drm-black-frame";
            }
            CaptureSessionResult res = new CaptureSessionResult();
            res.Cancelled = false;
            res.Ok = cropped != null;
            res.Intent = intent;
            res.SelectionScreenRect = _selectionRect;
            res.Mode = _contentOnlyEnabled ? "content_only" : "standard";
            res.FinalBitmap = cropped;
            res.Reason = cropped != null ? reason : "crop-failed";
            CompleteSession(res);
        }

        private void CancelCapture()
        {
            if (_completed) return;
            CaptureSessionResult res = new CaptureSessionResult();
            res.Cancelled = true;
            res.Ok = false;
            res.Mode = "standard";
            res.Reason = "cancelled";
            CompleteSession(res);
        }

        // ==================== Module 5: Scrolling Long Screenshot ====================

        private void UpdateScrollHud(string statusText, bool warn)
        {
            _scrollHud.UpdateProgress(
                _stitcher.Width,
                _stitcher.CurrentTotalHeight,
                _stitcher.AcceptedFrames,
                _scrollManualMode,
                statusText,
                warn,
                null);
        }

        private void UpdateScrollHud(ScrollStepReport rep, string statusText, bool warn, Bitmap thumb)
        {
            _scrollHud.UpdateProgress(
                rep.TotalWidth,
                rep.TotalHeight,
                rep.FrameCount,
                _scrollManualMode,
                statusText,
                warn,
                thumb);
        }

        private void EnterScrollCaptureMode()
        {
            if (_phase != OverlayPhase.LockedAdjust) return;
            if (_selectionRect.Width < 80 || _selectionRect.Height < 80)
            {
                ShowHint("选区过小，请扩大范围后再截取长图");
                return;
            }

            _phase = OverlayPhase.ScrollCapture;
            _confirmBar.Visible = false;
            Hide();
            NativeMethods.FlushCompositorFrame();

            WindowSnapItem targetWin = _focusedWindow ?? FindBestMatchingWindowForRect(_selectionRect);
            _scrollTargetHwnd = targetWin != null ? targetWin.Hwnd : IntPtr.Zero;
            _scrollManualMode = false;
            _scrollAwaitSettle = false;
            _scrollPaused = false;
            _scrollCursorParked = false;
            _consecutiveNoMove = 0;
            _autoScrollDelta = _selectionRect.Height < 520 ? 60 : 120;
            _lastSentDelta = _autoScrollDelta;
            _subNotchNoMoveStreak = 0;
            _autoBacktrackAttempts = 0;
            _autoBacktrackCycles = 0;
            _scrollSettleChecks = 0;
            HelperUtils.SafeDispose(ref _scrollSettleProbe);
            HelperUtils.SafeDispose(ref _manualFallbackBaseline);

            _stitcher = new ScrollStitcher();
            Color frameColor = _palette.HasCustomSkin ? _palette.AccentBg : Color.FromArgb(59, 130, 246);
            _hollowFrame = new HollowFrameForm(_selectionRect, frameColor);
            _hollowFrame.Show();

            _scrollHud = new ScrollHudForm(_palette, _selectionRect);
            _scrollHud.ToggleModeClicked += delegate
            {
                _scrollManualMode = !_scrollManualMode;
                _scrollAwaitSettle = false;
                _scrollPaused = false;
                _scrollCursorParked = false;
                _consecutiveNoMove = 0;
                _subNotchNoMoveStreak = 0;
                _autoBacktrackAttempts = 0;
                _autoBacktrackCycles = 0;
                _scrollSettleChecks = 0;
                HelperUtils.SafeDispose(ref _scrollSettleProbe);
                HelperUtils.SafeDispose(ref _manualFallbackBaseline);
                if (!_scrollManualMode)
                {
                    // Resume conservatively without jumping back up to a large multi-notch step.
                    _autoScrollDelta = Math.Min(_autoScrollDelta, _selectionRect.Height < 520 ? 60 : 120);
                }
                UpdateScrollHud(_scrollManualMode ? "手动模式：请向下滚动，完成后点「完成长图」" : "已切回自动滚动采样…", false);
            };
            _scrollHud.FinishClicked += delegate { FinishScrollCapture(); };
            _scrollHud.CancelClicked += delegate { ExitScrollModeToLocked(); };
            _scrollHud.ShowTopMostNoActivate(_scrollHud.Location);

            // Capture Frame 0 immediately.
            using (Bitmap frame0 = NativeMethods.CaptureScreenRegion(_selectionRect))
            {
                if (frame0 != null)
                {
                    ScrollStepReport rep0 = _stitcher.PushFrame(frame0);
                    Bitmap thumb = _stitcher.RenderPreviewThumbnail(180, 175);
                    UpdateScrollHud(rep0, "自动滚动采样中…", false, thumb);
                }
            }

            _scrollTimer = new System.Windows.Forms.Timer();
            _scrollTimer.Interval = 220;
            _scrollTimer.Tick += OnScrollTimerTick;
            _scrollTimer.Start();
        }

        private void OnScrollTimerTick(object sender, EventArgs e)
        {
            if (_completed || _phase != OverlayPhase.ScrollCapture || _stitcher == null || _scrollPaused) return;

            // Detect target window minimized/closed so we preserve already stitched frames instead of corrupting them.
            if (_scrollTargetHwnd != IntPtr.Zero && (!NativeMethods.IsWindowVisible(_scrollTargetHwnd) || NativeMethods.IsIconic(_scrollTargetHwnd)))
            {
                _scrollPaused = true;
                UpdateScrollHud("目标窗口已最小化或关闭，点「完成长图」可保存已拼接部分", true);
                return;
            }

            if (_scrollManualMode)
            {
                _scrollTimer.Interval = 90;
                using (Bitmap frame = NativeMethods.CaptureScreenRegion(_selectionRect))
                {
                    if (frame != null)
                    {
                        if (_manualFallbackBaseline != null)
                        {
                            // Do not spam manual mismatch hints before the user actually scrolls manually.
                            if (ScrollStitcher.ComputeQuickFrameMad(_manualFallbackBaseline, frame) < 1.2)
                            {
                                return;
                            }
                            HelperUtils.SafeDispose(ref _manualFallbackBaseline);
                        }
                        ProcessScrollFrame(frame, true);
                    }
                }
                return;
            }

            // Auto-scroll mode: park cursor at center of ROI (away from right scrollbar/outline),
            // send calibrated wheel deltas (supporting sub-notch precision), and confirm smooth-scroll settle.
            if (!_scrollAwaitSettle)
            {
                if (!_scrollCursorParked)
                {
                    int safeX = _selectionRect.Left + _selectionRect.Width / 2;
                    int safeY = _selectionRect.Top + _selectionRect.Height / 2;
                    NativeMethods.SetCursorPos(safeX, safeY);
                    _scrollCursorParked = true;
                }
                _lastSentDelta = HelperUtils.Clamp(_autoScrollDelta, 30, 360);
                NativeMethods.SendMouseWheel(-_lastSentDelta);
                _scrollAwaitSettle = true;
                _scrollSettleChecks = 0;
                HelperUtils.SafeDispose(ref _scrollSettleProbe);
                _scrollTimer.Interval = 260;
                return;
            }

            Bitmap sampled = NativeMethods.CaptureScreenRegion(_selectionRect);
            if (sampled == null) return;

            // Confirm smooth-scroll animation has completely stopped (max 5 extra checks = ~810ms).
            if (_scrollSettleProbe == null)
            {
                _scrollSettleProbe = sampled;
                _scrollSettleChecks = 1;
                _scrollTimer.Interval = 110;
                return;
            }

            double settleDelta = ScrollStitcher.ComputeQuickFrameMad(_scrollSettleProbe, sampled);
            if (settleDelta >= 1.0 && _scrollSettleChecks < 5)
            {
                HelperUtils.SafeDispose(ref _scrollSettleProbe);
                _scrollSettleProbe = sampled;
                _scrollSettleChecks++;
                _scrollTimer.Interval = 110;
                return;
            }

            HelperUtils.SafeDispose(ref _scrollSettleProbe);
            _scrollAwaitSettle = false;
            _scrollSettleChecks = 0;
            try
            {
                ProcessScrollFrame(sampled, false);
            }
            finally
            {
                HelperUtils.SafeDispose(sampled);
            }
        }

        private void SwitchToManualWithBaseline(Bitmap currentFrame, ScrollStepReport rep, string status)
        {
            _scrollManualMode = true;
            _consecutiveNoMove = 0;
            _subNotchNoMoveStreak = 0;
            _autoBacktrackAttempts = 0;
            _autoBacktrackCycles = 0;
            HelperUtils.SafeDispose(ref _manualFallbackBaseline);
            if (currentFrame != null)
            {
                try { _manualFallbackBaseline = new Bitmap(currentFrame); } catch { }
            }
            UpdateScrollHud(rep, status, true, null);
        }

        private void ProcessScrollFrame(Bitmap frame, bool isManual)
        {
            ScrollStepReport rep = _stitcher.PushFrame(frame);

            if (rep.Outcome == ScrollFrameOutcome.Accepted)
            {
                _consecutiveNoMove = 0;
                _subNotchNoMoveStreak = 0;
                bool recoveredFromBacktrack = _autoBacktrackAttempts > 0 || _autoBacktrackCycles > 0;
                _autoBacktrackAttempts = 0;
                _autoBacktrackCycles = 0;

                if (!isManual)
                {
                    // Exact proportional velocity calibration: target ~32% of active viewport height per wheel pulse
                    // so every step retains a safe ~55%-78% overlap band across all DPI and smooth-scroll settings.
                    int activeH = Math.Max(1, _stitcher.ActiveBandHeight);
                    double stepRatio = (double)rep.DeltaY / activeH;
                    if (stepRatio > 0.44)
                    {
                        int scaledDown = (int)Math.Round(_lastSentDelta * (0.30 / stepRatio));
                        _autoScrollDelta = HelperUtils.Clamp(Math.Min(_autoScrollDelta - 15, scaledDown), 30, 360);
                    }
                    else if (!recoveredFromBacktrack && stepRatio < 0.20)
                    {
                        double mult = Math.Min(1.65, 0.32 / Math.Max(0.05, stepRatio));
                        int scaledUp = (int)Math.Round(_lastSentDelta * mult);
                        _autoScrollDelta = HelperUtils.Clamp(Math.Max(_autoScrollDelta + 15, scaledUp), 30, 360);
                    }
                    _scrollTimer.Interval = 130;
                }

                string status;
                if (isManual)
                {
                    status = "手动滚动已拼接（继续滚动或点完成）";
                }
                else if (rep.HasStaticSidebar)
                {
                    status = "检测到固定侧栏，先开「仅正文」更佳";
                }
                else
                {
                    status = "自动滚动拼接中…";
                }
                Bitmap thumb = _stitcher.RenderPreviewThumbnail(180, 175);
                UpdateScrollHud(rep, status, rep.HasStaticSidebar, thumb);
                return;
            }

            if (rep.Outcome == ScrollFrameOutcome.LimitReached)
            {
                _scrollPaused = true;
                UpdateScrollHud(rep, "已达最大高度上限，请点「完成长图」保存当前结果", true, null);
                return;
            }

            if (rep.Outcome == ScrollFrameOutcome.ScrolledBackward)
            {
                if (!string.IsNullOrEmpty(rep.DebugSummary))
                {
                    try { Console.Error.WriteLine("[scroll-diag] backward manual=" + isManual + " delta=" + _lastSentDelta + " " + rep.DebugSummary); } catch { }
                }
                if (isManual)
                {
                    UpdateScrollHud(rep, "当前在已拼接区域上方，请继续向下滚动", false, null);
                    return;
                }

                // Auto-backtrack overshot above _lastFrame: halve step size and step forward cleanly.
                _autoBacktrackAttempts = 0;
                _autoBacktrackCycles++;
                if (_autoBacktrackCycles >= 3)
                {
                    SwitchToManualWithBaseline(frame, rep, "自动步幅无法收敛，已切手动模式：请缓慢向下滚动");
                    return;
                }
                _autoScrollDelta = HelperUtils.Clamp(_autoScrollDelta / 2, 30, 120);
                _consecutiveNoMove = 0;
                _scrollTimer.Interval = 150;
                UpdateScrollHud(rep, "回滚已越过衔接点，正以更小步幅向下对齐…", false, null);
                return;
            }

            if (rep.Outcome == ScrollFrameOutcome.NoOverlap)
            {
                if (!string.IsNullOrEmpty(rep.DebugSummary))
                {
                    try { Console.Error.WriteLine("[scroll-diag] no-overlap manual=" + isManual + " delta=" + _lastSentDelta + " " + rep.DebugSummary); } catch { }
                }
                if (isManual)
                {
                    UpdateScrollHud(rep, "滚动过快未匹配重叠，请稍微回滚一点对齐", true, null);
                    return;
                }

                // Auto mode overshot: shrink delta proportionally and backtrack with gentle fractional upward pulses.
                _autoScrollDelta = HelperUtils.Clamp(_autoScrollDelta / 2, 30, 240);
                _autoBacktrackAttempts++;
                if (_autoBacktrackAttempts <= 4)
                {
                    int backDelta = _autoBacktrackAttempts == 1
                        ? HelperUtils.Clamp(_lastSentDelta / 2, 30, 180)
                        : HelperUtils.Clamp(_lastSentDelta / 3, 30, 90);
                    NativeMethods.SendMouseWheel(backDelta);
                    _scrollAwaitSettle = true;
                    _scrollSettleChecks = 0;
                    HelperUtils.SafeDispose(ref _scrollSettleProbe);
                    _scrollTimer.Interval = 260;
                    UpdateScrollHud(rep, "步幅偏大，正在自动微调回滚 (" + _autoBacktrackAttempts + "/4)…", false, null);
                }
                else
                {
                    SwitchToManualWithBaseline(frame, rep, "自动对齐未恢复，已切手动模式：请缓慢向上微调对齐");
                }
                return;
            }

            // NoMovement: handle legacy Win32 sub-notch quantization before declaring blocked or bottom.
            if (!isManual)
            {
                if (_autoBacktrackAttempts > 0)
                {
                    _autoBacktrackAttempts = 0;
                    _autoBacktrackCycles++;
                    if (_autoBacktrackCycles >= 3)
                    {
                        SwitchToManualWithBaseline(frame, rep, "自动步幅无法收敛，已切手动模式：请拖滚动条缓慢下拉");
                        return;
                    }
                    _autoScrollDelta = HelperUtils.Clamp(_autoScrollDelta / 2, 30, 120);
                    _consecutiveNoMove = 0;
                    _scrollTimer.Interval = 150;
                    UpdateScrollHud(rep, "已自动回退对齐，正以小步幅继续滚动…", false, null);
                    return;
                }

                // If an app ignores sub-notch wheel deltas (<120), escalate once to a full 120 detent before giving up.
                if (_lastSentDelta < NativeMethods.WHEEL_DELTA && _subNotchNoMoveStreak < 2)
                {
                    _subNotchNoMoveStreak++;
                    if (_subNotchNoMoveStreak >= 2)
                    {
                        _autoScrollDelta = NativeMethods.WHEEL_DELTA;
                    }
                    _scrollTimer.Interval = 140;
                    return;
                }

                _consecutiveNoMove++;
                if (_stitcher.AcceptedFrames <= 1 && _consecutiveNoMove >= 3)
                {
                    SwitchToManualWithBaseline(frame, rep, "自动滚轮无响应，已切手动模式：请手动向下滚动");
                }
                else if (_stitcher.AcceptedFrames > 1 && _consecutiveNoMove >= 3)
                {
                    _scrollPaused = true;
                    UpdateScrollHud(rep, "已到达页面底部，正在生成长图…", false, null);
                    FinishScrollCapture();
                }
            }
        }

        private void FinishScrollCapture()
        {
            if (_completed) return;
            Bitmap stitched = _stitcher != null ? _stitcher.FinalizeBitmap() : null;
            CleanupScrollResources();
            CaptureSessionResult res = new CaptureSessionResult();
            res.Cancelled = false;
            res.Ok = stitched != null;
            res.Intent = CaptureIntent.Save;
            res.SelectionScreenRect = _selectionRect;
            res.Mode = "scroll";
            res.FinalBitmap = stitched;
            res.Reason = stitched != null ? "ok" : "stitch-empty";
            CompleteSession(res);
        }

        private void ExitScrollModeToLocked()
        {
            CleanupScrollResources();
            _phase = OverlayPhase.LockedAdjust;
            Show();
            SnapOverlayToVirtualBounds();
            Activate();
            PositionConfirmBarAtSelectionBottomRight();
            _confirmBar.Visible = true;
            _confirmBar.BringToFront();
            ShowHint("已取消长图，回到当前锁定选区");
            Invalidate();
        }

        private void CleanupScrollResources()
        {
            if (_scrollTimer != null)
            {
                try { _scrollTimer.Stop(); } catch { }
                HelperUtils.SafeDispose(ref _scrollTimer);
            }
            if (_hollowFrame != null)
            {
                try { _hollowFrame.Close(); } catch { }
                HelperUtils.SafeDispose(ref _hollowFrame);
            }
            if (_scrollHud != null)
            {
                try { _scrollHud.Close(); } catch { }
                HelperUtils.SafeDispose(ref _scrollHud);
            }
            HelperUtils.SafeDispose(ref _scrollSettleProbe);
            HelperUtils.SafeDispose(ref _manualFallbackBaseline);
            HelperUtils.SafeDispose(ref _stitcher);
        }

        private void CompleteSession(CaptureSessionResult res)
        {
            if (_completed) return;
            _completed = true;
            CloseExtractHover();
            CleanupScrollResources();
            _hintTimer.Stop();
            // Hand foreground focus back to the original source window BEFORE Hide() while this overlay still owns OS foreground.
            if (res != null && res.Cancelled && _restoreFocusHwnd != IntPtr.Zero && NativeMethods.IsWindowVisible(_restoreFocusHwnd))
            {
                NativeMethods.SetForegroundWindow(_restoreFocusHwnd);
            }
            Hide();
            // Defer SessionFinished + Close until current Click/Key/Tick event stack unwinds cleanly.
            BeginInvoke(new Action(delegate
            {
                Action<CaptureSessionResult> hnd = SessionFinished;
                if (hnd != null) hnd(res);
                if (!IsDisposed)
                {
                    try { Close(); } catch { }
                }
            }));
        }

        // ==================== Painting & Geometry Helpers ====================

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            Rectangle clip = Rectangle.Intersect(e.ClipRectangle, ClientRectangle);
            if (clip.Width <= 0 || clip.Height <= 0) return;

            Rectangle selLocal = ScreenToLocal(_selectionRect);

            // 1-2. Zero-alpha-blend clipped blit from pre-baked 32bppPArgb surfaces.
            g.CompositingMode = CompositingMode.SourceCopy;
            g.CompositingQuality = CompositingQuality.HighSpeed;
            g.InterpolationMode = InterpolationMode.NearestNeighbor;
            g.SmoothingMode = SmoothingMode.None;
            g.PixelOffsetMode = PixelOffsetMode.None;

            if (_dimmedPArgb != null && _crispPArgb != null)
            {
                g.DrawImage(_dimmedPArgb, clip, clip, GraphicsUnit.Pixel);
                Rectangle crispClip = Rectangle.Intersect(clip, selLocal);
                if (crispClip.Width > 0 && crispClip.Height > 0)
                {
                    g.DrawImage(_crispPArgb, crispClip, crispClip, GraphicsUnit.Pixel);
                }
            }
            else if (_snap != null)
            {
                lock (_snap.BitmapLock)
                {
                    if (!_snap.IsDisposed && _snap.DesktopBitmap != null)
                    {
                        g.DrawImage(_snap.DesktopBitmap, clip, clip, GraphicsUnit.Pixel);
                    }
                }
                g.CompositingMode = CompositingMode.SourceOver;
                using (SolidBrush dim = new SolidBrush(Color.FromArgb(118, 0, 0, 0)))
                {
                    if (selLocal.Top > 0)
                    {
                        Rectangle r = Rectangle.Intersect(clip, new Rectangle(0, 0, Width, selLocal.Top));
                        if (!r.IsEmpty) g.FillRectangle(dim, r);
                    }
                    if (selLocal.Bottom < Height)
                    {
                        Rectangle r = Rectangle.Intersect(clip, new Rectangle(0, selLocal.Bottom, Width, Height - selLocal.Bottom));
                        if (!r.IsEmpty) g.FillRectangle(dim, r);
                    }
                    if (selLocal.Left > 0)
                    {
                        Rectangle r = Rectangle.Intersect(clip, new Rectangle(0, selLocal.Top, selLocal.Left, selLocal.Height));
                        if (!r.IsEmpty) g.FillRectangle(dim, r);
                    }
                    if (selLocal.Right < Width)
                    {
                        Rectangle r = Rectangle.Intersect(clip, new Rectangle(selLocal.Right, selLocal.Top, Width - selLocal.Right, selLocal.Height));
                        if (!r.IsEmpty) g.FillRectangle(dim, r);
                    }
                }
            }

            g.CompositingMode = CompositingMode.SourceOver;

            // 3. Crisp 2px axis-aligned selection border (no anti-alias overhead needed for straight lines).
            if (clip.IntersectsWith(Rectangle.Inflate(selLocal, 4, 4)))
            {
                using (Pen borderPen = new Pen(ResolveSelectionBorderColor(), 2f))
                {
                    g.DrawRectangle(borderPen, selLocal.X, selLocal.Y, Math.Max(1, selLocal.Width - 1), Math.Max(1, selLocal.Height - 1));
                }
            }

            // 4. Resize handles in LockedAdjust mode.
            if (_phase == OverlayPhase.LockedAdjust && clip.IntersectsWith(Rectangle.Inflate(selLocal, 10, 10)))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                Color handleStroke = _palette.HasCustomSkin ? _palette.AccentBg : Color.FromArgb(37, 99, 235);
                DrawHandles(g, selLocal, handleStroke);
            }

            // 5. Rounded elevated dimension badge above top-left of selection.
            string sizeBadge;
            Rectangle badgeRect = ComputeDimensionBadgeRect(selLocal, out sizeBadge);
            _lastPaintedBadgeRect = badgeRect;
            if (clip.IntersectsWith(Rectangle.Inflate(badgeRect, 18, 18)))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                DrawHudCapsule(
                    g,
                    badgeRect,
                    sizeBadge,
                    Color.FromArgb(236, 34, 40, 54),
                    Color.FromArgb(236, 20, 24, 34),
                    Color.FromArgb(95, 148, 163, 184));
            }

            // 6. Soft multi-layer elevation drop shadow beneath the rounded bottom-right confirm capsule.
            if (_confirmBar.Visible && clip.IntersectsWith(Rectangle.Inflate(_confirmBar.Bounds, 18, 18)))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                OverlayVisuals.PaintSoftCapsuleShadow(g, _confirmBar.Bounds, _confirmBarRadius);
            }

            // 7. Optional non-blocking rounded hint pill anchored cleanly near the bottom-right confirm bar.
            Rectangle hintRect = ComputeHintRect();
            _lastPaintedHintRect = hintRect;
            if (!hintRect.IsEmpty && clip.IntersectsWith(Rectangle.Inflate(hintRect, 18, 18)))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                DrawHudCapsule(
                    g,
                    hintRect,
                    _hintText,
                    Color.FromArgb(240, 38, 49, 68),
                    Color.FromArgb(240, 24, 32, 48),
                    Color.FromArgb(140, 96, 165, 250));
            }
        }

        private Rectangle GetActiveMonitorLocalBounds()
        {
            if (_activeMonitorBounds.Width > 0 && _activeMonitorBounds.Height > 0)
            {
                Rectangle localMon = Rectangle.Intersect(ScreenToLocal(_activeMonitorBounds), ClientRectangle);
                if (localMon.Width > 60 && localMon.Height > 60)
                {
                    return localMon;
                }
            }
            return ClientRectangle;
        }

        private Rectangle ComputeHintRect()
        {
            if (string.IsNullOrEmpty(_hintText) || _confirmBar == null || !_confirmBar.Visible || _hudFont == null)
            {
                return Rectangle.Empty;
            }
            Rectangle mon = GetActiveMonitorLocalBounds();
            Size hintSz = TextRenderer.MeasureText(_hintText, _hudFont);
            int hintW = hintSz.Width + 22;
            int hintH = hintSz.Height + 10;
            int minX = mon.Left + 8;
            int maxX = Math.Max(minX, mon.Right - hintW - 8);
            int hx = HelperUtils.Clamp(_confirmBar.Right - hintW, minX, maxX);
            int hy = _confirmBar.Top - hintH - 10;
            if (hy < mon.Top + 8)
            {
                hy = Math.Min(Math.Max(mon.Top + 8, mon.Bottom - hintH - 8), _confirmBar.Bottom + 10);
            }
            return new Rectangle(hx, hy, hintW, hintH);
        }

        private Rectangle ComputeDimensionBadgeRect(Rectangle selLocal, out string sizeBadge)
        {
            string phaseHint;
            if (_phase == OverlayPhase.LockedAdjust)
            {
                phaseHint = _directTranslateMode
                    ? "  (截图翻译 · 可拖边框调整 · Enter翻译 · Esc取消)"
                    : "  (已锁定 · 可拖边框调整 · Enter确认 · Esc取消)";
            }
            else if (_directTranslateMode)
            {
                phaseHint = _windowFocusEnabled && _hoverRegionStack.Count > 1
                    ? "  (区域 " + (_hoverDepthIndex + 1) + "/" + _hoverRegionStack.Count + " · 拖框直接翻译 · 单击锁定 · Esc取消)"
                    : "  (拖框直接翻译 · 单击锁定窗口 · Esc取消)";
            }
            else if (_windowFocusEnabled)
            {
                if (_hoverRegionStack.Count > 1)
                {
                    phaseHint = "  (区域 " + (_hoverDepthIndex + 1) + "/" + _hoverRegionStack.Count + " · 滚轮/Tab切层级 · 单击锁定 · 拖框自选)";
                }
                else
                {
                    phaseHint = "  (移动聚焦窗口/区域 · 单击锁定 · 拖框自选 · Esc取消)";
                }
            }
            else
            {
                phaseHint = "  (单击锁定全屏 · 拖框自选 · Esc取消)";
            }
            sizeBadge = _selectionRect.Width + " × " + _selectionRect.Height + " px" + phaseHint;
            Size badgeSz = TextRenderer.MeasureText(sizeBadge, _hudFont);
            int badgeW = badgeSz.Width + 18;
            int badgeH = badgeSz.Height + 10;
            Rectangle mon = GetActiveMonitorLocalBounds();
            int minX = mon.Left + 8;
            int maxX = Math.Max(minX, mon.Right - badgeW - 8);
            int bx = HelperUtils.Clamp(selLocal.Left, minX, maxX);
            int by = selLocal.Top - badgeH - 10;
            if (by < mon.Top + 8)
            {
                by = Math.Min(Math.Max(mon.Top + 8, mon.Bottom - badgeH - 8), selLocal.Top + 10);
            }
            return new Rectangle(bx, by, badgeW, badgeH);
        }

        private Color ResolveSelectionBorderColor()
        {
            bool locked = _phase == OverlayPhase.LockedAdjust;
            if (_palette.HasCustomSkin)
            {
                return locked ? _palette.AccentBg : _palette.AccentTop;
            }
            return locked ? Color.FromArgb(59, 130, 246) : Color.FromArgb(96, 165, 250);
        }

        private void DrawHudCapsule(Graphics g, Rectangle rect, string text, Color topColor, Color bottomColor, Color borderColor)
        {
            OverlayVisuals.PaintSoftCapsuleShadow(g, rect, 8);
            using (GraphicsPath path = OverlayVisuals.CreateRoundedPath(rect, 8))
            using (LinearGradientBrush bg = new LinearGradientBrush(rect, topColor, bottomColor, LinearGradientMode.Vertical))
            using (Pen pen = new Pen(borderColor, 1f))
            {
                g.FillPath(bg, path);
                g.DrawPath(pen, path);
            }
            TextRenderer.DrawText(g, text, _hudFont, rect, Color.White, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        private static void DrawHandles(Graphics g, Rectangle r, Color strokeColor)
        {
            Point[] pts = GetHandlePoints(r);
            using (SolidBrush shadow = new SolidBrush(Color.FromArgb(90, 0, 0, 0)))
            using (SolidBrush fill = new SolidBrush(Color.White))
            using (Pen stroke = new Pen(strokeColor, 2f))
            {
                for (int i = 0; i < pts.Length; i++)
                {
                    Rectangle sh = new Rectangle(pts[i].X - 5, pts[i].Y - 4, 10, 10);
                    Rectangle hr = new Rectangle(pts[i].X - 5, pts[i].Y - 5, 10, 10);
                    g.FillEllipse(shadow, sh);
                    g.FillEllipse(fill, hr);
                    g.DrawEllipse(stroke, hr);
                }
            }
        }

        private static Point[] GetHandlePoints(Rectangle r)
        {
            int mx = r.Left + r.Width / 2;
            int my = r.Top + r.Height / 2;
            return new Point[]
            {
                new Point(r.Left, r.Top),
                new Point(mx, r.Top),
                new Point(r.Right, r.Top),
                new Point(r.Right, my),
                new Point(r.Right, r.Bottom),
                new Point(mx, r.Bottom),
                new Point(r.Left, r.Bottom),
                new Point(r.Left, my)
            };
        }

        private DragHandle HitTestLockedHandles(Point screenPt)
        {
            Rectangle r = _selectionRect;
            int mx = r.Left + r.Width / 2;
            int my = r.Top + r.Height / 2;

            if (Near(screenPt, r.Left, r.Top)) return DragHandle.NW;
            if (Near(screenPt, r.Right, r.Top)) return DragHandle.NE;
            if (Near(screenPt, r.Left, r.Bottom)) return DragHandle.SW;
            if (Near(screenPt, r.Right, r.Bottom)) return DragHandle.SE;
            if (Near(screenPt, mx, r.Top) || (Math.Abs(screenPt.Y - r.Top) <= 6 && screenPt.X >= r.Left && screenPt.X <= r.Right)) return DragHandle.N;
            if (Near(screenPt, mx, r.Bottom) || (Math.Abs(screenPt.Y - r.Bottom) <= 6 && screenPt.X >= r.Left && screenPt.X <= r.Right)) return DragHandle.S;
            if (Near(screenPt, r.Left, my) || (Math.Abs(screenPt.X - r.Left) <= 6 && screenPt.Y >= r.Top && screenPt.Y <= r.Bottom)) return DragHandle.W;
            if (Near(screenPt, r.Right, my) || (Math.Abs(screenPt.X - r.Right) <= 6 && screenPt.Y >= r.Top && screenPt.Y <= r.Bottom)) return DragHandle.E;
            if (r.Contains(screenPt)) return DragHandle.Move;
            return DragHandle.None;
        }

        private static bool Near(Point pt, int x, int y)
        {
            return Math.Abs(pt.X - x) <= HandleHitSize && Math.Abs(pt.Y - y) <= HandleHitSize;
        }

        private static Cursor CursorForHandle(DragHandle h)
        {
            switch (h)
            {
                case DragHandle.NW:
                case DragHandle.SE: return Cursors.SizeNWSE;
                case DragHandle.NE:
                case DragHandle.SW: return Cursors.SizeNESW;
                case DragHandle.N:
                case DragHandle.S: return Cursors.SizeNS;
                case DragHandle.E:
                case DragHandle.W: return Cursors.SizeWE;
                case DragHandle.Move: return Cursors.SizeAll;
                default: return Cursors.Default;
            }
        }

        private void ApplyHandleDrag(Point screenPt)
        {
            int dx = screenPt.X - _dragStartScreen.X;
            int dy = screenPt.Y - _dragStartScreen.Y;
            Rectangle vb = _snap.VirtualBounds;

            if (_dragHandle == DragHandle.Move)
            {
                int nx = Math.Max(vb.Left, Math.Min(vb.Right - _dragStartRect.Width, _dragStartRect.X + dx));
                int ny = Math.Max(vb.Top, Math.Min(vb.Bottom - _dragStartRect.Height, _dragStartRect.Y + dy));
                _selectionRect = new Rectangle(nx, ny, _dragStartRect.Width, _dragStartRect.Height);
                return;
            }

            int l = _dragStartRect.Left;
            int t = _dragStartRect.Top;
            int r = _dragStartRect.Right;
            int b = _dragStartRect.Bottom;

            if (_dragHandle == DragHandle.W || _dragHandle == DragHandle.NW || _dragHandle == DragHandle.SW)
                l = Math.Max(vb.Left, Math.Min(r - 16, l + dx));
            if (_dragHandle == DragHandle.E || _dragHandle == DragHandle.NE || _dragHandle == DragHandle.SE)
                r = Math.Min(vb.Right, Math.Max(l + 16, r + dx));
            if (_dragHandle == DragHandle.N || _dragHandle == DragHandle.NW || _dragHandle == DragHandle.NE)
                t = Math.Max(vb.Top, Math.Min(b - 16, t + dy));
            if (_dragHandle == DragHandle.S || _dragHandle == DragHandle.SW || _dragHandle == DragHandle.SE)
                b = Math.Min(vb.Bottom, Math.Max(t + 16, b + dy));

            _selectionRect = Rectangle.FromLTRB(l, t, r, b);
        }

        private void UpdateActiveMonitor(Point screenPt)
        {
            Screen scr = Screen.FromPoint(screenPt);
            if (scr != null)
            {
                _activeMonitorBounds = Rectangle.Intersect(scr.Bounds, _snap.VirtualBounds);
            }
        }

        private Point LocalToScreen(Point local)
        {
            return new Point(local.X + _snap.VirtualBounds.X, local.Y + _snap.VirtualBounds.Y);
        }

        private Rectangle ScreenToLocal(Rectangle screen)
        {
            return new Rectangle(screen.X - _snap.VirtualBounds.X, screen.Y - _snap.VirtualBounds.Y, screen.Width, screen.Height);
        }

        private static Rectangle NormalizeRect(Point a, Point b)
        {
            int x1 = Math.Min(a.X, b.X);
            int y1 = Math.Min(a.Y, b.Y);
            int x2 = Math.Max(a.X, b.X);
            int y2 = Math.Max(a.Y, b.Y);
            return Rectangle.FromLTRB(x1, y1, x2, y2);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                CleanupScrollResources();
                if (_confirmBar != null)
                {
                    Region barRgn = _confirmBar.Region;
                    _confirmBar.Region = null;
                    HelperUtils.SafeDispose(barRgn);
                }
                HelperUtils.SafeDispose(_extractHoverTimer);
                HelperUtils.SafeDispose(_extractHover);
                HelperUtils.SafeDispose(_hintTimer);
                HelperUtils.SafeDispose(ref _crispPArgb);
                HelperUtils.SafeDispose(ref _dimmedPArgb);
                HelperUtils.SafeDispose(ref _barFont);
                HelperUtils.SafeDispose(ref _barBoldFont);
                HelperUtils.SafeDispose(ref _hudFont);
            }
            base.Dispose(disposing);
        }
    }
}

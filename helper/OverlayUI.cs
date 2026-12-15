using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Windows.Forms;

namespace SelectionHelper
{
    internal sealed class ThemePalette
    {
        public Color Surface;
        public Color SurfaceTop;
        public Color SurfaceBottom;
        public Color SurfaceAlt;
        public Color Border;
        public Color HighlightTop;
        public Color TextPrimary;
        public Color TextMuted;
        public Color HoverBg;
        public Color AccentBg;
        public Color AccentTop;
        public Color AccentHoverBg;
        public Color AccentText;
        public Color DangerBg;
        public Color DangerText;
        public Color Divider;
        public bool IsDark;
        public bool HasCustomSkin;
        public string SkinId = "default";

        public static ThemePalette ForTheme(string theme)
        {
            bool dark = !string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase);
            ThemePalette p = new ThemePalette();
            p.IsDark = dark;
            p.HasCustomSkin = false;
            p.SkinId = "default";
            if (dark)
            {
                p.Surface = Color.FromArgb(32, 35, 45);
                p.SurfaceTop = Color.FromArgb(42, 46, 58);
                p.SurfaceBottom = Color.FromArgb(25, 28, 36);
                p.SurfaceAlt = Color.FromArgb(22, 24, 31);
                p.Border = Color.FromArgb(74, 81, 102);
                p.HighlightTop = Color.FromArgb(36, 255, 255, 255);
                p.TextPrimary = Color.FromArgb(245, 247, 250);
                p.TextMuted = Color.FromArgb(160, 168, 182);
                p.HoverBg = Color.FromArgb(52, 57, 73);
                p.AccentTop = Color.FromArgb(79, 146, 252);
                p.AccentBg = Color.FromArgb(46, 114, 232);
                p.AccentHoverBg = Color.FromArgb(37, 99, 224);
                p.AccentText = Color.White;
                p.DangerBg = Color.FromArgb(220, 38, 38);
                p.DangerText = Color.White;
                p.Divider = Color.FromArgb(60, 66, 84);
            }
            else
            {
                p.Surface = Color.FromArgb(252, 253, 255);
                p.SurfaceTop = Color.FromArgb(255, 255, 255);
                p.SurfaceBottom = Color.FromArgb(243, 246, 251);
                p.SurfaceAlt = Color.FromArgb(246, 248, 252);
                p.Border = Color.FromArgb(202, 210, 224);
                p.HighlightTop = Color.FromArgb(220, 255, 255, 255);
                p.TextPrimary = Color.FromArgb(17, 24, 39);
                p.TextMuted = Color.FromArgb(100, 110, 126);
                p.HoverBg = Color.FromArgb(234, 240, 248);
                p.AccentTop = Color.FromArgb(58, 128, 248);
                p.AccentBg = Color.FromArgb(37, 99, 235);
                p.AccentHoverBg = Color.FromArgb(29, 78, 216);
                p.AccentText = Color.White;
                p.DangerBg = Color.FromArgb(220, 38, 38);
                p.DangerText = Color.White;
                p.Divider = Color.FromArgb(224, 229, 238);
            }
            return p;
        }

        public static ThemePalette FromSkinDictionary(Dictionary<string, object> raw, string skinId, string fallbackTheme)
        {
            if (raw == null || raw.Count == 0 || string.IsNullOrEmpty(skinId) || string.Equals(skinId, "default", StringComparison.OrdinalIgnoreCase))
            {
                return ForTheme(fallbackTheme);
            }

            bool isDark = HelperUtils.GetBool(raw, "isDark", !string.Equals(fallbackTheme, "light", StringComparison.OrdinalIgnoreCase));

            ThemePalette p = ForTheme(isDark ? "dark" : "light");
            p.IsDark = isDark;
            p.HasCustomSkin = true;
            p.SkinId = skinId;

            p.Surface = ReadColor(raw, "surface", p.Surface, false);
            p.SurfaceTop = ReadColor(raw, "surfaceTop", p.SurfaceTop, false);
            p.SurfaceBottom = ReadColor(raw, "surfaceBottom", p.SurfaceBottom, false);
            p.SurfaceAlt = ReadColor(raw, "surfaceAlt", p.SurfaceAlt, false);
            p.Border = ReadColor(raw, "border", p.Border, false);
            p.HighlightTop = ReadColor(raw, "highlightTop", p.HighlightTop, true);
            p.TextPrimary = ReadColor(raw, "textPrimary", p.TextPrimary, false);
            p.TextMuted = ReadColor(raw, "textMuted", p.TextMuted, false);
            p.HoverBg = ReadColor(raw, "hoverBg", p.HoverBg, false);
            p.AccentBg = ReadColor(raw, "accentBg", p.AccentBg, false);
            p.AccentHoverBg = ReadColor(raw, "accentHoverBg", p.AccentHoverBg, false);
            p.AccentTop = ReadColor(raw, "accentTop", BlendTowardsWhite(p.AccentBg, 0.16f), false);
            p.AccentText = ReadColor(raw, "accentText", p.AccentText, false);
            p.DangerBg = ReadColor(raw, "dangerBg", p.DangerBg, false);
            p.DangerText = ReadColor(raw, "dangerText", p.DangerText, false);
            p.Divider = ReadColor(raw, "divider", p.Divider, false);
            return p;
        }

        private static Color ReadColor(Dictionary<string, object> raw, string key, Color fallback, bool allowAlpha)
        {
            string rawHex = HelperUtils.GetString(raw, key, null);
            if (rawHex == null) return fallback;
            Color parsed;
            if (TryParseHexColor(rawHex, out parsed))
            {
                return allowAlpha ? parsed : Color.FromArgb(255, parsed.R, parsed.G, parsed.B);
            }
            return fallback;
        }

        public static bool TryParseHexColor(string hex, out Color color)
        {
            color = Color.Empty;
            if (string.IsNullOrWhiteSpace(hex)) return false;
            string s = hex.Trim();
            if (s.StartsWith("#")) s = s.Substring(1);
            if (s.Length == 6)
            {
                int rgb;
                if (!int.TryParse(s, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out rgb)) return false;
                color = Color.FromArgb(255, (rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
                return true;
            }
            if (s.Length == 8)
            {
                uint argb;
                if (!uint.TryParse(s, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out argb)) return false;
                color = Color.FromArgb((int)((argb >> 24) & 0xFF), (int)((argb >> 16) & 0xFF), (int)((argb >> 8) & 0xFF), (int)(argb & 0xFF));
                return true;
            }
            return false;
        }

        private static Color BlendTowardsWhite(Color c, float amount)
        {
            int r = Math.Min(255, (int)Math.Round(c.R + (255 - c.R) * amount));
            int g = Math.Min(255, (int)Math.Round(c.G + (255 - c.G) * amount));
            int b = Math.Min(255, (int)Math.Round(c.B + (255 - c.B) * amount));
            return Color.FromArgb(c.A, r, g, b);
        }
    }

    internal static class OverlayVisuals
    {
        public static GraphicsPath CreateRoundedPath(Rectangle bounds, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int r = Math.Max(1, Math.Min(radius, Math.Min(bounds.Width, bounds.Height) / 2));
            int d = r * 2;
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void PaintElevatedWindowBackground(Graphics g, Size size, ThemePalette palette)
        {
            if (size.Width <= 2 || size.Height <= 2 || palette == null) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle full = new Rectangle(0, 0, size.Width, size.Height);
            using (LinearGradientBrush grad = new LinearGradientBrush(full, palette.SurfaceTop, palette.SurfaceBottom, LinearGradientMode.Vertical))
            {
                g.FillRectangle(grad, full);
            }
            if (palette.HasCustomSkin)
            {
                Rectangle stripe = new Rectangle(0, 0, size.Width, 3);
                using (LinearGradientBrush accentGrad = new LinearGradientBrush(stripe, palette.AccentTop, palette.AccentBg, LinearGradientMode.Horizontal))
                {
                    g.FillRectangle(accentGrad, stripe);
                }
            }
            int rimY = palette.HasCustomSkin ? 3 : 1;
            using (Pen rim = new Pen(palette.HighlightTop, 1f))
            {
                int inset = Math.Min(12, size.Width / 6);
                g.DrawLine(rim, inset, rimY, Math.Max(inset + 1, size.Width - inset), rimY);
            }
        }

        public static void PaintElevatedRoundedPanel(Graphics g, Size size, int radius, ThemePalette palette)
        {
            if (size.Width <= 2 || size.Height <= 2 || palette == null) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle rect = new Rectangle(0, 0, size.Width - 1, size.Height - 1);
            using (GraphicsPath path = CreateRoundedPath(rect, radius))
            using (LinearGradientBrush grad = new LinearGradientBrush(rect, palette.SurfaceTop, palette.SurfaceBottom, LinearGradientMode.Vertical))
            using (Pen borderPen = new Pen(palette.Border, 1.2f))
            {
                g.FillPath(grad, path);
                if (palette.HasCustomSkin)
                {
                    GraphicsState st = g.Save();
                    g.SetClip(path);
                    Rectangle stripe = new Rectangle(0, 0, size.Width, 3);
                    using (LinearGradientBrush accentGrad = new LinearGradientBrush(stripe, palette.AccentTop, palette.AccentBg, LinearGradientMode.Horizontal))
                    {
                        g.FillRectangle(accentGrad, stripe);
                    }
                    g.Restore(st);
                }
                g.DrawPath(borderPen, path);
            }
            int rimY = palette.HasCustomSkin ? 3 : 1;
            using (Pen rim = new Pen(palette.HighlightTop, 1f))
            {
                int inset = Math.Min(radius + 2, size.Width / 4);
                g.DrawLine(rim, inset, rimY, Math.Max(inset + 1, size.Width - inset), rimY);
            }
        }

        public static void PaintSoftCapsuleShadow(Graphics g, Rectangle bounds, int radius)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int[] spreads = new int[] { 10, 7, 5, 3, 1 };
            int[] offsetsY = new int[] { 6, 4, 3, 2, 1 };
            int[] alphas = new int[] { 14, 20, 28, 38, 48 };
            for (int i = 0; i < spreads.Length; i++)
            {
                Rectangle r = Rectangle.Inflate(bounds, spreads[i], spreads[i]);
                r.Offset(0, offsetsY[i]);
                using (GraphicsPath p = CreateRoundedPath(r, radius + spreads[i] / 2))
                using (SolidBrush br = new SolidBrush(Color.FromArgb(alphas[i], 0, 0, 0)))
                {
                    g.FillPath(br, p);
                }
            }
        }
    }

    internal static class ScaleBounds
    {
        public const int MinToolbarScale = 80;
        public const int MaxToolbarScale = 160;
        public const int MinFontScale = 80;
        public const int MaxFontScale = 180;

        public static int ClampToolbar(int val)
        {
            return HelperUtils.Clamp(val, MinToolbarScale, MaxToolbarScale);
        }

        public static int ClampFont(int val)
        {
            return HelperUtils.Clamp(val, MinFontScale, MaxFontScale);
        }
    }

    internal abstract class NonActivatingOverlayForm : Form
    {
        protected NonActivatingOverlayForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            DoubleBuffered = true;
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= NativeMethods.WS_EX_TOPMOST | NativeMethods.WS_EX_TOOLWINDOW | NativeMethods.WS_EX_NOACTIVATE;
                cp.ClassStyle |= NativeMethods.CS_DROPSHADOW;
                return cp;
            }
        }

        protected Color FrameBorderColor = Color.FromArgb(74, 81, 102);

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeMethods.ApplyRoundedCorners(Handle, FrameBorderColor);
        }

        protected void UpdateElevatedFrameBorder(Color borderColor)
        {
            FrameBorderColor = borderColor;
            if (IsHandleCreated)
            {
                NativeMethods.ApplyRoundedCorners(Handle, borderColor);
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            base.WndProc(ref m);
            if (m.Msg == NativeMethods.WM_DPICHANGED)
            {
                OnOverlayDpiChanged();
            }
        }

        protected virtual void OnOverlayDpiChanged()
        {
        }

        protected float GetDpiScaleForPoint(Point? targetPt)
        {
            if (targetPt.HasValue)
            {
                return NativeMethods.GetMonitorDpiScaleAt(targetPt.Value);
            }
            return GetDpiScale();
        }

        public void ShowTopMostNoActivate(Point loc)
        {
            Location = loc;
            if (!Visible)
            {
                Show();
            }
            NativeMethods.SetWindowPos(
                Handle,
                NativeMethods.HWND_TOPMOST,
                loc.X,
                loc.Y,
                Width,
                Height,
                NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_SHOWWINDOW);
        }

        public void MoveTopMostNoActivate(Point loc)
        {
            Location = loc;
            if (!Visible || !IsHandleCreated) return;
            NativeMethods.SetWindowPos(
                Handle,
                NativeMethods.HWND_TOPMOST,
                loc.X,
                loc.Y,
                Width,
                Height,
                NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_NOSIZE);
        }

        public static Point ClampDraggedLocation(Point proposedLoc, Size popupSize, Point cursorPt)
        {
            Screen screen = Screen.FromPoint(cursorPt);
            Rectangle wa = screen != null ? screen.WorkingArea : Screen.PrimaryScreen.WorkingArea;
            int margin = 4;
            int x = HelperUtils.Clamp(proposedLoc.X, wa.Left + margin, wa.Right - popupSize.Width - margin);
            int y = HelperUtils.Clamp(proposedLoc.Y, wa.Top + margin, wa.Bottom - popupSize.Height - margin);
            return new Point(x, y);
        }

        protected float GetDpiScale()
        {
            return DeviceDpi > 0 ? DeviceDpi / 96f : 1f;
        }

        protected static Font UpdateFontIfChanged(Font current, float sizePt, FontStyle style, out Font toDispose)
        {
            float rounded = (float)Math.Round(sizePt, 1);
            if (current != null && current.Style == style && Math.Abs(current.Size - rounded) < 0.05f)
            {
                toDispose = null;
                return current;
            }
            toDispose = current;
            return new Font("Microsoft YaHei UI", rounded, style, GraphicsUnit.Point);
        }

        protected static void SafeDisposeFont(Font font)
        {
            HelperUtils.SafeDispose(font);
        }

        protected void ResizeNoActivateIfVisible()
        {
            if (!Visible) return;
            Rectangle wa = Screen.FromPoint(Location).WorkingArea;
            int x = Location.X;
            int y = Location.Y;
            if (x + Width > wa.Right - 8) x = Math.Max(wa.Left + 8, wa.Right - Width - 8);
            if (y + Height > wa.Bottom - 8) y = Math.Max(wa.Top + 8, wa.Bottom - Height - 8);
            Location = new Point(x, y);
            NativeMethods.SetWindowPos(
                Handle,
                NativeMethods.HWND_TOPMOST,
                x,
                y,
                Width,
                Height,
                NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_SHOWWINDOW);
            Invalidate();
        }

        public static Point ClampToMonitor(Rectangle anchor, Size popupSize, bool preferAbove)
        {
            Screen screen = Screen.FromPoint(HelperUtils.RectCenter(anchor));
            Rectangle wa = screen != null ? screen.WorkingArea : Screen.PrimaryScreen.WorkingArea;
            int gap = 10;

            int x = HelperUtils.Clamp(anchor.Left + (anchor.Width - popupSize.Width) / 2, wa.Left + 8, wa.Right - popupSize.Width - 8);

            int yAbove = anchor.Top - popupSize.Height - gap;
            int yBelow = anchor.Bottom + gap;
            int y;
            if (preferAbove)
            {
                y = yAbove >= wa.Top + 8 ? yAbove : yBelow;
            }
            else
            {
                y = (yBelow + popupSize.Height <= wa.Bottom - 8) ? yBelow : yAbove;
            }
            y = HelperUtils.Clamp(y, wa.Top + 8, wa.Bottom - popupSize.Height - 8);
            return new Point(x, y);
        }
    }

    internal sealed class NonActivatingRichTextBox : RichTextBox
    {
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            base.WndProc(ref m);
        }
    }

    internal sealed class PillButton : Label
    {
        private bool _hovered;
        private bool _pressed;
        private bool _isPrimary;
        private Color _normalBg;
        private Color _hoverBg;
        private Color _normalFg;

        public PillButton()
        {
            AutoSize = false;
            TextAlign = ContentAlignment.MiddleCenter;
            Cursor = Cursors.Hand;
            SetStyle(ControlStyles.SupportsTransparentBackColor | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            base.WndProc(ref m);
        }

        public void StyleColors(Color normalBg, Color hoverBg, Color fg, bool isPrimary)
        {
            _normalBg = normalBg;
            _hoverBg = hoverBg;
            _normalFg = fg;
            _isPrimary = isPrimary;
            ForeColor = fg;
            BackColor = Color.Transparent;
            Invalidate();
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            _hovered = true;
            Invalidate();
            base.OnMouseEnter(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            _hovered = false;
            _pressed = false;
            Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                _pressed = true;
                Invalidate();
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (_pressed)
            {
                _pressed = false;
                Invalidate();
            }
            base.OnMouseUp(e);
        }

        public void CancelPressedVisual()
        {
            if (_pressed)
            {
                _pressed = false;
                Invalidate();
            }
        }

        private static Color DarkenIfOpaque(Color c, float amount)
        {
            return c.A == 0 ? Color.Transparent : ControlPaint.Dark(c, amount);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle rect = new Rectangle(0, 0, Math.Max(2, Width - 1), Math.Max(2, Height - 1));
            int radius = Math.Max(7, Math.Min(11, Height / 3));

            Color baseBg;
            if (!Enabled) baseBg = DarkenIfOpaque(_normalBg, 0.06f);
            else if (_pressed) baseBg = DarkenIfOpaque(_hoverBg, 0.08f);
            else if (_hovered) baseBg = _hoverBg;
            else baseBg = _normalBg;

            using (GraphicsPath path = OverlayVisuals.CreateRoundedPath(rect, radius))
            {
                if (_isPrimary && Enabled)
                {
                    Color topGrad = _pressed ? baseBg : ControlPaint.Light(baseBg, 0.14f);
                    using (LinearGradientBrush grad = new LinearGradientBrush(rect, topGrad, baseBg, LinearGradientMode.Vertical))
                    {
                        e.Graphics.FillPath(grad, path);
                    }
                    using (Pen rim = new Pen(Color.FromArgb(62, 255, 255, 255), 1f))
                    {
                        e.Graphics.DrawPath(rim, path);
                    }
                }
                else
                {
                    if (baseBg.A > 0)
                    {
                        using (SolidBrush br = new SolidBrush(baseBg))
                        {
                            e.Graphics.FillPath(br, path);
                        }
                    }
                    if (_hovered && Enabled)
                    {
                        bool lightSurface = baseBg.GetBrightness() > 0.55f;
                        Color rimCol = lightSurface ? Color.FromArgb(45, 0, 0, 0) : Color.FromArgb(44, 255, 255, 255);
                        using (Pen rim = new Pen(rimCol, 1f))
                        {
                            e.Graphics.DrawPath(rim, path);
                        }
                    }
                }
            }

            Color fg = Enabled ? _normalFg : Color.FromArgb(120, _normalFg);
            Rectangle textRect = _pressed ? new Rectangle(0, 1, Width, Height) : new Rectangle(0, 0, Width, Height);
            TextRenderer.DrawText(e.Graphics, Text, Font, textRect, fg, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        }
    }

    internal sealed class DragGripControl : Control
    {
        private bool _hovered;
        private Color _dotColor = Color.FromArgb(160, 168, 182);
        private Color _hoverDotColor = Color.FromArgb(245, 247, 250);
        private Color _hoverBg = Color.FromArgb(52, 57, 73);

        public DragGripControl()
        {
            Cursor = Cursors.SizeAll;
            TabStop = false;
            SetStyle(ControlStyles.SupportsTransparentBackColor | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
            BackColor = Color.Transparent;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(NativeMethods.MA_NOACTIVATE);
                return;
            }
            base.WndProc(ref m);
        }

        public void StyleColors(Color dotColor, Color hoverDotColor, Color hoverBg)
        {
            _dotColor = dotColor;
            _hoverDotColor = hoverDotColor;
            _hoverBg = hoverBg;
            Invalidate();
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            _hovered = true;
            Invalidate();
            base.OnMouseEnter(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            _hovered = false;
            Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            if (_hovered && Width > 4 && Height > 4)
            {
                Rectangle bgRect = new Rectangle(0, 0, Width - 1, Height - 1);
                using (GraphicsPath path = OverlayVisuals.CreateRoundedPath(bgRect, Math.Max(5, Width / 3)))
                using (SolidBrush br = new SolidBrush(_hoverBg))
                {
                    e.Graphics.FillPath(br, path);
                }
            }
            int dotSize = Math.Max(2, Math.Min(3, Width / 5));
            int colGap = Math.Max(3, dotSize + 2);
            int rowGap = Math.Max(4, dotSize + 3);
            int totalW = dotSize * 2 + (colGap - dotSize);
            int totalH = dotSize * 3 + (rowGap - dotSize) * 2;
            int startX = (Width - totalW) / 2;
            int startY = (Height - totalH) / 2;
            Color c = _hovered ? _hoverDotColor : _dotColor;
            using (SolidBrush br = new SolidBrush(c))
            {
                for (int r = 0; r < 3; r++)
                {
                    for (int col = 0; col < 2; col++)
                    {
                        e.Graphics.FillEllipse(br, startX + col * colGap, startY + r * rowGap, dotSize, dotSize);
                    }
                }
            }
        }
    }

    internal sealed class PillRestoreSnapshot
    {
        public bool WasVisible;
        public bool Contextless;
        public bool UserMoved;
        public bool Expanded;
        public string TokenId;
        public Point Location;
        public Rectangle AnchorRect;
    }

    /// <summary>
    /// Draggable floating selection toolbar supporting:
    /// - Text mode: Drag Grip | first 4 ordered actions | Expand/Collapse toggle (» / «) when >4 actions
    /// - Contextless / Video mode: Drag Grip | Screenshot (auto-hiding text-dependent buttons)
    /// Supports both dedicated grip dragging and threshold dragging anywhere on the bar without stealing focus.
    /// </summary>
    internal sealed class ActionPillForm : NonActivatingOverlayForm
    {
        public const int MaxCollapsedButtons = 4;

        private readonly DragGripControl _dragGrip;
        private readonly Panel _gripDiv;
        private readonly PillButton _translateBtn;
        private readonly PillButton _summaryBtn;
        private readonly PillButton _optimizePromptBtn;
        private readonly PillButton _speakBtn;
        private readonly PillButton _copyBtn;
        private readonly PillButton _screenshotBtn;
        private readonly Panel _expandDiv;
        private readonly PillButton _expandBtn;
        private readonly PillButton[] _allButtons;
        private readonly Dictionary<string, PillButton> _buttonsById;
        private readonly Panel[] _divs;
        private readonly ToolTip _toolTip;
        private readonly System.Windows.Forms.Timer _copyFeedbackTimer;
        private Font _uiFont;
        private ThemePalette _palette;
        private bool _speaking;
        private bool _copiedFeedback;
        private bool _autoCloseAfterCopyFeedback;
        private int _copyFeedbackSeq;
        private int _copyFeedbackTimerSeq;
        private bool _contextless;
        private bool _expanded;
        private string _tokenId = "";
        private Rectangle _lastAnchor = Rectangle.Empty;
        private int _toolbarScale = 100;
        private int _appliedToolbarScale = -1;
        private int _appliedDpi = -1;
        private bool _appliedContextless = false;
        private bool _appliedExpanded = false;
        private static readonly string[] DefaultButtonOrder = new string[] { "translate", "summary", "optimize_prompt", "speak", "copy", "screenshot" };
        private static readonly HashSet<string> ValidButtonIds = new HashSet<string>(DefaultButtonOrder, StringComparer.Ordinal);
        private bool _fontBold = true;
        private bool _appliedFontBold = false;
        private bool _hasCustomTextColor = false;
        private Color _customTextColor = Color.Empty;
        private string[] _buttonOrder = new string[] { "translate", "summary", "optimize_prompt", "speak", "copy", "screenshot" };
        private string _appliedOrderKey = "";
        private bool _layoutInitialized = false;

        // Non-activating drag state (prevents occlusion without triggering accidental clicks)
        private bool _dragCandidate;
        private bool _dragActive;
        private bool _dragFromDedicatedGrip;
        private bool _suppressNextClick;
        private bool _userMoved;
        private Point _dragStartCursor;
        private Point _dragStartFormLoc;

        public event Action<string> TranslateClicked;
        public event Action<string> SummaryClicked;
        public event Action<string> OptimizePromptClicked;
        public event Action<string> SpeakClicked;
        public event Action StopSpeakClicked;
        public event Action<string> CopyClicked;
        public event Action<string> ScreenshotClicked;
        public event Action CopyAutoClosed;

        public string ActiveTokenId { get { return _tokenId; } }
        public bool HasUserMoved { get { return _userMoved; } }
        public bool IsDragging { get { return _dragActive; } }
        public Color EffectiveTextColor { get { return _hasCustomTextColor ? _customTextColor : _palette.TextPrimary; } }

        public ActionPillForm(string theme)
        {
            _palette = ThemePalette.ForTheme(theme);
            BackColor = _palette.Surface;
            _uiFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold, GraphicsUnit.Point);
            _toolTip = new ToolTip();
            _toolTip.InitialDelay = 450;
            _toolTip.ReshowDelay = 150;
            _toolTip.AutoPopDelay = 4000;
            _toolTip.ShowAlways = true;

            _dragGrip = new DragGripControl();
            _toolTip.SetToolTip(_dragGrip, "按住拖动工具栏，避免遮挡内容");
            _gripDiv = new Panel();

            _translateBtn = CreateActionButton("译 翻译", "翻译选中文本（拖动可移动工具栏）", delegate
            {
                Action<string> hnd = TranslateClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _summaryBtn = CreateActionButton("≡ 总结", "总结选中内容 (Summary)", delegate
            {
                Action<string> hnd = SummaryClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _optimizePromptBtn = CreateActionButton("✦ 优化", "提示词优化 (Prompt Optimization)", delegate
            {
                Action<string> hnd = OptimizePromptClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _speakBtn = CreateActionButton("♪ 朗读", "本地离线朗读选中文本", delegate
            {
                if (_speaking)
                {
                    Action stop = StopSpeakClicked;
                    if (stop != null) stop();
                }
                else
                {
                    Action<string> hnd = SpeakClicked;
                    if (hnd != null) hnd(_tokenId);
                }
            });
            _copyBtn = CreateActionButton("⎘ 复制", "复制选中文本并关闭浮栏", delegate
            {
                Action<string> hnd = CopyClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _screenshotBtn = CreateActionButton("⛶ 截图", "进入区域/全屏截图模式", delegate
            {
                Action<string> hnd = ScreenshotClicked;
                if (hnd != null) hnd(_tokenId);
            });

            _expandDiv = new Panel();
            _expandBtn = CreateActionButton("»", null, delegate { ToggleExpanded(); });

            _allButtons = new PillButton[]
            {
                _translateBtn, _summaryBtn, _optimizePromptBtn, _speakBtn, _copyBtn, _screenshotBtn, _expandBtn
            };
            _buttonsById = new Dictionary<string, PillButton>(StringComparer.Ordinal);
            _buttonsById["translate"] = _translateBtn;
            _buttonsById["summary"] = _summaryBtn;
            _buttonsById["optimize_prompt"] = _optimizePromptBtn;
            _buttonsById["speak"] = _speakBtn;
            _buttonsById["copy"] = _copyBtn;
            _buttonsById["screenshot"] = _screenshotBtn;

            _divs = new Panel[5];
            for (int i = 0; i < _divs.Length; i++)
            {
                _divs[i] = new Panel();
            }

            _copyFeedbackTimer = new System.Windows.Forms.Timer();
            _copyFeedbackTimer.Interval = 1200;
            _copyFeedbackTimer.Tick += delegate
            {
                _copyFeedbackTimer.Stop();
                if (_copyFeedbackTimerSeq != _copyFeedbackSeq)
                {
                    return;
                }
                bool shouldHide = _autoCloseAfterCopyFeedback;
                _copiedFeedback = false;
                _autoCloseAfterCopyFeedback = false;
                UpdateCopyButtonVisual();
                if (shouldHide && Visible)
                {
                    Hide();
                    Action closed = CopyAutoClosed;
                    if (closed != null) closed();
                }
            };

            Controls.Add(_dragGrip);
            Controls.Add(_gripDiv);
            Controls.Add(_expandDiv);
            AttachDragSurface(this, true);
            AttachDragSurface(_dragGrip, true);
            AttachDragSurface(_gripDiv, true);
            AttachDragSurface(_expandDiv, true);
            for (int i = 0; i < _allButtons.Length; i++)
            {
                Controls.Add(_allButtons[i]);
                AttachDragSurface(_allButtons[i], false);
            }
            for (int i = 0; i < _divs.Length; i++)
            {
                Controls.Add(_divs[i]);
                AttachDragSurface(_divs[i], true);
            }

            UpdateExpandButtonVisual();
            ApplyScale(100);
            ApplyTheme(theme);
        }

        private PillButton CreateActionButton(string text, string tooltip, Action onClick)
        {
            PillButton btn = new PillButton();
            btn.Text = text;
            if (!string.IsNullOrEmpty(tooltip))
            {
                _toolTip.SetToolTip(btn, tooltip);
            }
            btn.Click += delegate
            {
                if (ConsumeSuppressedClick()) return;
                if (_copiedFeedback && _autoCloseAfterCopyFeedback) return;
                onClick();
            };
            return btn;
        }

        private void RefreshScale()
        {
            ApplyScale(_toolbarScale, Visible ? (Point?)Location : null);
        }

        public void ToggleExpanded()
        {
            SetExpanded(!_expanded);
        }

        public void SetExpanded(bool expanded)
        {
            bool next = !_contextless && _buttonOrder.Length > MaxCollapsedButtons && expanded;
            if (_expanded == next) return;
            _expanded = next;
            UpdateExpandButtonVisual();
            RefreshScale();
            Invalidate();
        }

        private void UpdateExpandButtonVisual()
        {
            int hiddenCount = Math.Max(0, _buttonOrder.Length - MaxCollapsedButtons);
            if (_expanded)
            {
                _expandBtn.Text = "«";
                _toolTip.SetToolTip(_expandBtn, "收起扩展选项");
                _expandBtn.StyleColors(_palette.HoverBg, _palette.Border, EffectiveTextColor, false);
            }
            else
            {
                _expandBtn.Text = "»";
                _toolTip.SetToolTip(_expandBtn, "展开其余 " + hiddenCount + " 个选项");
                _expandBtn.StyleColors(Color.Transparent, _palette.HoverBg, EffectiveTextColor, false);
            }
        }

        private bool ConsumeSuppressedClick()
        {
            if (_suppressNextClick)
            {
                _suppressNextClick = false;
                return true;
            }
            return false;
        }

        private void ResetDragState()
        {
            _dragCandidate = false;
            _dragActive = false;
            _dragFromDedicatedGrip = false;
        }

        private void AttachDragSurface(Control ctrl, bool isDedicatedGrip)
        {
            ctrl.MouseDown += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                _suppressNextClick = false;
                _dragCandidate = true;
                _dragActive = false;
                _dragFromDedicatedGrip = isDedicatedGrip;
                _dragStartCursor = Cursor.Position;
                _dragStartFormLoc = Location;
            };
            ctrl.MouseMove += delegate(object sender, MouseEventArgs e)
            {
                if (!_dragCandidate || (e.Button & MouseButtons.Left) == 0) return;
                Point cur = Cursor.Position;
                int dx = cur.X - _dragStartCursor.X;
                int dy = cur.Y - _dragStartCursor.Y;
                if (!_dragActive)
                {
                    int threshold = _dragFromDedicatedGrip ? 2 : 6;
                    if (Math.Abs(dx) < threshold && Math.Abs(dy) < threshold) return;
                    _dragActive = true;
                    _suppressNextClick = true;
                    _userMoved = true;
                    PillButton pb = sender as PillButton;
                    if (pb != null) pb.CancelPressedVisual();
                }
                Point proposed = new Point(_dragStartFormLoc.X + dx, _dragStartFormLoc.Y + dy);
                Point clamped = ClampDraggedLocation(proposed, Size, cur);
                MoveTopMostNoActivate(clamped);
            };
            ctrl.MouseUp += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                ResetDragState();
            };
            ctrl.MouseCaptureChanged += delegate
            {
                ResetDragState();
            };
        }

        public void ApplyScale(int toolbarScale)
        {
            ApplyScale(toolbarScale, null);
        }

        public void ApplyScale(int toolbarScale, Point? targetMonitorPt)
        {
            int nextToolbar = ScaleBounds.ClampToolbar(toolbarScale);
            float dpiScale = GetDpiScaleForPoint(targetMonitorPt);
            int curDpi = (int)Math.Round(dpiScale * 96f);
            string curOrderKey = string.Join(",", _buttonOrder);
            if (_layoutInitialized &&
                _appliedToolbarScale == nextToolbar &&
                _appliedDpi == curDpi &&
                _appliedContextless == _contextless &&
                _appliedExpanded == _expanded &&
                _appliedFontBold == _fontBold &&
                string.Equals(_appliedOrderKey, curOrderKey, StringComparison.Ordinal))
            {
                return;
            }

            _toolbarScale = nextToolbar;
            _appliedToolbarScale = nextToolbar;
            _appliedDpi = curDpi;
            _appliedContextless = _contextless;
            _appliedExpanded = _expanded;
            _appliedFontBold = _fontBold;
            _appliedOrderKey = curOrderKey;
            _layoutInitialized = true;

            float uiRatio = _toolbarScale / 100f;
            float s = dpiScale * uiRatio;

            int h = (int)Math.Round(36 * s);
            int pad = Math.Max(3, (int)Math.Round(4 * s));
            int gripW = Math.Max(12, (int)Math.Round(15 * s));
            int btnW = (int)Math.Round((_fontBold ? 68 : 64) * s);
            int expandW = Math.Max(24, (int)Math.Round(28 * s));
            int btnH = h - pad * 2;
            int sepGap = Math.Max(2, (int)Math.Round(2 * s));
            int sepInset = (int)Math.Round(5 * s);
            int sepH = Math.Max(8, btnH - sepInset * 2);

            Font oldFont;
            FontStyle style = _fontBold ? FontStyle.Bold : FontStyle.Regular;
            Font newFont = UpdateFontIfChanged(_uiFont, Math.Max(7.5f, 9.5f * uiRatio), style, out oldFont);
            _uiFont = newFont;

            // Assign the updated font to ALL buttons unconditionally before disposing oldFont,
            // so hidden buttons in collapsed/contextless modes never retain a disposed Font reference.
            for (int i = 0; i < _allButtons.Length; i++)
            {
                _allButtons[i].Font = newFont;
            }

            _dragGrip.Visible = true;
            _dragGrip.Bounds = new Rectangle(pad, pad, gripW, btnH);
            int afterGripX = pad + gripW + sepGap;
            _gripDiv.Visible = true;
            _gripDiv.Bounds = new Rectangle(afterGripX, pad + sepInset, 1, sepH);
            int buttonsStartX = afterGripX + 1 + sepGap;

            if (_contextless)
            {
                int compactBtnW = (int)Math.Round((_fontBold ? 80 : 76) * s);
                int compactW = buttonsStartX + compactBtnW + pad;
                Size = new Size(compactW, h);
                _translateBtn.Visible = false;
                _summaryBtn.Visible = false;
                _optimizePromptBtn.Visible = false;
                _speakBtn.Visible = false;
                _copyBtn.Visible = false;
                _expandDiv.Visible = false;
                _expandBtn.Visible = false;
                for (int i = 0; i < _divs.Length; i++) _divs[i].Visible = false;
                _screenshotBtn.Visible = true;
                _screenshotBtn.Bounds = new Rectangle(buttonsStartX, pad, compactBtnW, btnH);
            }
            else
            {
                bool hasOverflow = _buttonOrder.Length > MaxCollapsedButtons;
                int visibleCount = (!hasOverflow || _expanded) ? _buttonOrder.Length : MaxCollapsedButtons;

                for (int i = 0; i < _divs.Length; i++) _divs[i].Visible = false;

                int x = buttonsStartX;
                for (int i = 0; i < _buttonOrder.Length; i++)
                {
                    PillButton btn = ResolveButtonById(_buttonOrder[i]);
                    if (i < visibleCount)
                    {
                        btn.Visible = true;
                        btn.Bounds = new Rectangle(x, pad, btnW, btnH);
                        x += btnW;
                        if (i < visibleCount - 1 && i < _divs.Length)
                        {
                            x += sepGap;
                            _divs[i].Visible = true;
                            _divs[i].Bounds = new Rectangle(x, pad + sepInset, 1, sepH);
                            x += 1 + sepGap;
                        }
                    }
                    else
                    {
                        btn.Visible = false;
                    }
                }

                if (hasOverflow)
                {
                    x += sepGap;
                    _expandDiv.Visible = true;
                    _expandDiv.Bounds = new Rectangle(x, pad + sepInset, 1, sepH);
                    x += 1 + sepGap;
                    _expandBtn.Visible = true;
                    _expandBtn.Bounds = new Rectangle(x, pad, expandW, btnH);
                    x += expandW;
                }
                else
                {
                    _expandDiv.Visible = false;
                    _expandBtn.Visible = false;
                }

                Size = new Size(x + pad, h);
            }

            SafeDisposeFont(oldFont);
            ResizeNoActivateIfVisible();
        }

        public static string[] NormalizeButtonOrder(IList<string> rawOrder)
        {
            List<string> result = new List<string>(DefaultButtonOrder.Length);
            HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
            if (rawOrder != null)
            {
                for (int i = 0; i < rawOrder.Count; i++)
                {
                    string raw = rawOrder[i];
                    if (string.IsNullOrWhiteSpace(raw)) continue;
                    string clean = raw.Trim().ToLowerInvariant();
                    if (ValidButtonIds.Contains(clean) && seen.Add(clean))
                    {
                        result.Add(clean);
                    }
                }
            }
            for (int i = 0; i < DefaultButtonOrder.Length; i++)
            {
                if (seen.Add(DefaultButtonOrder[i]))
                {
                    result.Add(DefaultButtonOrder[i]);
                }
            }
            return result.ToArray();
        }

        public void ApplyButtonOrder(IList<string> rawOrder)
        {
            _buttonOrder = NormalizeButtonOrder(rawOrder);
            UpdateExpandButtonVisual();
            RefreshScale();
            Invalidate();
        }

        private PillButton ResolveButtonById(string id)
        {
            PillButton btn;
            if (id != null && _buttonsById.TryGetValue(id, out btn)) return btn;
            return _translateBtn;
        }

        public void ApplyTheme(string theme)
        {
            ApplyPalette(ThemePalette.ForTheme(theme));
        }

        public void ApplyTypography(bool fontBold, string customTextColorHex)
        {
            _fontBold = fontBold;
            Color parsed;
            if (!string.IsNullOrWhiteSpace(customTextColorHex) && ThemePalette.TryParseHexColor(customTextColorHex, out parsed))
            {
                _hasCustomTextColor = true;
                _customTextColor = Color.FromArgb(255, parsed.R, parsed.G, parsed.B);
            }
            else
            {
                _hasCustomTextColor = false;
                _customTextColor = Color.Empty;
            }
            RefreshScale();
            ApplyPalette(_palette);
        }

        public void ApplyPalette(ThemePalette palette)
        {
            _palette = palette ?? ThemePalette.ForTheme("dark");
            BackColor = _palette.Surface;
            UpdateElevatedFrameBorder(_palette.Border);
            _gripDiv.BackColor = _palette.Divider;
            _expandDiv.BackColor = _palette.Divider;
            for (int i = 0; i < _divs.Length; i++)
            {
                _divs[i].BackColor = _palette.Divider;
            }
            Color textColor = EffectiveTextColor;
            _dragGrip.StyleColors(_palette.TextMuted, textColor, _palette.HoverBg);
            _translateBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _summaryBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _optimizePromptBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _screenshotBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            Invalidate();
        }

        protected override void OnOverlayDpiChanged()
        {
            ApplyScale(_toolbarScale, Location);
        }

        private void ResetCopyFeedbackState()
        {
            _copyFeedbackSeq++;
            _copiedFeedback = false;
            _autoCloseAfterCopyFeedback = false;
            _copyFeedbackTimer.Stop();
        }

        private void ResetShowState(string tokenId, bool contextless, bool expanded, bool userMoved, Rectangle anchorRect)
        {
            _tokenId = tokenId ?? "";
            _lastAnchor = anchorRect;
            _contextless = contextless;
            _expanded = expanded;
            _userMoved = userMoved;
            _suppressNextClick = false;
            ResetDragState();
            ResetCopyFeedbackState();
        }

        public void ShowForOffer(string tokenId, Rectangle anchorRect)
        {
            _speaking = false;
            ResetShowState(tokenId, false, false, false, anchorRect);
            _translateBtn.Enabled = true;
            _summaryBtn.Enabled = true;
            _optimizePromptBtn.Enabled = true;
            _copyBtn.Enabled = true;
            ApplyScale(_toolbarScale, HelperUtils.RectCenter(anchorRect));
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            Point pos = ClampToMonitor(anchorRect, Size, true);
            ShowTopMostNoActivate(pos);
        }

        public void ShowForContextless(Point cursorPt)
        {
            _speaking = false;
            ResetShowState("contextless", true, false, false, new Rectangle(cursorPt.X, cursorPt.Y, 4, 4));
            ApplyScale(_toolbarScale, cursorPt);
            Point pos = ClampToMonitor(_lastAnchor, Size, true);
            ShowTopMostNoActivate(pos);
        }

        public PillRestoreSnapshot CaptureRestoreSnapshot()
        {
            PillRestoreSnapshot snap = new PillRestoreSnapshot();
            snap.WasVisible = Visible && !_autoCloseAfterCopyFeedback;
            snap.Contextless = _contextless;
            snap.UserMoved = _userMoved;
            snap.Expanded = _expanded;
            snap.TokenId = _tokenId;
            snap.Location = Location;
            snap.AnchorRect = _lastAnchor;
            return snap;
        }

        public void RestoreSnapshot(PillRestoreSnapshot snap)
        {
            if (snap == null || !snap.WasVisible) return;
            bool expanded = !snap.Contextless && _buttonOrder.Length > MaxCollapsedButtons && snap.Expanded;
            ResetShowState(snap.TokenId, snap.Contextless, expanded, snap.UserMoved, snap.AnchorRect);
            ApplyScale(_toolbarScale, snap.Location);
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            ShowTopMostNoActivate(snap.Location);
        }

        public void ShowCopiedFeedbackAndAutoClose(int delayMs)
        {
            _copyFeedbackSeq++;
            _copyFeedbackTimerSeq = _copyFeedbackSeq;
            _copiedFeedback = true;
            _autoCloseAfterCopyFeedback = true;
            UpdateCopyButtonVisual();
            _copyFeedbackTimer.Stop();
            _copyFeedbackTimer.Interval = Math.Max(150, delayMs);
            _copyFeedbackTimer.Start();
        }

        public void SetSpeakingState(bool speaking)
        {
            _speaking = speaking;
            _translateBtn.Enabled = !speaking;
            _summaryBtn.Enabled = !speaking;
            _optimizePromptBtn.Enabled = !speaking;
            if (speaking && Visible && !_contextless && !_speakBtn.Visible)
            {
                SetExpanded(true);
            }
            UpdateSpeakButtonVisual();
        }

        private void UpdateSpeakButtonVisual()
        {
            if (_speaking)
            {
                _speakBtn.Text = "■ 停止";
                _speakBtn.StyleColors(_palette.DangerBg, _palette.DangerBg, _palette.DangerText, true);
            }
            else
            {
                _speakBtn.Text = "♪ 朗读";
                _speakBtn.StyleColors(Color.Transparent, _palette.HoverBg, EffectiveTextColor, false);
            }
        }

        private void UpdateCopyButtonVisual()
        {
            if (_copiedFeedback)
            {
                _copyBtn.Text = "✓ 已复制";
                _copyBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            }
            else
            {
                _copyBtn.Text = "⎘ 复制";
                _copyBtn.StyleColors(Color.Transparent, _palette.HoverBg, EffectiveTextColor, false);
            }
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (!Visible)
            {
                ResetDragState();
                _suppressNextClick = false;
                ResetCopyFeedbackState();
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                HelperUtils.SafeDispose(_copyFeedbackTimer);
                HelperUtils.SafeDispose(_toolTip);
                SafeDisposeFont(_uiFont);
            }
            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            OverlayVisuals.PaintElevatedWindowBackground(e.Graphics, ClientSize, _palette);
        }
    }

    /// <summary>
    /// Non-activating hover pop-up menu anchored to the ResultCard bottom-right TTS button,
    /// exposing mutually exclusive Source and Translation offline playback options.
    /// </summary>
    internal sealed class SpeakMenuForm : NonActivatingOverlayForm
    {
        private readonly PillButton _sourceBtn;
        private readonly PillButton _translationBtn;
        private Font _uiFont;
        private ThemePalette _palette;
        private int _toolbarScale = 100;
        private int _appliedToolbarScale = -1;
        private int _appliedDpi = -1;
        private string _activeTarget = ""; // "" | "source" | "translation"
        private string _resultNoun = "译文";
        private bool _isLoading;

        public event Action PlaySourceClicked;
        public event Action PlayTranslationClicked;

        public SpeakMenuForm(string theme)
        {
            _palette = ThemePalette.ForTheme(theme);
            BackColor = _palette.Surface;
            _uiFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular, GraphicsUnit.Point);

            _sourceBtn = new PillButton();
            _sourceBtn.Text = "🔊 播放原文";
            _sourceBtn.Click += delegate
            {
                Action hnd = PlaySourceClicked;
                if (hnd != null) hnd();
            };

            _translationBtn = new PillButton();
            _translationBtn.Text = "🔊 播放译文";
            _translationBtn.Click += delegate
            {
                Action hnd = PlayTranslationClicked;
                if (hnd != null) hnd();
            };

            Controls.Add(_sourceBtn);
            Controls.Add(_translationBtn);

            ApplyScale(100);
            ApplyTheme(theme);
        }

        public void ApplyScale(int toolbarScale)
        {
            ApplyScale(toolbarScale, null);
        }

        public void ApplyScale(int toolbarScale, Point? targetMonitorPt)
        {
            int nextToolbar = ScaleBounds.ClampToolbar(toolbarScale);
            float dpiScale = GetDpiScaleForPoint(targetMonitorPt);
            int curDpi = (int)Math.Round(dpiScale * 96f);
            if (_appliedToolbarScale == nextToolbar && _appliedDpi == curDpi) return;

            _toolbarScale = nextToolbar;
            _appliedToolbarScale = nextToolbar;
            _appliedDpi = curDpi;

            float uiRatio = _toolbarScale / 100f;
            float s = dpiScale * uiRatio;

            int pad = Math.Max(4, (int)Math.Round(5 * s));
            int gap = Math.Max(2, (int)Math.Round(3 * s));
            int rowW = (int)Math.Round(114 * s);
            int rowH = (int)Math.Round(28 * s);

            Font oldFont;
            Font newFont = UpdateFontIfChanged(_uiFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Regular, out oldFont);
            _uiFont = newFont;

            Size = new Size(rowW + pad * 2, rowH * 2 + pad * 2 + gap);
            _sourceBtn.Font = newFont;
            _sourceBtn.Bounds = new Rectangle(pad, pad, rowW, rowH);
            _translationBtn.Font = newFont;
            _translationBtn.Bounds = new Rectangle(pad, pad + rowH + gap, rowW, rowH);

            SafeDisposeFont(oldFont);
            ResizeNoActivateIfVisible();
        }

        public void ApplyTheme(string theme)
        {
            ApplyPalette(ThemePalette.ForTheme(theme));
        }

        public void ApplyPalette(ThemePalette palette)
        {
            _palette = palette ?? ThemePalette.ForTheme("dark");
            BackColor = _palette.Surface;
            UpdateElevatedFrameBorder(_palette.Border);
            UpdateRowVisuals();
            Invalidate();
        }

        public void SetResultNoun(string noun)
        {
            _resultNoun = string.IsNullOrEmpty(noun) ? "译文" : noun;
            UpdateRowVisuals();
        }

        public void SetPlaybackState(string activeTarget, bool loading, bool hasSource, bool hasTranslation)
        {
            _activeTarget = activeTarget ?? "";
            _isLoading = loading;
            _sourceBtn.Enabled = hasSource;
            _translationBtn.Enabled = hasTranslation;
            UpdateRowVisuals();
        }

        private void UpdateRowVisuals()
        {
            StyleRowButton(_sourceBtn, "原文", string.Equals(_activeTarget, "source", StringComparison.Ordinal));
            StyleRowButton(_translationBtn, _resultNoun, string.Equals(_activeTarget, "translation", StringComparison.Ordinal));
        }

        private void StyleRowButton(PillButton btn, string noun, bool active)
        {
            if (active && _isLoading)
            {
                btn.Text = "⏳ 准备" + noun + "…";
                btn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            }
            else if (active)
            {
                btn.Text = "■ 停止" + noun;
                btn.StyleColors(_palette.DangerBg, _palette.DangerBg, _palette.DangerText, true);
            }
            else
            {
                btn.Text = "🔊 播放" + noun;
                btn.StyleColors(Color.Transparent, _palette.HoverBg, _palette.TextPrimary, false);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                SafeDisposeFont(_uiFont);
            }
            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            OverlayVisuals.PaintElevatedWindowBackground(e.Graphics, ClientSize, _palette);
        }
    }

    /// <summary>
    /// Floating translation result card with streaming text, inline language switcher (no focus steal),
    /// dynamic toolbar UI scaling, independent translation font zoom (A- / 100% / A+),
    /// Replace Input button, Read Aloud translation, and Copy.
    /// </summary>
    internal sealed class ResultCardForm : NonActivatingOverlayForm
    {
        private readonly Label _sourceLabel;
        private readonly PillButton _targetBtn;
        private readonly Label _statusLabel;
        private readonly PillButton _closeBtn;
        private readonly NonActivatingRichTextBox _outputBox;
        private readonly Panel _langPickerPanel;
        private readonly PillButton _replaceBtn;
        private readonly PillButton _zoomOutBtn;
        private readonly PillButton _zoomResetBtn;
        private readonly PillButton _zoomInBtn;
        private readonly PillButton _speakBtn;
        private readonly PillButton _copyBtn;
        private readonly Panel _headerSep;
        private readonly Panel _footerSep;
        private Font _uiFont;
        private Font _boldFont;
        private Font _bodyFont;
        private Font _langBtnFont;

        private ThemePalette _palette;
        private string _tokenId = "";
        private string _mode = "translate"; // "translate" | "summary" | "optimize_prompt"
        private string _appliedMode = "";
        private string _targetCode = "zh-Hans";
        private string _sourceText = "";
        private string _latestTranslation = "";
        private bool _canReplace;
        private bool _isComplete;
        private bool _statusIsError;
        private bool _cardDragging;
        private bool _cardUserMoved;
        private Point _cardDragStartCursor;
        private Point _cardDragStartLoc;
        private int _headerHeightPx = 38;
        private string _ttsActiveTarget = ""; // "" | "source" | "translation"
        private bool _ttsLoading;
        private int _toolbarScale = 100;
        private int _translationFontScale = 100;
        private int _appliedToolbarScale = -1;
        private int _appliedFontScale = -1;
        private int _appliedDpi = -1;
        private List<LanguageOption> _languages = new List<LanguageOption>();
        private readonly System.Windows.Forms.Timer _copyResetTimer;
        private readonly SpeakMenuForm _speakMenu;
        private readonly System.Windows.Forms.Timer _hoverWatchTimer;
        private readonly System.Windows.Forms.Timer _ttsLoadingTimer;
        private uint _outsideHoverSinceTick;

        public event Action<string, string> RetranslateRequested;
        public event Action<string, string> ReplaceRequested;
        public event Action<string> SpeakSourceRequested;
        public event Action<string> SpeakTranslationRequested;
        public event Action StopSpeakRequested;
        public event Action<string> CloseRequested;
        public event Action<int> FontScaleChanged;

        public string ActiveTokenId { get { return _tokenId; } }
        public IntPtr SpeakMenuHandle { get { return _speakMenu.IsDisposed ? IntPtr.Zero : _speakMenu.Handle; } }

        public bool IsPointInSpeakMenu(Point screenPt)
        {
            return _speakMenu != null && !_speakMenu.IsDisposed && _speakMenu.Visible && _speakMenu.Bounds.Contains(screenPt);
        }

        public void CloseSpeakMenu()
        {
            _hoverWatchTimer.Stop();
            _outsideHoverSinceTick = 0;
            if (_speakMenu != null && !_speakMenu.IsDisposed && _speakMenu.Visible)
            {
                _speakMenu.Hide();
            }
        }

        public ResultCardForm(string theme)
        {
            _palette = ThemePalette.ForTheme(theme);
            BackColor = _palette.Surface;

            _uiFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Regular, GraphicsUnit.Point);
            _boldFont = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold, GraphicsUnit.Point);
            _bodyFont = new Font("Microsoft YaHei UI", 10f, FontStyle.Regular, GraphicsUnit.Point);
            _langBtnFont = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Regular, GraphicsUnit.Point);

            _sourceLabel = new Label();
            _sourceLabel.AutoSize = false;
            _sourceLabel.TextAlign = ContentAlignment.MiddleLeft;
            _sourceLabel.Cursor = Cursors.SizeAll;
            _sourceLabel.Text = "自动检测 →";

            _targetBtn = new PillButton();
            _targetBtn.Text = "简体中文 ▾";
            _targetBtn.Click += delegate { ToggleLangPicker(); };

            _statusLabel = new Label();
            _statusLabel.AutoSize = false;
            _statusLabel.TextAlign = ContentAlignment.MiddleRight;
            _statusLabel.Cursor = Cursors.SizeAll;
            _statusLabel.Text = "";

            _closeBtn = new PillButton();
            _closeBtn.Text = "×";
            _closeBtn.Click += delegate
            {
                string tok = _tokenId;
                ClearVolatileSourceAndHide();
                Action<string> hnd = CloseRequested;
                if (hnd != null) hnd(tok);
            };

            _headerSep = new Panel();

            _outputBox = new NonActivatingRichTextBox();
            _outputBox.BorderStyle = BorderStyle.None;
            _outputBox.ReadOnly = true;
            _outputBox.WordWrap = true;
            _outputBox.ScrollBars = RichTextBoxScrollBars.Vertical;
            _outputBox.TabStop = false;

            _langPickerPanel = new Panel();
            _langPickerPanel.Visible = false;

            _footerSep = new Panel();

            _replaceBtn = new PillButton();
            _replaceBtn.Text = "替换原文";
            _replaceBtn.Click += delegate
            {
                if (!_isComplete || !_replaceBtn.Enabled || string.IsNullOrEmpty(_latestTranslation)) return;
                _replaceBtn.Enabled = false;
                Action<string, string> hnd = ReplaceRequested;
                if (hnd != null) hnd(_tokenId, _latestTranslation);
            };

            _zoomOutBtn = new PillButton();
            _zoomOutBtn.Text = "A-";
            _zoomOutBtn.Click += delegate { StepFontScale(-10); };

            _zoomResetBtn = new PillButton();
            _zoomResetBtn.Text = "100%";
            _zoomResetBtn.Click += delegate { SetFontScaleFromCard(100); };

            _zoomInBtn = new PillButton();
            _zoomInBtn.Text = "A+";
            _zoomInBtn.Click += delegate { StepFontScale(10); };

            _copyBtn = new PillButton();
            _copyBtn.Text = "复制";
            _copyBtn.Click += delegate { CopyResult(); };

            _speakBtn = new PillButton();
            _speakBtn.Text = "🔊 朗读 ▴";
            _speakBtn.Visible = false;
            _speakBtn.MouseEnter += delegate { OpenSpeakMenu(); };
            _speakBtn.Click += delegate
            {
                if (!string.IsNullOrEmpty(_ttsActiveTarget))
                {
                    Action stop = StopSpeakRequested;
                    if (stop != null) stop();
                }
                else
                {
                    OpenSpeakMenu();
                }
            };

            _speakMenu = new SpeakMenuForm(theme);
            HelperUtils.ForceHandleCreated(_speakMenu);
            _speakMenu.PlaySourceClicked += delegate { HandleMenuSpeakToggle("source"); };
            _speakMenu.PlayTranslationClicked += delegate { HandleMenuSpeakToggle("translation"); };

            _hoverWatchTimer = new System.Windows.Forms.Timer();
            _hoverWatchTimer.Interval = 40;
            _hoverWatchTimer.Tick += OnSpeakMenuHoverWatchTick;

            _ttsLoadingTimer = new System.Windows.Forms.Timer();
            _ttsLoadingTimer.Interval = 150;
            _ttsLoadingTimer.Tick += delegate
            {
                _ttsLoadingTimer.Stop();
                if (_ttsLoading && !string.IsNullOrEmpty(_ttsActiveTarget))
                {
                    UpdateSpeakButton();
                }
            };

            _copyResetTimer = new System.Windows.Forms.Timer();
            _copyResetTimer.Interval = 1400;
            _copyResetTimer.Tick += delegate
            {
                _copyResetTimer.Stop();
                _copyBtn.Text = "复制";
            };

            Controls.Add(_sourceLabel);
            Controls.Add(_targetBtn);
            Controls.Add(_statusLabel);
            Controls.Add(_closeBtn);
            Controls.Add(_headerSep);
            Controls.Add(_outputBox);
            Controls.Add(_langPickerPanel);
            Controls.Add(_footerSep);
            Controls.Add(_replaceBtn);
            Controls.Add(_zoomOutBtn);
            Controls.Add(_zoomResetBtn);
            Controls.Add(_zoomInBtn);
            Controls.Add(_speakBtn);
            Controls.Add(_copyBtn);
            _langPickerPanel.BringToFront();

            AttachHeaderDrag(_sourceLabel, false);
            AttachHeaderDrag(_statusLabel, false);
            AttachHeaderDrag(this, true);

            ApplyScale(100, 100);
            ApplyTheme(theme);
        }

        private void AttachHeaderDrag(Control ctrl, bool onlyInHeaderArea)
        {
            ctrl.MouseDown += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                if (onlyInHeaderArea && e.Y > _headerHeightPx) return;
                _cardDragging = true;
                _cardDragStartCursor = Cursor.Position;
                _cardDragStartLoc = Location;
                CloseSpeakMenu();
                _langPickerPanel.Visible = false;
            };
            ctrl.MouseMove += delegate(object sender, MouseEventArgs e)
            {
                if (onlyInHeaderArea && !_cardDragging)
                {
                    Cursor = e.Y <= _headerHeightPx ? Cursors.SizeAll : Cursors.Default;
                }
                if (!_cardDragging || (e.Button & MouseButtons.Left) == 0) return;
                Point cur = Cursor.Position;
                int dx = cur.X - _cardDragStartCursor.X;
                int dy = cur.Y - _cardDragStartCursor.Y;
                if (Math.Abs(dx) >= 2 || Math.Abs(dy) >= 2)
                {
                    _cardUserMoved = true;
                }
                Point proposed = new Point(
                    _cardDragStartLoc.X + dx,
                    _cardDragStartLoc.Y + dy);
                MoveTopMostNoActivate(ClampDraggedLocation(proposed, Size, cur));
            };
            ctrl.MouseUp += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Left) return;
                _cardDragging = false;
            };
            ctrl.MouseCaptureChanged += delegate
            {
                _cardDragging = false;
            };
        }

        private void StepFontScale(int delta)
        {
            SetFontScaleFromCard(_translationFontScale + delta);
        }

        private void SetFontScaleFromCard(int nextScale)
        {
            int clamped = ScaleBounds.ClampFont(nextScale);
            if (clamped == _translationFontScale) return;
            ApplyScale(_toolbarScale, clamped);
            Action<int> hnd = FontScaleChanged;
            if (hnd != null) hnd(clamped);
        }

        protected override void OnOverlayDpiChanged()
        {
            ApplyScale(_toolbarScale, _translationFontScale, Location);
        }

        public void ApplyScale(int toolbarScale, int translationFontScale)
        {
            ApplyScale(toolbarScale, translationFontScale, null);
        }

        public void ApplyScale(int toolbarScale, int translationFontScale, Point? targetMonitorPt)
        {
            int nextToolbar = ScaleBounds.ClampToolbar(toolbarScale);
            int nextFont = ScaleBounds.ClampFont(translationFontScale);
            float dpiScale = GetDpiScaleForPoint(targetMonitorPt);
            int curDpi = (int)Math.Round(dpiScale * 96f);
            if (_appliedToolbarScale == nextToolbar &&
                _appliedFontScale == nextFont &&
                _appliedDpi == curDpi &&
                string.Equals(_appliedMode, _mode, StringComparison.Ordinal))
            {
                return;
            }

            _toolbarScale = nextToolbar;
            _translationFontScale = nextFont;
            _appliedToolbarScale = nextToolbar;
            _appliedFontScale = nextFont;
            _appliedDpi = curDpi;
            _appliedMode = _mode;

            float uiRatio = _toolbarScale / 100f;
            float fontRatio = _translationFontScale / 100f;
            float s = dpiScale * uiRatio;

            // Give the output box gentle extra vertical space when translation font is enlarged (>120%).
            float heightBoost = fontRatio > 1.2f ? Math.Min(1.35f, 1f + (fontRatio - 1.2f) * 0.55f) : 1f;
            int w = (int)Math.Round(446 * s);
            int h = (int)Math.Round(250 * s * heightBoost);
            int pad = Math.Max(6, (int)Math.Round(10 * s));
            int headerH = (int)Math.Round(38 * s);
            int footerH = (int)Math.Round(44 * s);
            _headerHeightPx = headerH;

            Font oldUi, oldBold, oldBody, oldLang;
            Font newUi = UpdateFontIfChanged(_uiFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Regular, out oldUi);
            Font newBold = UpdateFontIfChanged(_boldFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Bold, out oldBold);
            Font newBody = UpdateFontIfChanged(_bodyFont, Math.Max(8f, 10f * fontRatio), FontStyle.Regular, out oldBody);
            Font newLang = UpdateFontIfChanged(_langBtnFont, Math.Max(7f, 8.5f * uiRatio), FontStyle.Regular, out oldLang);

            _uiFont = newUi;
            _boldFont = newBold;
            _bodyFont = newBody;
            _langBtnFont = newLang;

            Size = new Size(w, h);

            int srcW = (int)Math.Round(88 * s);
            int tgtW = (int)Math.Round(96 * s);
            int closeW = (int)Math.Round(26 * s);
            int ctrlH = (int)Math.Round(26 * s);
            int hdrY = (headerH - ctrlH) / 2;

            _sourceLabel.Font = newUi;
            int effectiveSrcW = string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal) ? (int)Math.Round(132 * s) : srcW;
            _sourceLabel.Bounds = new Rectangle(pad, hdrY, effectiveSrcW, ctrlH);

            _targetBtn.Font = newBold;
            _targetBtn.Bounds = new Rectangle(pad + srcW + (int)Math.Round(2 * s), hdrY, tgtW, ctrlH);

            int statusX = _targetBtn.Visible
                ? (_targetBtn.Right + (int)Math.Round(6 * s))
                : (_sourceLabel.Right + (int)Math.Round(6 * s));
            int closeX = w - pad - closeW;
            _statusLabel.Font = newUi;
            _statusLabel.Bounds = new Rectangle(statusX, hdrY, Math.Max(30, closeX - statusX - (int)Math.Round(6 * s)), ctrlH);

            _closeBtn.Font = newBold;
            _closeBtn.Bounds = new Rectangle(closeX, hdrY, closeW, ctrlH);

            _headerSep.Bounds = new Rectangle(1, headerH, w - 2, 1);

            _outputBox.Font = newBody;
            _outputBox.Bounds = new Rectangle(
                pad,
                headerH + (int)Math.Round(8 * s),
                w - pad * 2,
                Math.Max(60, h - headerH - footerH - (int)Math.Round(16 * s)));

            _langPickerPanel.Bounds = new Rectangle(pad + (int)Math.Round(64 * s), headerH + 2, (int)Math.Round(250 * s), (int)Math.Round(104 * s));

            _footerSep.Bounds = new Rectangle(1, h - footerH, w - 2, 1);

            int btnH = (int)Math.Round(28 * s);
            int btnY = h - footerH + (footerH - btnH) / 2;
            int gap = Math.Max(3, (int)Math.Round(6 * s));
            int tinyGap = Math.Max(2, (int)Math.Round(2 * s));

            int replaceW = (int)Math.Round(90 * s);
            int copyW = (int)Math.Round(54 * s);
            int speakW = (int)Math.Round(76 * s);
            int zoomBtnW = (int)Math.Round(28 * s);
            int zoomPctW = (int)Math.Round(42 * s);

            _replaceBtn.Font = newBold;
            _replaceBtn.Bounds = new Rectangle(pad, btnY, replaceW, btnH);

            // Bottom-right corner hosts the TTS hover menu button per Phase 2 spec.
            int speakX = w - pad - speakW;
            int copyX = speakX - gap - copyW;
            int zoomInX = copyX - (int)Math.Round(10 * s) - zoomBtnW;
            int zoomResetX = zoomInX - tinyGap - zoomPctW;
            int zoomOutX = zoomResetX - tinyGap - zoomBtnW;

            _speakBtn.Font = newUi;
            _speakBtn.Bounds = new Rectangle(speakX, btnY, speakW, btnH);

            _copyBtn.Font = newUi;
            _copyBtn.Bounds = new Rectangle(copyX, btnY, copyW, btnH);

            _zoomInBtn.Font = newBold;
            _zoomInBtn.Bounds = new Rectangle(zoomInX, btnY, zoomBtnW, btnH);

            _zoomResetBtn.Font = newLang;
            _zoomResetBtn.Bounds = new Rectangle(zoomResetX, btnY, zoomPctW, btnH);
            _zoomResetBtn.Text = _translationFontScale + "%";

            _zoomOutBtn.Font = newBold;
            _zoomOutBtn.Bounds = new Rectangle(zoomOutX, btnY, zoomBtnW, btnH);

            _speakMenu.ApplyScale(_toolbarScale, targetMonitorPt);
            UpdateZoomButtons();
            RebuildLangPicker();

            // Dispose previous GDI fonts only when size/style actually changed and after all controls switched.
            SafeDisposeFont(oldUi);
            SafeDisposeFont(oldBold);
            SafeDisposeFont(oldBody);
            SafeDisposeFont(oldLang);

            if (Visible && string.Equals(_tokenId, "preview", StringComparison.Ordinal))
            {
                _outputBox.Text = BuildPreviewText();
            }

            ResizeNoActivateIfVisible();
        }

        private string BuildPreviewText()
        {
            return "这是翻译结果与皮肤预览（当前字号 " + _translationFontScale + "%，工具栏尺寸 " + _toolbarScale + "%）。\n点击下方 A- / 100% / A+ 或在设置页切换节气 / 节日皮肤可实时生效；点击右上角 × 或按 Esc 关闭预览。";
        }

        private void UpdateZoomButtons()
        {
            _zoomOutBtn.Enabled = _translationFontScale > ScaleBounds.MinFontScale;
            _zoomInBtn.Enabled = _translationFontScale < ScaleBounds.MaxFontScale;
            _zoomResetBtn.Text = _translationFontScale + "%";
        }

        public void SetLanguages(List<LanguageOption> languages)
        {
            _languages = languages != null ? new List<LanguageOption>(languages) : new List<LanguageOption>();
            RebuildLangPicker();
        }

        public void ApplyTheme(string theme)
        {
            ApplyPalette(ThemePalette.ForTheme(theme));
        }

        public void ApplyPalette(ThemePalette palette)
        {
            _palette = palette ?? ThemePalette.ForTheme("dark");
            BackColor = _palette.Surface;
            UpdateElevatedFrameBorder(_palette.Border);
            _sourceLabel.ForeColor = _palette.TextMuted;
            _sourceLabel.BackColor = Color.Transparent;
            _statusLabel.ForeColor = _statusIsError ? _palette.DangerBg : _palette.TextMuted;
            _statusLabel.BackColor = Color.Transparent;
            _targetBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            _closeBtn.StyleColors(Color.Transparent, _palette.HoverBg, _palette.TextMuted, false);
            _headerSep.BackColor = _palette.Divider;
            _footerSep.BackColor = _palette.Divider;
            Color prevOutputFore = _outputBox.ForeColor;
            _outputBox.BackColor = _palette.Surface;
            _outputBox.ForeColor = _palette.TextPrimary;
            if (_outputBox.TextLength > 0 && prevOutputFore.ToArgb() != _palette.TextPrimary.ToArgb())
            {
                NativeMethods.POINT scrollPos = new NativeMethods.POINT();
                bool hasHandle = _outputBox.IsHandleCreated;
                if (hasHandle) NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_GETSCROLLPOS, IntPtr.Zero, ref scrollPos);
                int prevStart = _outputBox.SelectionStart;
                int prevLen = _outputBox.SelectionLength;
                _outputBox.SelectAll();
                _outputBox.SelectionColor = _palette.TextPrimary;
                _outputBox.Select(prevStart, prevLen);
                if (hasHandle) NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_SETSCROLLPOS, IntPtr.Zero, ref scrollPos);
            }
            _langPickerPanel.BackColor = _palette.SurfaceAlt;
            _replaceBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            _zoomOutBtn.StyleColors(_palette.SurfaceAlt, _palette.HoverBg, _palette.TextPrimary, false);
            _zoomResetBtn.StyleColors(Color.Transparent, _palette.HoverBg, _palette.TextMuted, false);
            _zoomInBtn.StyleColors(_palette.SurfaceAlt, _palette.HoverBg, _palette.TextPrimary, false);
            _copyBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            _speakMenu.ApplyPalette(_palette);
            UpdateSpeakButton();
            RebuildLangPicker();
            Invalidate();
        }

        private string RunningStatusText()
        {
            if (string.Equals(_mode, "summary", StringComparison.Ordinal)) return "总结中…";
            if (string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal)) return "优化中…";
            return "翻译中…";
        }

        private string TruncatedStatusText()
        {
            if (string.Equals(_mode, "summary", StringComparison.Ordinal)) return "摘要被截断";
            if (string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal)) return "结果被截断";
            return "译文被截断";
        }

        public void BeginTranslation(string tokenId, Rectangle anchorRect, string sourceLabel, string targetCode, string targetLabel, bool canReplace, string sourceText = "", string mode = "translate")
        {
            CloseSpeakMenu();
            _cardDragging = false;
            string nextToken = tokenId ?? "";
            bool keepDraggedPos = Visible &&
                                  _cardUserMoved &&
                                  !string.IsNullOrEmpty(nextToken) &&
                                  string.Equals(_tokenId, nextToken, StringComparison.Ordinal);
            if (!keepDraggedPos)
            {
                _cardUserMoved = false;
            }
            _tokenId = nextToken;
            _mode = string.IsNullOrEmpty(mode) ? "translate" : mode;
            _targetCode = targetCode ?? "zh-Hans";
            _sourceText = sourceText ?? "";
            _latestTranslation = "";
            _canReplace = canReplace;
            _isComplete = false;
            _ttsActiveTarget = "";
            _ttsLoading = false;
            _ttsLoadingTimer.Stop();
            _langPickerPanel.Visible = false;

            bool isPromptOpt = string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal);
            bool isSummary = string.Equals(_mode, "summary", StringComparison.Ordinal);
            _targetBtn.Visible = !isPromptOpt;
            _targetBtn.Enabled = !isPromptOpt;
            if (isPromptOpt)
            {
                _sourceLabel.Text = "✦ 提示词优化";
                _replaceBtn.Text = "替换提示词";
                _speakMenu.SetResultNoun("结果");
            }
            else
            {
                _sourceLabel.Text = isSummary
                    ? "≡ 总结 →"
                    : ((string.IsNullOrEmpty(sourceLabel) ? "自动检测" : sourceLabel) + " →");
                _targetBtn.Text = (string.IsNullOrEmpty(targetLabel) ? _targetCode : targetLabel) + " ▾";
                _replaceBtn.Text = "替换原文";
                _speakMenu.SetResultNoun(isSummary ? "总结" : "译文");
            }

            _statusIsError = false;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.Text = RunningStatusText();
            _outputBox.Text = "";

            _replaceBtn.Visible = _canReplace;
            _replaceBtn.Enabled = false;
            _copyBtn.Enabled = false;
            _speakBtn.Visible = false;
            _speakBtn.Enabled = false;

            Point anchorCenter = keepDraggedPos
                ? HelperUtils.RectCenter(Bounds)
                : HelperUtils.RectCenter(anchorRect);
            ApplyScale(_toolbarScale, _translationFontScale, anchorCenter);
            Point pos = keepDraggedPos
                ? ClampDraggedLocation(Location, Size, anchorCenter)
                : ClampToMonitor(anchorRect, Size, false);
            ShowTopMostNoActivate(pos);
        }

        public void ShowPreview(Rectangle anchorRect)
        {
            BeginTranslation("preview", anchorRect, "预览", "zh-Hans", "简体中文", true, "Sample source text for voice preview.", "translate");
            _targetBtn.Enabled = false;
            CompleteTranslation("preview", BuildPreviewText(), false);
            _replaceBtn.Enabled = false;
        }

        public void AppendDelta(string tokenId, string delta)
        {
            if (!string.Equals(tokenId, _tokenId, StringComparison.Ordinal)) return;
            if (string.IsNullOrEmpty(delta)) return;
            _latestTranslation += delta;
            _outputBox.Text = _latestTranslation;
            _outputBox.SelectionStart = _outputBox.TextLength;
            _outputBox.ScrollToCaret();
            _statusLabel.Text = RunningStatusText();
        }

        public void SetStatus(string tokenId, string status)
        {
            if (!string.Equals(tokenId, _tokenId, StringComparison.Ordinal)) return;
            _statusIsError = false;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.Text = status ?? "";
        }

        public void CompleteTranslation(string tokenId, string fullText, bool truncated)
        {
            if (!string.Equals(tokenId, _tokenId, StringComparison.Ordinal)) return;
            _latestTranslation = fullText ?? _latestTranslation;
            _isComplete = true;
            _outputBox.Text = _latestTranslation;
            _statusIsError = truncated;
            _statusLabel.ForeColor = truncated ? _palette.DangerBg : _palette.TextMuted;
            _statusLabel.Text = truncated ? TruncatedStatusText() : "完成";
            _replaceBtn.Visible = _canReplace;
            _replaceBtn.Enabled = _canReplace && !truncated && !string.IsNullOrWhiteSpace(_latestTranslation);
            bool hasResult = !string.IsNullOrWhiteSpace(_latestTranslation);
            _copyBtn.Enabled = hasResult;
            _speakBtn.Visible = hasResult;
            _speakBtn.Enabled = hasResult;
            UpdateSpeakButton();
        }

        public void ShowError(string tokenId, string error, bool disableTargetPicker = false)
        {
            if (!string.IsNullOrEmpty(tokenId) && !string.Equals(tokenId, _tokenId, StringComparison.Ordinal)) return;
            CloseSpeakMenu();
            _isComplete = false;
            _langPickerPanel.Visible = false;
            if (disableTargetPicker) _targetBtn.Enabled = false;
            _statusIsError = true;
            _statusLabel.ForeColor = _palette.DangerBg;
            _statusLabel.Text = "失败";
            _outputBox.Text = error ?? "翻译失败";
            _replaceBtn.Enabled = false;
            _copyBtn.Enabled = false;
            _speakBtn.Visible = false;
            _speakBtn.Enabled = false;
        }

        public void ShowReplaceError(string reason)
        {
            _statusIsError = true;
            _statusLabel.ForeColor = _palette.DangerBg;
            _statusLabel.Text = "替换失败: " + (reason ?? "窗口焦点已变化");
            _replaceBtn.Enabled = _canReplace && _isComplete && !string.IsNullOrWhiteSpace(_latestTranslation);
        }

        public void ClearVolatileSourceAndHide()
        {
            CloseSpeakMenu();
            _cardDragging = false;
            _cardUserMoved = false;
            _sourceText = "";
            _latestTranslation = "";
            _ttsActiveTarget = "";
            _ttsLoading = false;
            _ttsLoadingTimer.Stop();
            if (Visible) Hide();
        }

        public void SetTtsState(string state, string target, string errorMessage)
        {
            bool isCardTarget = string.Equals(target, "source", StringComparison.Ordinal) ||
                                string.Equals(target, "translation", StringComparison.Ordinal);

            if (string.Equals(state, "speaking", StringComparison.OrdinalIgnoreCase) && isCardTarget)
            {
                _ttsLoading = false;
                _ttsLoadingTimer.Stop();
                _ttsActiveTarget = target;
                UpdateSpeakButton();
                return;
            }

            if (string.Equals(state, "error", StringComparison.OrdinalIgnoreCase))
            {
                _ttsLoading = false;
                _ttsLoadingTimer.Stop();
                _ttsActiveTarget = "";
                if (Visible && isCardTarget)
                {
                    _statusIsError = true;
                    _statusLabel.ForeColor = _palette.DangerBg;
                    _statusLabel.Text = "朗读失败: " + (string.IsNullOrEmpty(errorMessage) ? "设备不可用" : errorMessage);
                }
                UpdateSpeakButton();
                return;
            }

            // idle
            if (!isCardTarget || string.Equals(_ttsActiveTarget, target, StringComparison.Ordinal) || string.IsNullOrEmpty(target))
            {
                _ttsLoading = false;
                _ttsLoadingTimer.Stop();
                _ttsActiveTarget = "";
                UpdateSpeakButton();
            }
        }

        private void HandleMenuSpeakToggle(string target)
        {
            if (string.Equals(_ttsActiveTarget, target, StringComparison.Ordinal))
            {
                Action stop = StopSpeakRequested;
                if (stop != null) stop();
                return;
            }

            bool isSource = string.Equals(target, "source", StringComparison.Ordinal);
            string text = isSource ? _sourceText : _latestTranslation;
            if (string.IsNullOrWhiteSpace(text)) return;

            _ttsActiveTarget = isSource ? "source" : "translation";
            _ttsLoading = true;
            _ttsLoadingTimer.Stop();
            _ttsLoadingTimer.Start();
            UpdateSpeakButton();

            Action<string> hnd = isSource ? SpeakSourceRequested : SpeakTranslationRequested;
            if (hnd != null) hnd(text);
        }

        private void OpenSpeakMenu()
        {
            if (!_isComplete || !_speakBtn.Visible || !Visible) return;
            _outsideHoverSinceTick = 0;
            _speakMenu.SetPlaybackState(
                _ttsActiveTarget,
                _ttsLoading,
                !string.IsNullOrWhiteSpace(_sourceText),
                !string.IsNullOrWhiteSpace(_latestTranslation));

            Rectangle btnScreen = _speakBtn.RectangleToScreen(_speakBtn.ClientRectangle);
            Point btnOrigin = new Point(btnScreen.Left, btnScreen.Top);
            _speakMenu.ApplyScale(_toolbarScale, btnOrigin);
            Rectangle wa = Screen.FromPoint(btnOrigin).WorkingArea;
            int gap = 4;
            int menuX = btnScreen.Right - _speakMenu.Width;
            if (menuX < wa.Left + 6) menuX = wa.Left + 6;
            if (menuX + _speakMenu.Width > wa.Right - 6) menuX = wa.Right - _speakMenu.Width - 6;

            int menuYAbove = btnScreen.Top - _speakMenu.Height - gap;
            int menuYBelow = btnScreen.Bottom + gap;
            int menuY = menuYAbove >= wa.Top + 6 ? menuYAbove : menuYBelow;
            if (menuY + _speakMenu.Height > wa.Bottom - 6) menuY = wa.Bottom - _speakMenu.Height - 6;

            _speakMenu.ShowTopMostNoActivate(new Point(menuX, menuY));
            _hoverWatchTimer.Start();
        }

        private void OnSpeakMenuHoverWatchTick(object sender, EventArgs e)
        {
            if (!Visible || !_speakBtn.Visible || !_speakMenu.Visible)
            {
                CloseSpeakMenu();
                return;
            }

            Point cursor = Cursor.Position;
            Rectangle rBtn = _speakBtn.RectangleToScreen(_speakBtn.ClientRectangle);
            Rectangle rMenu = _speakMenu.Bounds;
            Rectangle rBtnPad = Rectangle.Inflate(rBtn, 2, 2);
            Rectangle rMenuPad = Rectangle.Inflate(rMenu, 2, 2);

            // Unified bridge corridor connecting button and pop-up menu across the small vertical gap.
            int bridgeLeft = Math.Min(rBtnPad.Left, rMenuPad.Left);
            int bridgeRight = Math.Max(rBtnPad.Right, rMenuPad.Right);
            int bridgeTop = Math.Min(rBtnPad.Bottom, rMenuPad.Bottom);
            int bridgeBottom = Math.Max(rBtnPad.Top, rMenuPad.Top);
            Rectangle rBridge = Rectangle.FromLTRB(bridgeLeft, bridgeTop, bridgeRight, bridgeBottom);

            bool insideUnion = rBtnPad.Contains(cursor) || rMenuPad.Contains(cursor) || rBridge.Contains(cursor);
            if (insideUnion)
            {
                _outsideHoverSinceTick = 0;
                return;
            }

            uint now = unchecked((uint)Environment.TickCount);
            if (_outsideHoverSinceTick == 0)
            {
                _outsideHoverSinceTick = now == 0 ? 1u : now;
                return;
            }
            if (unchecked(now - _outsideHoverSinceTick) >= 120u)
            {
                CloseSpeakMenu();
            }
        }

        private void UpdateSpeakButton()
        {
            if (!string.IsNullOrEmpty(_ttsActiveTarget))
            {
                if (_ttsLoading)
                {
                    _speakBtn.Text = "⏳ 准备中";
                    _speakBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
                }
                else
                {
                    _speakBtn.Text = "■ 停止";
                    _speakBtn.StyleColors(_palette.DangerBg, _palette.DangerBg, _palette.DangerText, true);
                }
            }
            else
            {
                _speakBtn.Text = "🔊 朗读 ▴";
                _speakBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            }
            _speakMenu.SetPlaybackState(
                _ttsActiveTarget,
                _ttsLoading,
                !string.IsNullOrWhiteSpace(_sourceText),
                !string.IsNullOrWhiteSpace(_latestTranslation));
        }

        private void CopyResult()
        {
            if (string.IsNullOrWhiteSpace(_latestTranslation)) return;
            if (ClipboardGuard.SetUnicodeText(_latestTranslation, false))
            {
                _copyBtn.Text = "已复制 ✓";
                _copyResetTimer.Stop();
                _copyResetTimer.Start();
            }
        }

        private void ToggleLangPicker()
        {
            if (!_targetBtn.Enabled) return;
            _langPickerPanel.Visible = !_langPickerPanel.Visible;
            if (_langPickerPanel.Visible) _langPickerPanel.BringToFront();
        }

        private void RebuildLangPicker()
        {
            // Explicitly dispose child controls before clearing so Win32 HWNDs never leak.
            while (_langPickerPanel.Controls.Count > 0)
            {
                Control old = _langPickerPanel.Controls[0];
                _langPickerPanel.Controls.RemoveAt(0);
                HelperUtils.SafeDispose(old);
            }
            float s = GetDpiScale() * (_toolbarScale / 100f);
            int cols = 2;
            int pad = Math.Max(4, (int)Math.Round(6 * s));
            int itemW = Math.Max(40, (_langPickerPanel.Width - pad * (cols + 1)) / cols);
            int itemH = (int)Math.Round(24 * s);

            int count = _languages.Count;
            int rows = Math.Max(1, (count + cols - 1) / cols);
            _langPickerPanel.Height = pad + rows * (itemH + pad);

            for (int i = 0; i < count; i++)
            {
                LanguageOption opt = _languages[i];
                int r = i / cols;
                int c = i % cols;
                PillButton btn = new PillButton();
                btn.Font = _langBtnFont;
                btn.Text = opt.Label;
                btn.Bounds = new Rectangle(pad + c * (itemW + pad), pad + r * (itemH + pad), itemW, itemH);
                bool active = string.Equals(opt.Code, _targetCode, StringComparison.OrdinalIgnoreCase);
                if (active)
                {
                    btn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
                }
                else
                {
                    btn.StyleColors(_palette.Surface, _palette.HoverBg, _palette.TextPrimary, false);
                }
                string chosenCode = opt.Code;
                string chosenLabel = opt.Label;
                btn.Click += delegate
                {
                    _langPickerPanel.Visible = false;
                    _targetCode = chosenCode;
                    _targetBtn.Text = chosenLabel + " ▾";
                    RebuildLangPicker();
                    Action<string, string> hnd = RetranslateRequested;
                    if (hnd != null) hnd(_tokenId, chosenCode);
                };
                _langPickerPanel.Controls.Add(btn);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                HelperUtils.SafeDispose(_copyResetTimer);
                HelperUtils.SafeDispose(_hoverWatchTimer);
                HelperUtils.SafeDispose(_ttsLoadingTimer);
                HelperUtils.SafeDispose(_speakMenu);
                SafeDisposeFont(_uiFont);
                SafeDisposeFont(_boldFont);
                SafeDisposeFont(_bodyFont);
                SafeDisposeFont(_langBtnFont);
            }
            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            OverlayVisuals.PaintElevatedWindowBackground(e.Graphics, ClientSize, _palette);
        }
    }
}

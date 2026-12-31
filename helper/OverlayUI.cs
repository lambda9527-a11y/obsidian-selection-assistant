using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Text;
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
        private bool _hasHoverIndicator;
        private Color _hoverIndicatorColor = Color.Empty;
        private Color _normalBg;
        private Color _hoverBg;
        private Color _normalFg;

        public bool HasHoverSubAction { get { return _hasHoverIndicator; } }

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

        public void SetHasHoverIndicator(bool hasIndicator, Color indicatorColor)
        {
            if (_hasHoverIndicator == hasIndicator && _hoverIndicatorColor.ToArgb() == indicatorColor.ToArgb()) return;
            _hasHoverIndicator = hasIndicator;
            _hoverIndicatorColor = indicatorColor;
            Invalidate();
        }

        public void ResetHoverVisual()
        {
            if (_hovered || _pressed)
            {
                _hovered = false;
                _pressed = false;
                Invalidate();
            }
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

            if (_hasHoverIndicator && Enabled && Width >= 18 && Height >= 16)
            {
                Color baseInd = _isPrimary ? _normalFg : (_hoverIndicatorColor.IsEmpty ? _normalFg : _hoverIndicatorColor);
                int alpha = _hovered ? 225 : 140;
                Color indColor = Color.FromArgb(alpha, baseInd.R, baseInd.G, baseInd.B);
                float dot = Math.Max(3f, Math.Min(4f, Height * 0.13f));
                float dx = (Width - dot) / 2f;
                float dy = Math.Max(1.5f, Height * 0.06f);
                using (SolidBrush indBrush = new SolidBrush(indColor))
                {
                    e.Graphics.FillEllipse(indBrush, dx, dy, dot, dot);
                }
            }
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

    internal enum PillDisplayMode
    {
        Standard = 0,
        Contextless = 1,
        SelectAllCompact = 2
    }

    internal sealed class PillRestoreSnapshot
    {
        public bool WasVisible;
        public PillDisplayMode DisplayMode;
        public bool UserMoved;
        public bool Expanded;
        public string TokenId;
        public Point Location;
        public Rectangle AnchorRect;
    }

    /// <summary>
    /// Non-activating single-action hover sub-popup anchored above (or below) a primary toolbar button at 90% size.
    /// </summary>
    internal sealed class HoverSubActionForm : NonActivatingOverlayForm
    {
        public const int OpenDelayMs = 120;
        public const int WatchIntervalMs = 40;
        public const int CloseDelayMs = 120;

        public Point GetPopupLocation(Rectangle host, Rectangle toolbar, int gap)
        {
            Screen screen = Screen.FromPoint(HelperUtils.RectCenter(host));
            Rectangle wa = screen != null ? screen.WorkingArea : Screen.PrimaryScreen.WorkingArea;
            int x = HelperUtils.Clamp(host.Left + (host.Width - Width) / 2, wa.Left + 6, wa.Right - Width - 6);
            int above = Math.Min(host.Top, toolbar.Top) - Height - gap;
            int below = Math.Max(host.Bottom, toolbar.Bottom) + gap;
            int y = HelperUtils.Clamp(above >= wa.Top + 6 ? above : below, wa.Top + 6, wa.Bottom - Height - 6);
            return new Point(x, y);
        }

        public static bool ContainsPointer(Rectangle host, Rectangle popup, Point cursor)
        {
            Rectangle a = Rectangle.Inflate(host, 2, 2);
            Rectangle b = Rectangle.Inflate(popup, 2, 2);
            Rectangle bridge = Rectangle.FromLTRB(
                Math.Min(a.Left, b.Left), Math.Min(a.Bottom, b.Bottom),
                Math.Max(a.Right, b.Right), Math.Max(a.Top, b.Top));
            return a.Contains(cursor) || b.Contains(cursor) || bridge.Contains(cursor);
        }

        private readonly PillButton _actionBtn;
        private Font _uiFont;
        private ThemePalette _palette;
        private Color _effectiveTextColor;
        private string _actionId = "";
        private string _normalLabel = "";
        private bool _speaking;
        private bool _copiedFeedback;
        private int _appliedBtnW = -1;
        private int _appliedBtnH = -1;
        private int _appliedPad = -1;
        private float _appliedFontPt = -1f;
        private bool _appliedFontBold = true;

        public event Action<string> ActionClicked;

        public string ActionId { get { return _actionId; } }

        public HoverSubActionForm(string theme)
        {
            _palette = ThemePalette.ForTheme(theme);
            _effectiveTextColor = _palette.TextPrimary;
            BackColor = _palette.SurfaceAlt;
            _uiFont = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold, GraphicsUnit.Point);

            _actionBtn = new PillButton();
            _actionBtn.Font = _uiFont;
            _actionBtn.Click += delegate
            {
                if (string.IsNullOrEmpty(_actionId)) return;
                Action<string> hnd = ActionClicked;
                if (hnd != null) hnd(_actionId);
            };
            Controls.Add(_actionBtn);

            ApplyMetrics(68, 28, 4, 9.5f, true);
            ApplyPalette(_palette, _effectiveTextColor);
        }

        public void ApplyMetrics(int primaryBtnW, int primaryBtnH, int primaryPad, float primaryFontPt, bool fontBold)
        {
            int hoverBtnW = Math.Max(44, (int)Math.Round(primaryBtnW * 0.90f));
            int hoverBtnH = Math.Max(20, (int)Math.Round(primaryBtnH * 0.90f));
            int hoverPad = Math.Max(2, (int)Math.Round(primaryPad * 0.90f));
            float hoverFontPt = (float)Math.Round(Math.Max(7.0f, primaryFontPt * 0.90f), 1);

            if (_appliedBtnW == hoverBtnW &&
                _appliedBtnH == hoverBtnH &&
                _appliedPad == hoverPad &&
                Math.Abs(_appliedFontPt - hoverFontPt) < 0.05f &&
                _appliedFontBold == fontBold)
            {
                return;
            }

            _appliedBtnW = hoverBtnW;
            _appliedBtnH = hoverBtnH;
            _appliedPad = hoverPad;
            _appliedFontPt = hoverFontPt;
            _appliedFontBold = fontBold;

            Font oldFont;
            FontStyle style = fontBold ? FontStyle.Bold : FontStyle.Regular;
            Font newFont = UpdateFontIfChanged(_uiFont, hoverFontPt, style, out oldFont);
            _uiFont = newFont;
            _actionBtn.Font = newFont;

            Size = new Size(hoverBtnW + hoverPad * 2, hoverBtnH + hoverPad * 2);
            _actionBtn.Bounds = new Rectangle(hoverPad, hoverPad, hoverBtnW, hoverBtnH);

            SafeDisposeFont(oldFont);
            ResizeNoActivateIfVisible();
        }

        public void ApplyPalette(ThemePalette palette, Color effectiveTextColor)
        {
            _palette = palette ?? ThemePalette.ForTheme("dark");
            _effectiveTextColor = effectiveTextColor.IsEmpty ? _palette.TextPrimary : effectiveTextColor;
            BackColor = _palette.SurfaceAlt;
            UpdateElevatedFrameBorder(_palette.Divider);
            UpdateButtonVisual();
            Invalidate();
        }

        public void ConfigureAction(string actionId, string normalLabel, bool enabled, bool speaking, bool copiedFeedback)
        {
            _actionId = actionId ?? "";
            _normalLabel = normalLabel ?? "";
            _actionBtn.Enabled = enabled;
            _speaking = speaking;
            _copiedFeedback = copiedFeedback;
            UpdateButtonVisual();
        }

        public void UpdateVisualState(bool enabled, bool speaking, bool copiedFeedback)
        {
            _actionBtn.Enabled = enabled;
            _speaking = speaking;
            _copiedFeedback = copiedFeedback;
            UpdateButtonVisual();
        }

        private void UpdateButtonVisual()
        {
            if (string.Equals(_actionId, "speak", StringComparison.Ordinal) && _speaking)
            {
                _actionBtn.Text = "■ 停止";
                _actionBtn.StyleColors(_palette.DangerBg, _palette.DangerBg, _palette.DangerText, true);
            }
            else if (string.Equals(_actionId, "copy", StringComparison.Ordinal) && _copiedFeedback)
            {
                _actionBtn.Text = "✓ 已复制";
                _actionBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
            }
            else
            {
                _actionBtn.Text = _normalLabel;
                _actionBtn.StyleColors(Color.Transparent, _palette.HoverBg, _effectiveTextColor, false);
            }
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (!Visible)
            {
                _actionBtn.ResetHoverVisual();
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
            if (ClientSize.Width <= 2 || ClientSize.Height <= 2 || _palette == null) return;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Rectangle full = new Rectangle(0, 0, ClientSize.Width, ClientSize.Height);
            using (LinearGradientBrush grad = new LinearGradientBrush(full, _palette.Surface, _palette.SurfaceAlt, LinearGradientMode.Vertical))
            {
                e.Graphics.FillRectangle(grad, full);
            }
            using (Pen borderPen = new Pen(_palette.Divider, 1f))
            {
                e.Graphics.DrawRectangle(borderPen, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
            }
        }
    }

    /// <summary>
    /// Draggable floating selection toolbar supporting:
    /// - Text mode: Drag Grip | first 4 ordered actions (with optional 90% hover sub-actions) | Expand/Collapse toggle (» / «) when >4 actions
    /// - Contextless / Video mode: Drag Grip | Screenshot (with optional hover sub-action / expand toggle to Screenshot Translate)
    /// Supports both dedicated grip dragging and threshold dragging anywhere on the bar without stealing focus.
    /// </summary>
    internal sealed class ActionPillForm : NonActivatingOverlayForm
    {
        public const int MaxCollapsedButtons = 4;

        private readonly DragGripControl _dragGrip;
        private readonly Panel _gripDiv;
        private readonly PillButton _translateBtn;
        private readonly PillButton _copyBtn;
        private readonly PillButton _screenshotBtn;
        private readonly PillButton _explainBtn;
        private readonly PillButton _speakBtn;
        private readonly PillButton _summaryBtn;
        private readonly PillButton _optimizePromptBtn;
        private readonly PillButton _screenshotTranslateBtn;
        private readonly Panel _expandDiv;
        private readonly PillButton _expandBtn;
        private readonly PillButton[] _allButtons;
        private readonly Dictionary<string, PillButton> _buttonsById;
        private readonly Dictionary<string, string> _buttonDefaultTooltips;
        private readonly Panel[] _divs;
        private readonly ToolTip _toolTip;
        private readonly System.Windows.Forms.Timer _copyFeedbackTimer;
        private readonly HoverSubActionForm _hoverPopup;
        private readonly System.Windows.Forms.Timer _hoverOpenTimer;
        private readonly System.Windows.Forms.Timer _hoverWatchTimer;
        private Font _uiFont;
        private ThemePalette _palette;
        private bool _speaking;
        private bool _copiedFeedback;
        private bool _autoCloseAfterCopyFeedback;
        private int _copyFeedbackSeq;
        private int _copyFeedbackTimerSeq;
        private PillDisplayMode _displayMode = PillDisplayMode.Standard;
        private bool _expanded;
        private string _tokenId = "";
        private Rectangle _lastAnchor = Rectangle.Empty;
        private int _toolbarScale = 100;
        private int _appliedToolbarScale = -1;
        private int _appliedDpi = -1;
        private PillDisplayMode _appliedDisplayMode = PillDisplayMode.Standard;
        private bool _appliedExpanded = false;
        private static readonly string[] DefaultButtonOrder = new string[] { "translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt", "screenshot_translate" };
        private static readonly HashSet<string> ValidButtonIds = new HashSet<string>(DefaultButtonOrder, StringComparer.Ordinal);
        private bool _fontBold = true;
        private bool _appliedFontBold = false;
        private bool _hasCustomTextColor = false;
        private Color _customTextColor = Color.Empty;
        private string[] _buttonOrder = new string[] { "translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt", "screenshot_translate" };
        private string _appliedOrderKey = "";
        private bool _layoutInitialized = false;

        // Hover sub-action state machine
        private bool _hoverEnabled = true;
        private Dictionary<string, string> _hoverMap;
        private string _pendingHoverHostId = "";
        private string _activeHoverHostId = "";
        private uint _outsideHoverSinceTick;
        private bool _hoverPinnedForSpeaking;
        private bool _hoverPinnedForCopyToast;
        private bool _copyTriggeredFromHover;
        private string _copyHoverHostId = "";

        // Non-activating drag state (prevents occlusion without triggering accidental clicks)
        private bool _dragCandidate;
        private bool _dragActive;
        private bool _dragFromDedicatedGrip;
        private bool _suppressNextClick;
        private bool _userMoved;
        private Point _dragStartCursor;
        private Point _dragStartFormLoc;

        public event Action<string> TranslateClicked;
        public event Action<string> ExplainClicked;
        public event Action<string> SummaryClicked;
        public event Action<string> OptimizePromptClicked;
        public event Action<string> SpeakClicked;
        public event Action StopSpeakClicked;
        public event Action<string> CopyClicked;
        public event Action<string> ScreenshotClicked;
        public event Action<string> ScreenshotTranslateClicked;
        public event Action CopyAutoClosed;

        public string ActiveTokenId { get { return _tokenId; } }
        public PillDisplayMode DisplayMode { get { return _displayMode; } }
        public bool HasUserMoved { get { return _userMoved; } }
        public bool IsDragging { get { return _dragActive; } }
        public Color EffectiveTextColor { get { return _hasCustomTextColor ? _customTextColor : _palette.TextPrimary; } }
        public IntPtr HoverPopupHandle { get { return (_hoverPopup == null || _hoverPopup.IsDisposed) ? IntPtr.Zero : _hoverPopup.Handle; } }

        public bool IsPointInHoverPopup(Point screenPt)
        {
            return _hoverPopup != null && !_hoverPopup.IsDisposed && _hoverPopup.Visible && _hoverPopup.Bounds.Contains(screenPt);
        }

        public void CloseHoverPopup()
        {
            CloseHoverPopup(true);
        }

        public ActionPillForm(string theme)
        {
            _palette = ThemePalette.ForTheme(theme);
            BackColor = _palette.Surface;
            _uiFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold, GraphicsUnit.Point);
            _hoverMap = CreateDefaultHoverMap();
            _toolTip = new ToolTip();
            _toolTip.InitialDelay = 450;
            _toolTip.ReshowDelay = 150;
            _toolTip.AutoPopDelay = 4000;
            _toolTip.ShowAlways = true;

            _dragGrip = new DragGripControl();
            _toolTip.SetToolTip(_dragGrip, "按住拖动工具栏，避免遮挡内容");
            _dragGrip.MouseEnter += delegate { CancelPendingHoverOpen(); };
            _gripDiv = new Panel();

            _buttonDefaultTooltips = new Dictionary<string, string>(StringComparer.Ordinal);
            _buttonDefaultTooltips["translate"] = "翻译选中文本（拖动可移动工具栏）";
            _buttonDefaultTooltips["copy"] = "复制选中文本并关闭浮栏";
            _buttonDefaultTooltips["screenshot"] = "进入区域/全屏截图模式";
            _buttonDefaultTooltips["explain"] = "解释选中术语、代码或内容";
            _buttonDefaultTooltips["speak"] = "本地离线朗读选中文本";
            _buttonDefaultTooltips["summary"] = "总结选中内容 (Summary)";
            _buttonDefaultTooltips["optimize_prompt"] = "提示词优化 (Prompt Optimization)";
            _buttonDefaultTooltips["screenshot_translate"] = "截图翻译";

            _translateBtn = CreateActionButton("translate", GetActionDisplayLabel("translate"), _buttonDefaultTooltips["translate"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = TranslateClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _copyBtn = CreateActionButton("copy", GetActionDisplayLabel("copy"), _buttonDefaultTooltips["copy"], delegate
            {
                _copyTriggeredFromHover = false;
                _copyHoverHostId = "";
                CloseHoverPopup(true);
                Action<string> hnd = CopyClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _screenshotBtn = CreateActionButton("screenshot", GetActionDisplayLabel("screenshot"), _buttonDefaultTooltips["screenshot"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = ScreenshotClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _explainBtn = CreateActionButton("explain", GetActionDisplayLabel("explain"), _buttonDefaultTooltips["explain"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = ExplainClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _speakBtn = CreateActionButton("speak", GetActionDisplayLabel("speak"), _buttonDefaultTooltips["speak"], delegate
            {
                CloseHoverPopup(true);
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
            _summaryBtn = CreateActionButton("summary", GetActionDisplayLabel("summary"), _buttonDefaultTooltips["summary"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = SummaryClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _optimizePromptBtn = CreateActionButton("optimize_prompt", GetActionDisplayLabel("optimize_prompt"), _buttonDefaultTooltips["optimize_prompt"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = OptimizePromptClicked;
                if (hnd != null) hnd(_tokenId);
            });
            _screenshotTranslateBtn = CreateActionButton("screenshot_translate", GetActionDisplayLabel("screenshot_translate"), _buttonDefaultTooltips["screenshot_translate"], delegate
            {
                CloseHoverPopup(true);
                Action<string> hnd = ScreenshotTranslateClicked;
                if (hnd != null) hnd(_tokenId);
            });

            _expandDiv = new Panel();
            _expandBtn = CreateActionButton(null, "»", null, delegate { ToggleExpanded(); });
            _expandBtn.MouseEnter += delegate { CancelPendingHoverOpen(); };

            _allButtons = new PillButton[]
            {
                _translateBtn, _copyBtn, _screenshotBtn, _explainBtn, _speakBtn, _summaryBtn, _optimizePromptBtn, _screenshotTranslateBtn, _expandBtn
            };
            _buttonsById = new Dictionary<string, PillButton>(StringComparer.Ordinal);
            _buttonsById["translate"] = _translateBtn;
            _buttonsById["copy"] = _copyBtn;
            _buttonsById["screenshot"] = _screenshotBtn;
            _buttonsById["explain"] = _explainBtn;
            _buttonsById["speak"] = _speakBtn;
            _buttonsById["summary"] = _summaryBtn;
            _buttonsById["optimize_prompt"] = _optimizePromptBtn;
            _buttonsById["screenshot_translate"] = _screenshotTranslateBtn;

            _divs = new Panel[DefaultButtonOrder.Length - 1];
            for (int i = 0; i < _divs.Length; i++)
            {
                _divs[i] = new Panel();
            }

            _hoverPopup = new HoverSubActionForm(theme);
            HelperUtils.ForceHandleCreated(_hoverPopup);
            _hoverPopup.ActionClicked += HandleHoverActionClicked;

            _hoverOpenTimer = new System.Windows.Forms.Timer();
            _hoverOpenTimer.Interval = HoverSubActionForm.OpenDelayMs;
            _hoverOpenTimer.Tick += OnHoverOpenTimerTick;

            _hoverWatchTimer = new System.Windows.Forms.Timer();
            _hoverWatchTimer.Interval = HoverSubActionForm.WatchIntervalMs;
            _hoverWatchTimer.Tick += OnHoverWatchTimerTick;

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
                _hoverPinnedForCopyToast = false;
                _copyTriggeredFromHover = false;
                _copyHoverHostId = "";
                UpdateCopyButtonVisual();
                if (_hoverPopup != null && !_hoverPopup.IsDisposed && _hoverPopup.Visible)
                {
                    _hoverPopup.Hide();
                }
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

        private static string GetActionDisplayLabel(string actionId)
        {
            if (string.Equals(actionId, "translate", StringComparison.Ordinal)) return "译 翻译";
            if (string.Equals(actionId, "copy", StringComparison.Ordinal)) return "⎘ 复制";
            if (string.Equals(actionId, "screenshot", StringComparison.Ordinal)) return "⛶ 截图";
            if (string.Equals(actionId, "explain", StringComparison.Ordinal)) return "？ 解释";
            if (string.Equals(actionId, "speak", StringComparison.Ordinal)) return "♪ 朗读";
            if (string.Equals(actionId, "summary", StringComparison.Ordinal)) return "≡ 总结";
            if (string.Equals(actionId, "optimize_prompt", StringComparison.Ordinal)) return "✦ 优化";
            if (string.Equals(actionId, "screenshot_translate", StringComparison.Ordinal)) return "🌐 截译";
            return "";
        }

        private PillButton CreateActionButton(string buttonId, string text, string tooltip, Action onClick)
        {
            PillButton btn = new PillButton();
            btn.Text = text;
            if (!string.IsNullOrEmpty(tooltip))
            {
                _toolTip.SetToolTip(btn, tooltip);
            }
            if (!string.IsNullOrEmpty(buttonId))
            {
                string capturedId = buttonId;
                btn.MouseEnter += delegate { OnPrimaryButtonMouseEnter(capturedId); };
                btn.MouseLeave += delegate { OnPrimaryButtonMouseLeave(capturedId); };
            }
            btn.Click += delegate
            {
                if (ConsumeSuppressedClick()) return;
                if (_copiedFeedback && _autoCloseAfterCopyFeedback) return;
                onClick();
            };
            return btn;
        }

        private static bool IsContextlessAction(string actionId)
        {
            return string.Equals(actionId, "screenshot", StringComparison.Ordinal) ||
                   string.Equals(actionId, "screenshot_translate", StringComparison.Ordinal);
        }

        private string[] GetEffectiveButtonOrder(PillDisplayMode mode)
        {
            if (mode == PillDisplayMode.Standard) return _buttonOrder;
            if (mode == PillDisplayMode.SelectAllCompact)
            {
                List<string> compact = new List<string>(_buttonOrder.Length);
                compact.Add("translate");
                compact.Add("optimize_prompt");
                for (int i = 0; i < _buttonOrder.Length; i++)
                {
                    string id = _buttonOrder[i];
                    if (!string.Equals(id, "translate", StringComparison.Ordinal) &&
                        !string.Equals(id, "optimize_prompt", StringComparison.Ordinal))
                    {
                        compact.Add(id);
                    }
                }
                return compact.ToArray();
            }
            List<string> list = new List<string>(2);
            for (int i = 0; i < _buttonOrder.Length; i++)
            {
                if (IsContextlessAction(_buttonOrder[i]))
                {
                    list.Add(_buttonOrder[i]);
                }
            }
            if (list.Count == 0)
            {
                list.Add("screenshot");
                list.Add("screenshot_translate");
            }
            return list.ToArray();
        }

        private static int GetMaxCollapsedButtons(PillDisplayMode mode)
        {
            if (mode == PillDisplayMode.Contextless) return 1;
            if (mode == PillDisplayMode.SelectAllCompact) return 2;
            return MaxCollapsedButtons;
        }

        private bool TryGetEffectiveHoverSubAction(string hostId, out string subActionId)
        {
            subActionId = "";
            if (_displayMode == PillDisplayMode.SelectAllCompact) return false;
            if (_hoverMap == null || string.IsNullOrEmpty(hostId)) return false;
            if (!_hoverMap.TryGetValue(hostId, out subActionId) || string.IsNullOrEmpty(subActionId)) return false;
            if (_displayMode == PillDisplayMode.Contextless && !IsContextlessAction(subActionId))
            {
                subActionId = "";
                return false;
            }
            return true;
        }

        private bool CanTriggerHover()
        {
            return Visible &&
                   !_expanded &&
                   _displayMode != PillDisplayMode.SelectAllCompact &&
                   !_dragActive &&
                   _hoverEnabled &&
                   !(_copiedFeedback && _autoCloseAfterCopyFeedback);
        }

        private bool IsHoverSubActionEnabled(string actionId)
        {
            if (string.Equals(actionId, "translate", StringComparison.Ordinal) ||
                string.Equals(actionId, "explain", StringComparison.Ordinal) ||
                string.Equals(actionId, "summary", StringComparison.Ordinal) ||
                string.Equals(actionId, "optimize_prompt", StringComparison.Ordinal))
            {
                return !_speaking;
            }
            return true;
        }

        private void CancelPendingHoverOpen()
        {
            _hoverOpenTimer.Stop();
            _pendingHoverHostId = "";
        }

        private void CloseHoverPopup(bool forceUnpin)
        {
            _hoverOpenTimer.Stop();
            _hoverWatchTimer.Stop();
            _pendingHoverHostId = "";
            _activeHoverHostId = "";
            _outsideHoverSinceTick = 0;
            if (forceUnpin)
            {
                _hoverPinnedForSpeaking = false;
                _hoverPinnedForCopyToast = false;
                _copyTriggeredFromHover = false;
                _copyHoverHostId = "";
            }
            if (_hoverPopup != null && !_hoverPopup.IsDisposed && _hoverPopup.Visible)
            {
                _hoverPopup.Hide();
            }
        }

        private void OnPrimaryButtonMouseEnter(string buttonId)
        {
            if (!CanTriggerHover()) return;
            if (_hoverPinnedForSpeaking || _hoverPinnedForCopyToast) return;

            string subActionId;
            bool hasSub = TryGetEffectiveHoverSubAction(buttonId, out subActionId);

            if (_hoverPopup.Visible)
            {
                CancelPendingHoverOpen();
                if (hasSub)
                {
                    if (!string.Equals(_activeHoverHostId, buttonId, StringComparison.Ordinal) ||
                        !string.Equals(_hoverPopup.ActionId, subActionId, StringComparison.Ordinal))
                    {
                        ShowHoverPopupForHost(buttonId, subActionId);
                    }
                    else
                    {
                        _outsideHoverSinceTick = 0;
                    }
                }
                else
                {
                    CloseHoverPopup(false);
                }
                return;
            }

            CancelPendingHoverOpen();
            if (!hasSub) return;
            _pendingHoverHostId = buttonId;
            _hoverOpenTimer.Interval = HoverSubActionForm.OpenDelayMs;
            _hoverOpenTimer.Start();
        }

        private void OnPrimaryButtonMouseLeave(string buttonId)
        {
            if (string.Equals(_pendingHoverHostId, buttonId, StringComparison.Ordinal))
            {
                CancelPendingHoverOpen();
            }
        }

        private void OnHoverOpenTimerTick(object sender, EventArgs e)
        {
            _hoverOpenTimer.Stop();
            string hostId = _pendingHoverHostId;
            _pendingHoverHostId = "";
            if (string.IsNullOrEmpty(hostId)) return;
            if (!CanTriggerHover() || _hoverPinnedForSpeaking || _hoverPinnedForCopyToast) return;

            PillButton hostBtn;
            if (!_buttonsById.TryGetValue(hostId, out hostBtn) || !hostBtn.Visible) return;

            string subActionId;
            if (!TryGetEffectiveHoverSubAction(hostId, out subActionId)) return;

            Rectangle hostScreen = hostBtn.RectangleToScreen(hostBtn.ClientRectangle);
            if (!hostScreen.Contains(Cursor.Position)) return;

            ShowHoverPopupForHost(hostId, subActionId);
        }

        private Point ComputeHoverPopupLocation(PillButton hostBtn)
        {
            Rectangle hostScreen = hostBtn.RectangleToScreen(hostBtn.ClientRectangle);
            float s = GetDpiScaleForPoint(HelperUtils.RectCenter(hostScreen)) * (_toolbarScale / 100f);
            int gap = Math.Max(3, (int)Math.Round(4 * s));
            return _hoverPopup.GetPopupLocation(hostScreen, Bounds, gap);
        }

        private void ShowHoverPopupForHost(string hostId, string subActionId)
        {
            PillButton hostBtn;
            if (!_buttonsById.TryGetValue(hostId, out hostBtn) || !hostBtn.Visible || !Visible) return;

            _activeHoverHostId = hostId;
            _outsideHoverSinceTick = 0;

            bool actionEnabled = IsHoverSubActionEnabled(subActionId);
            _hoverPopup.ConfigureAction(subActionId, GetActionDisplayLabel(subActionId), actionEnabled, _speaking, _copiedFeedback && _hoverPinnedForCopyToast);
            _hoverPopup.ShowTopMostNoActivate(ComputeHoverPopupLocation(hostBtn));
            _hoverWatchTimer.Start();
        }

        private void OnHoverWatchTimerTick(object sender, EventArgs e)
        {
            if (!Visible || _expanded || !_hoverPopup.Visible)
            {
                CloseHoverPopup(true);
                return;
            }
            if (_hoverPinnedForSpeaking || _hoverPinnedForCopyToast)
            {
                _outsideHoverSinceTick = 0;
                return;
            }

            PillButton hostBtn;
            if (string.IsNullOrEmpty(_activeHoverHostId) || !_buttonsById.TryGetValue(_activeHoverHostId, out hostBtn) || !hostBtn.Visible)
            {
                CloseHoverPopup(false);
                return;
            }

            Rectangle host = hostBtn.RectangleToScreen(hostBtn.ClientRectangle);
            if (HoverSubActionForm.ContainsPointer(host, _hoverPopup.Bounds, Cursor.Position))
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
            if (unchecked(now - _outsideHoverSinceTick) >= HoverSubActionForm.CloseDelayMs)
            {
                CloseHoverPopup(false);
            }
        }

        private void HandleHoverActionClicked(string actionId)
        {
            if (_copiedFeedback && _autoCloseAfterCopyFeedback) return;
            if (string.IsNullOrEmpty(actionId)) return;

            if (string.Equals(actionId, "translate", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = TranslateClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "explain", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = ExplainClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "summary", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = SummaryClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "optimize_prompt", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = OptimizePromptClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "screenshot", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = ScreenshotClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "screenshot_translate", StringComparison.Ordinal))
            {
                CloseHoverPopup(true);
                Action<string> hnd = ScreenshotTranslateClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "copy", StringComparison.Ordinal))
            {
                if (!string.Equals(_tokenId, "preview", StringComparison.Ordinal))
                {
                    _copyTriggeredFromHover = true;
                    _copyHoverHostId = _activeHoverHostId;
                }
                Action<string> hnd = CopyClicked;
                if (hnd != null) hnd(_tokenId);
            }
            else if (string.Equals(actionId, "speak", StringComparison.Ordinal))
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
            }
        }

        private bool IsActionButtonShown(string id)
        {
            if (string.IsNullOrEmpty(id)) return false;
            string[] activeOrder = GetEffectiveButtonOrder(_displayMode);
            int maxCollapsed = GetMaxCollapsedButtons(_displayMode);
            bool hasOverflow = activeOrder.Length > maxCollapsed;
            int visibleCount = (!hasOverflow || _expanded) ? activeOrder.Length : maxCollapsed;
            for (int i = 0; i < visibleCount && i < activeOrder.Length; i++)
            {
                if (string.Equals(activeOrder[i], id, StringComparison.Ordinal)) return true;
            }
            return false;
        }

        private bool TryFindVisibleHostButtonForHoverTarget(string targetActionId, out string hostId, out PillButton hostBtn)
        {
            hostId = "";
            hostBtn = null;
            if (string.IsNullOrEmpty(targetActionId) || _hoverMap == null || _displayMode != PillDisplayMode.Standard) return false;
            int limit = Math.Min(MaxCollapsedButtons, _buttonOrder.Length);
            for (int i = 0; i < limit; i++)
            {
                string id = _buttonOrder[i];
                PillButton btn;
                if (!_buttonsById.TryGetValue(id, out btn)) continue;
                string sub;
                if (_hoverMap.TryGetValue(id, out sub) && string.Equals(sub, targetActionId, StringComparison.Ordinal))
                {
                    hostId = id;
                    hostBtn = btn;
                    return true;
                }
            }
            return false;
        }

        private void RefreshHoverIndicatorsAndTooltips()
        {
            bool allowIndicators = _hoverEnabled && !_expanded && _displayMode != PillDisplayMode.SelectAllCompact;
            Color indicatorColor = _palette != null ? _palette.AccentTop : EffectiveTextColor;

            foreach (KeyValuePair<string, PillButton> kv in _buttonsById)
            {
                string id = kv.Key;
                PillButton btn = kv.Value;
                string subId;
                bool shownInLayout = IsActionButtonShown(id);
                bool hasHover = allowIndicators && shownInLayout && TryGetEffectiveHoverSubAction(id, out subId);
                btn.SetHasHoverIndicator(hasHover, hasHover ? indicatorColor : Color.Empty);
                string defaultTip;
                if (!_buttonDefaultTooltips.TryGetValue(id, out defaultTip)) defaultTip = "";
                _toolTip.SetToolTip(btn, hasHover ? "" : defaultTip);
            }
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
            string[] activeOrder = GetEffectiveButtonOrder(_displayMode);
            int maxCollapsed = GetMaxCollapsedButtons(_displayMode);
            bool next = activeOrder.Length > maxCollapsed && expanded;
            if (!next && _speaking && Visible && _displayMode == PillDisplayMode.SelectAllCompact && !IsActionButtonShown("speak"))
            {
                next = true;
            }
            if (_expanded == next) return;
            _expanded = next;
            CloseHoverPopup(true);
            UpdateExpandButtonVisual();
            RefreshScale();
            RefreshHoverIndicatorsAndTooltips();
            if (!_expanded && _speaking && Visible && _displayMode == PillDisplayMode.Standard && !IsActionButtonShown("speak") && _hoverEnabled)
            {
                string hostId;
                PillButton hostBtn;
                if (TryFindVisibleHostButtonForHoverTarget("speak", out hostId, out hostBtn))
                {
                    _hoverPinnedForSpeaking = true;
                    ShowHoverPopupForHost(hostId, "speak");
                }
            }
            Invalidate();
        }

        private void UpdateExpandButtonVisual()
        {
            string[] activeOrder = GetEffectiveButtonOrder(_displayMode);
            int maxCollapsed = GetMaxCollapsedButtons(_displayMode);
            int hiddenCount = Math.Max(0, activeOrder.Length - maxCollapsed);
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
            bool wasDragging = _dragActive;
            _dragCandidate = false;
            _dragActive = false;
            _dragFromDedicatedGrip = false;
            if (wasDragging && _hoverPinnedForSpeaking && _speaking && Visible && _displayMode == PillDisplayMode.Standard && !_expanded && !IsActionButtonShown("speak") && _hoverEnabled)
            {
                string hostId;
                PillButton hostBtn;
                if (TryFindVisibleHostButtonForHoverTarget("speak", out hostId, out hostBtn))
                {
                    ShowHoverPopupForHost(hostId, "speak");
                }
            }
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
                    CloseHoverPopup(false);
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
                _appliedDisplayMode == _displayMode &&
                _appliedExpanded == _expanded &&
                _appliedFontBold == _fontBold &&
                string.Equals(_appliedOrderKey, curOrderKey, StringComparison.Ordinal))
            {
                return;
            }

            _toolbarScale = nextToolbar;
            _appliedToolbarScale = nextToolbar;
            _appliedDpi = curDpi;
            _appliedDisplayMode = _displayMode;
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

            float primaryFontPt = Math.Max(7.5f, 9.5f * uiRatio);
            Font oldFont;
            FontStyle style = _fontBold ? FontStyle.Bold : FontStyle.Regular;
            Font newFont = UpdateFontIfChanged(_uiFont, primaryFontPt, style, out oldFont);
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

            string[] activeOrder = GetEffectiveButtonOrder(_displayMode);
            int maxCollapsed = GetMaxCollapsedButtons(_displayMode);
            bool hasOverflow = activeOrder.Length > maxCollapsed;
            int visibleCount = (!hasOverflow || _expanded) ? activeOrder.Length : maxCollapsed;

            foreach (KeyValuePair<string, PillButton> kv in _buttonsById)
            {
                kv.Value.Visible = false;
            }
            for (int i = 0; i < _divs.Length; i++) _divs[i].Visible = false;

            int x = buttonsStartX;
            for (int i = 0; i < activeOrder.Length; i++)
            {
                PillButton btn = ResolveButtonById(activeOrder[i]);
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

            _hoverPopup.ApplyMetrics(btnW, btnH, pad, primaryFontPt, _fontBold);
            RefreshHoverIndicatorsAndTooltips();

            SafeDisposeFont(oldFont);
            ResizeNoActivateIfVisible();

            if (_hoverPopup.Visible)
            {
                PillButton hostBtn;
                string activeSub;
                if (!_expanded && !string.IsNullOrEmpty(_activeHoverHostId) &&
                    _buttonsById.TryGetValue(_activeHoverHostId, out hostBtn) && hostBtn.Visible &&
                    TryGetEffectiveHoverSubAction(_activeHoverHostId, out activeSub) &&
                    string.Equals(_hoverPopup.ActionId, activeSub, StringComparison.Ordinal))
                {
                    _hoverPopup.ShowTopMostNoActivate(ComputeHoverPopupLocation(hostBtn));
                }
                else
                {
                    CloseHoverPopup(true);
                }
            }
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

        public static Dictionary<string, string> CreateDefaultHoverMap()
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.Ordinal);
            map["translate"] = "speak";
            map["explain"] = "summary";
            map["copy"] = "optimize_prompt";
            map["screenshot"] = "screenshot_translate";
            return map;
        }

        public static Dictionary<string, string> NormalizeHoverMap(IDictionary<string, object> rawMap)
        {
            Dictionary<string, string> result = new Dictionary<string, string>(StringComparer.Ordinal);
            if (rawMap == null) return result;
            foreach (KeyValuePair<string, object> kv in rawMap)
            {
                if (string.IsNullOrWhiteSpace(kv.Key) || kv.Value == null) continue;
                string host = kv.Key.Trim().ToLowerInvariant();
                string sub = Convert.ToString(kv.Value).Trim().ToLowerInvariant();
                if (string.IsNullOrEmpty(sub)) continue;
                if (!ValidButtonIds.Contains(host) || !ValidButtonIds.Contains(sub)) continue;
                if (string.Equals(host, sub, StringComparison.Ordinal)) continue;
                result[host] = sub;
            }
            return result;
        }

        public static Dictionary<string, string> NormalizeHoverMap(IDictionary<string, string> rawMap)
        {
            Dictionary<string, string> result = new Dictionary<string, string>(StringComparer.Ordinal);
            if (rawMap == null) return result;
            foreach (KeyValuePair<string, string> kv in rawMap)
            {
                if (string.IsNullOrWhiteSpace(kv.Key) || string.IsNullOrWhiteSpace(kv.Value)) continue;
                string host = kv.Key.Trim().ToLowerInvariant();
                string sub = kv.Value.Trim().ToLowerInvariant();
                if (!ValidButtonIds.Contains(host) || !ValidButtonIds.Contains(sub)) continue;
                if (string.Equals(host, sub, StringComparison.Ordinal)) continue;
                result[host] = sub;
            }
            return result;
        }

        private void ReconcileSpeakingStopVisibility()
        {
            if (!_speaking || !Visible || _displayMode != PillDisplayMode.Standard) return;
            if (IsActionButtonShown("speak"))
            {
                if (_hoverPinnedForSpeaking || (_hoverPopup.Visible && string.Equals(_hoverPopup.ActionId, "speak", StringComparison.Ordinal)))
                {
                    CloseHoverPopup(true);
                }
                return;
            }

            string hostId;
            PillButton hostBtn;
            if (!_expanded && _hoverEnabled && TryFindVisibleHostButtonForHoverTarget("speak", out hostId, out hostBtn))
            {
                CancelPendingHoverOpen();
                _hoverPinnedForSpeaking = true;
                ShowHoverPopupForHost(hostId, "speak");
            }
            else
            {
                CloseHoverPopup(true);
                SetExpanded(true);
            }
        }

        public void ClearPendingHoverCopyTarget()
        {
            _copyTriggeredFromHover = false;
            _copyHoverHostId = "";
        }

        public void ApplyButtonOrder(IList<string> rawOrder)
        {
            _buttonOrder = NormalizeButtonOrder(rawOrder);
            UpdateExpandButtonVisual();
            RefreshScale();
            ReconcileSpeakingStopVisibility();
            RefreshHoverIndicatorsAndTooltips();
            Invalidate();
        }

        public void ApplyHoverConfig(bool enabled, Dictionary<string, string> hoverMap)
        {
            _hoverEnabled = enabled;
            _hoverMap = NormalizeHoverMap(hoverMap);
            if (_speaking && Visible && _displayMode == PillDisplayMode.Standard)
            {
                ReconcileSpeakingStopVisibility();
            }
            else if (!_hoverEnabled)
            {
                CloseHoverPopup(true);
            }
            else if (_hoverPopup.Visible && !_hoverPinnedForSpeaking && !_hoverPinnedForCopyToast)
            {
                string nextSub;
                if (!string.IsNullOrEmpty(_activeHoverHostId) && TryGetEffectiveHoverSubAction(_activeHoverHostId, out nextSub))
                {
                    ShowHoverPopupForHost(_activeHoverHostId, nextSub);
                }
                else
                {
                    CloseHoverPopup(false);
                }
            }
            RefreshHoverIndicatorsAndTooltips();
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
            _explainBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _summaryBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _optimizePromptBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _screenshotBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            _screenshotTranslateBtn.StyleColors(Color.Transparent, _palette.HoverBg, textColor, false);
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            _hoverPopup.ApplyPalette(_palette, textColor);
            RefreshHoverIndicatorsAndTooltips();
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
            _hoverPinnedForCopyToast = false;
            _copyTriggeredFromHover = false;
            _copyHoverHostId = "";
            _copyFeedbackTimer.Stop();
        }

        private void ResetShowState(string tokenId, PillDisplayMode displayMode, bool expanded, bool userMoved, Rectangle anchorRect)
        {
            _tokenId = tokenId ?? "";
            _lastAnchor = anchorRect;
            _displayMode = displayMode;
            _expanded = expanded;
            _userMoved = userMoved;
            _suppressNextClick = false;
            ResetDragState();
            ResetCopyFeedbackState();
            CloseHoverPopup(true);
        }

        public void ShowForOffer(string tokenId, Rectangle anchorRect)
        {
            ShowForOffer(tokenId, anchorRect, PillDisplayMode.Standard);
        }

        public void ShowForOffer(string tokenId, Rectangle anchorRect, PillDisplayMode mode)
        {
            _speaking = false;
            ResetShowState(tokenId, mode, false, false, anchorRect);
            _translateBtn.Enabled = true;
            _explainBtn.Enabled = true;
            _summaryBtn.Enabled = true;
            _optimizePromptBtn.Enabled = true;
            _copyBtn.Enabled = true;
            _screenshotBtn.Enabled = true;
            _screenshotTranslateBtn.Enabled = true;
            ApplyScale(_toolbarScale, HelperUtils.RectCenter(anchorRect));
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            RefreshHoverIndicatorsAndTooltips();
            Point pos = ClampToMonitor(anchorRect, Size, true);
            ShowTopMostNoActivate(pos);
        }

        public void ShowForContextless(Point cursorPt)
        {
            _speaking = false;
            ResetShowState("contextless", PillDisplayMode.Contextless, false, false, new Rectangle(cursorPt.X, cursorPt.Y, 4, 4));
            _screenshotBtn.Enabled = true;
            _screenshotTranslateBtn.Enabled = true;
            ApplyScale(_toolbarScale, cursorPt);
            UpdateExpandButtonVisual();
            RefreshHoverIndicatorsAndTooltips();
            Point pos = ClampToMonitor(_lastAnchor, Size, true);
            ShowTopMostNoActivate(pos);
        }

        public PillRestoreSnapshot CaptureRestoreSnapshot()
        {
            PillRestoreSnapshot snap = new PillRestoreSnapshot();
            snap.WasVisible = Visible && !_autoCloseAfterCopyFeedback;
            snap.DisplayMode = _displayMode;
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
            string[] activeOrder = GetEffectiveButtonOrder(snap.DisplayMode);
            int maxCollapsed = GetMaxCollapsedButtons(snap.DisplayMode);
            bool expanded = activeOrder.Length > maxCollapsed && snap.Expanded;
            ResetShowState(snap.TokenId, snap.DisplayMode, expanded, snap.UserMoved, snap.AnchorRect);
            ApplyScale(_toolbarScale, snap.Location);
            UpdateExpandButtonVisual();
            UpdateSpeakButtonVisual();
            UpdateCopyButtonVisual();
            RefreshHoverIndicatorsAndTooltips();
            ShowTopMostNoActivate(snap.Location);
        }

        public void ShowCopiedFeedbackAndAutoClose(int delayMs)
        {
            _copyFeedbackSeq++;
            _copyFeedbackTimerSeq = _copyFeedbackSeq;
            _copiedFeedback = true;
            _autoCloseAfterCopyFeedback = true;
            CancelPendingHoverOpen();

            if (_copyTriggeredFromHover)
            {
                bool shownOnHover = false;
                if (_hoverPopup.Visible && string.Equals(_hoverPopup.ActionId, "copy", StringComparison.Ordinal))
                {
                    shownOnHover = true;
                }
                else if (Visible && _displayMode == PillDisplayMode.Standard && !_expanded)
                {
                    PillButton hostBtn;
                    if (!string.IsNullOrEmpty(_copyHoverHostId) && _buttonsById.TryGetValue(_copyHoverHostId, out hostBtn) && hostBtn.Visible)
                    {
                        _activeHoverHostId = _copyHoverHostId;
                        _hoverPopup.ConfigureAction("copy", GetActionDisplayLabel("copy"), true, _speaking, true);
                        _hoverPopup.ShowTopMostNoActivate(ComputeHoverPopupLocation(hostBtn));
                        shownOnHover = true;
                    }
                }

                if (shownOnHover)
                {
                    _hoverPinnedForCopyToast = true;
                    _hoverWatchTimer.Stop();
                    _hoverPopup.UpdateVisualState(true, _speaking, true);
                }
                else
                {
                    UpdateCopyButtonVisual();
                }
            }
            else
            {
                CloseHoverPopup(true);
                UpdateCopyButtonVisual();
            }

            _copyFeedbackTimer.Stop();
            _copyFeedbackTimer.Interval = Math.Max(150, delayMs);
            _copyFeedbackTimer.Start();
        }

        public void SetSpeakingState(bool speaking)
        {
            _speaking = speaking;
            _translateBtn.Enabled = !speaking;
            _explainBtn.Enabled = !speaking;
            _summaryBtn.Enabled = !speaking;
            _optimizePromptBtn.Enabled = !speaking;
            if (speaking)
            {
                ReconcileSpeakingStopVisibility();
            }
            else
            {
                bool wasPinned = _hoverPinnedForSpeaking;
                _hoverPinnedForSpeaking = false;
                if (wasPinned || (_hoverPopup.Visible && string.Equals(_hoverPopup.ActionId, "speak", StringComparison.Ordinal)))
                {
                    CloseHoverPopup(true);
                }
            }
            UpdateSpeakButtonVisual();
            if (_hoverPopup.Visible)
            {
                _hoverPopup.UpdateVisualState(IsHoverSubActionEnabled(_hoverPopup.ActionId), _speaking, _copiedFeedback && _hoverPinnedForCopyToast);
            }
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
                CloseHoverPopup(true);
                for (int i = 0; i < _allButtons.Length; i++)
                {
                    _allButtons[i].ResetHoverVisual();
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                HelperUtils.SafeDispose(_copyFeedbackTimer);
                HelperUtils.SafeDispose(_hoverOpenTimer);
                HelperUtils.SafeDispose(_hoverWatchTimer);
                HelperUtils.SafeDispose(_hoverPopup);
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
        private bool _sourceAvailable = true;
        private bool _appliedSourceAvailable = true;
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
            if (_appliedToolbarScale == nextToolbar &&
                _appliedDpi == curDpi &&
                _appliedSourceAvailable == _sourceAvailable)
            {
                return;
            }

            _toolbarScale = nextToolbar;
            _appliedToolbarScale = nextToolbar;
            _appliedDpi = curDpi;
            _appliedSourceAvailable = _sourceAvailable;

            float uiRatio = _toolbarScale / 100f;
            float s = dpiScale * uiRatio;

            int pad = Math.Max(4, (int)Math.Round(5 * s));
            int gap = Math.Max(2, (int)Math.Round(3 * s));
            int rowW = (int)Math.Round(114 * s);
            int rowH = (int)Math.Round(28 * s);

            Font oldFont;
            Font newFont = UpdateFontIfChanged(_uiFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Regular, out oldFont);
            _uiFont = newFont;

            _sourceBtn.Font = newFont;
            _translationBtn.Font = newFont;
            if (_sourceAvailable)
            {
                Size = new Size(rowW + pad * 2, rowH * 2 + pad * 2 + gap);
                _sourceBtn.Visible = true;
                _sourceBtn.Bounds = new Rectangle(pad, pad, rowW, rowH);
                _translationBtn.Bounds = new Rectangle(pad, pad + rowH + gap, rowW, rowH);
            }
            else
            {
                Size = new Size(rowW + pad * 2, rowH + pad * 2);
                _sourceBtn.Visible = false;
                _translationBtn.Bounds = new Rectangle(pad, pad, rowW, rowH);
            }

            SafeDisposeFont(oldFont);
            ResizeNoActivateIfVisible();
        }

        public void SetSourceAvailable(bool available)
        {
            if (_sourceAvailable == available) return;
            _sourceAvailable = available;
            _sourceBtn.Visible = available;
            ApplyScale(_toolbarScale, Visible ? (Point?)Location : null);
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
            _sourceBtn.Enabled = _sourceAvailable && hasSource;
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
        private readonly PillButton _pinFloatingBtn;
        private readonly PillButton _closeBtn;
        private readonly NonActivatingRichTextBox _outputBox;
        private readonly Panel _langPickerPanel;
        private readonly PillButton _replaceBtn;
        private readonly PillButton _switchEngineBtn;
        private readonly PillButton _zoomOutBtn;
        private readonly PillButton _zoomResetBtn;
        private readonly PillButton _zoomInBtn;
        private readonly PillButton _speakBtn;
        private readonly PillButton _errorActionBtn;
        private readonly PillButton _copyBtn;
        private readonly Panel _headerSep;
        private readonly Panel _footerSep;
        private Font _uiFont;
        private Font _boldFont;
        private Font _bodyFont;
        private Font _langBtnFont;

        private ThemePalette _palette;
        private string _tokenId = "";
        private string _mode = "translate"; // "translate" | "explain" | "summary" | "optimize_prompt"
        private string _appliedMode = "";
        private string _targetCode = "zh-Hans";
        private string _sourceText = "";
        private string _latestTranslation = "";
        private bool _canReplace;
        private bool _isScreenshot;
        private bool _appliedIsScreenshot;
        private string _screenshotEngine = ""; // "local_ocr" | "vision_llm"
        private bool _allowEngineSwitch;
        private string _fallbackEngine = ""; // "local_ocr" | "vision_llm"
        private bool _isComplete;
        private bool _isTruncated;
        private bool _statusIsError;
        private bool _showingErrorText;
        private string _errorAction = "none"; // "none" | "retry" | "open_settings" | "switch_engine"
        private string _errorSettingsTab = "translation";
        private string _lastErrorText = "";
        private bool _retryPending;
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
        private float _appliedDpiScale = 1f;
        private List<LanguageOption> _languages = new List<LanguageOption>();
        private readonly System.Windows.Forms.Timer _copyResetTimer;
        private readonly SpeakMenuForm _speakMenu;
        private readonly System.Windows.Forms.Timer _hoverWatchTimer;
        private readonly System.Windows.Forms.Timer _ttsLoadingTimer;
        private readonly System.Windows.Forms.Timer _mdRenderTimer;
        private readonly System.Windows.Forms.Timer _retryWatchdogTimer;
        private uint _outsideHoverSinceTick;
        private uint _lastMdRenderTick;
        private bool _hasRenderedStreamChunk;
        private bool _mdRenderPending;

        public event Action<string, string> RetranslateRequested;
        public event Action<string, string> ReplaceRequested;
        public event Action<string, string> SwitchEngineRequested;
        public event Action<string> RetryRequested;
        public event Action<string> OpenSettingsRequested;
        public event Action<string> SpeakSourceRequested;
        public event Action<string> SpeakTranslationRequested;
        public event Action StopSpeakRequested;
        public event Action<string> CloseRequested;
        public event Action<string, string, string, string, string, bool, bool> PinToFloatingRequested;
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

            _pinFloatingBtn = new PillButton();
            _pinFloatingBtn.Text = "📌";
            _pinFloatingBtn.Visible = false;
            _pinFloatingBtn.Click += delegate
            {
                string tok = _tokenId;
                string src = _sourceText;
                string trans = _latestTranslation;
                string tgt = _targetCode;
                string mode = _mode;
                bool complete = _isComplete;
                bool truncated = complete && _isTruncated;
                ClearVolatileSourceAndHide();
                Action<string, string, string, string, string, bool, bool> hnd = PinToFloatingRequested;
                if (hnd != null) hnd(tok, src, trans, tgt, mode, complete, truncated);
            };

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

            _switchEngineBtn = new PillButton();
            _switchEngineBtn.Text = "✦ 视觉重译";
            _switchEngineBtn.Visible = false;
            _switchEngineBtn.Enabled = false;
            _switchEngineBtn.Click += delegate
            {
                if (!_switchEngineBtn.Enabled || !_switchEngineBtn.Visible || !_isScreenshot || !_allowEngineSwitch) return;
                string targetEngine = string.Equals(_screenshotEngine, "local_ocr", StringComparison.Ordinal)
                    ? "vision_llm"
                    : "local_ocr";
                _langPickerPanel.Visible = false;
                _switchEngineBtn.Enabled = false;
                _switchEngineBtn.ResetHoverVisual();
                Action<string, string> hnd = SwitchEngineRequested;
                if (hnd != null) hnd(_tokenId, targetEngine);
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

            _errorActionBtn = new PillButton();
            _errorActionBtn.Text = "↻ 重试";
            _errorActionBtn.Visible = false;
            _errorActionBtn.Enabled = false;
            _errorActionBtn.Click += delegate
            {
                if (!_errorActionBtn.Enabled || !_errorActionBtn.Visible) return;
                _langPickerPanel.Visible = false;
                if (string.Equals(_errorAction, "open_settings", StringComparison.Ordinal))
                {
                    _retryWatchdogTimer.Stop();
                    _retryPending = false;
                    string tab = string.IsNullOrEmpty(_errorSettingsTab) ? "translation" : _errorSettingsTab;
                    ClearVolatileSourceAndHide();
                    Action<string> openHnd = OpenSettingsRequested;
                    if (openHnd != null) openHnd(tab);
                }
                else if (string.Equals(_errorAction, "retry", StringComparison.Ordinal))
                {
                    if (_retryPending) return;
                    string tok = _tokenId;
                    _retryPending = true;
                    _errorActionBtn.Enabled = false;
                    _errorActionBtn.Visible = false;
                    _errorActionBtn.ResetHoverVisual();
                    UpdateSwitchEngineButton(false);
                    _statusIsError = false;
                    _statusLabel.ForeColor = _palette.TextMuted;
                    _statusLabel.Text = "重试中…";
                    _retryWatchdogTimer.Stop();
                    _retryWatchdogTimer.Interval = 3000;
                    _retryWatchdogTimer.Start();
                    Action<string> retryHnd = RetryRequested;
                    if (retryHnd != null) retryHnd(tok);
                }
                else if (string.Equals(_errorAction, "switch_engine", StringComparison.Ordinal))
                {
                    string tok = _tokenId;
                    string nextEngine = _fallbackEngine;
                    if (string.IsNullOrEmpty(nextEngine)) return;
                    _retryWatchdogTimer.Stop();
                    _retryPending = false;
                    _errorActionBtn.Enabled = false;
                    _errorActionBtn.Visible = false;
                    _errorActionBtn.ResetHoverVisual();
                    UpdateSwitchEngineButton(false);
                    _statusIsError = false;
                    _statusLabel.ForeColor = _palette.TextMuted;
                    _statusLabel.Text = "切换引擎重试…";
                    LayoutFooterButtons();
                    Action<string, string> swHnd = SwitchEngineRequested;
                    if (swHnd != null) swHnd(tok, nextEngine);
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

            _mdRenderTimer = new System.Windows.Forms.Timer();
            _mdRenderTimer.Interval = 90;
            _mdRenderTimer.Tick += OnMarkdownRenderTimerTick;

            _retryWatchdogTimer = new System.Windows.Forms.Timer();
            _retryWatchdogTimer.Interval = 3000;
            _retryWatchdogTimer.Tick += delegate
            {
                _retryWatchdogTimer.Stop();
                if (_retryPending && Visible && _showingErrorText && string.Equals(_errorAction, "retry", StringComparison.Ordinal))
                {
                    _retryPending = false;
                    _statusIsError = true;
                    _statusLabel.ForeColor = _palette.DangerBg;
                    _statusLabel.Text = "重试无响应";
                    _errorActionBtn.Visible = true;
                    _errorActionBtn.Enabled = true;
                    _errorActionBtn.ResetHoverVisual();
                    _errorActionBtn.BringToFront();
                    UpdateSwitchEngineButton(_allowEngineSwitch);
                }
            };

            Controls.Add(_sourceLabel);
            Controls.Add(_targetBtn);
            Controls.Add(_statusLabel);
            Controls.Add(_pinFloatingBtn);
            Controls.Add(_closeBtn);
            Controls.Add(_headerSep);
            Controls.Add(_outputBox);
            Controls.Add(_langPickerPanel);
            Controls.Add(_footerSep);
            Controls.Add(_replaceBtn);
            Controls.Add(_switchEngineBtn);
            Controls.Add(_zoomOutBtn);
            Controls.Add(_zoomResetBtn);
            Controls.Add(_zoomInBtn);
            Controls.Add(_speakBtn);
            Controls.Add(_errorActionBtn);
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
                _appliedIsScreenshot == _isScreenshot &&
                string.Equals(_appliedMode, _mode, StringComparison.Ordinal))
            {
                return;
            }

            _toolbarScale = nextToolbar;
            _translationFontScale = nextFont;
            _appliedToolbarScale = nextToolbar;
            _appliedFontScale = nextFont;
            _appliedDpi = curDpi;
            _appliedDpiScale = dpiScale;
            _appliedMode = _mode;
            _appliedIsScreenshot = _isScreenshot;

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

            float bodyPt = Math.Max(8f, 10f * fontRatio);
            Font oldUi, oldBold, oldBody, oldLang;
            Font newUi = UpdateFontIfChanged(_uiFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Regular, out oldUi);
            Font newBold = UpdateFontIfChanged(_boldFont, Math.Max(7.5f, 9f * uiRatio), FontStyle.Bold, out oldBold);
            Font newBody = UpdateFontIfChanged(_bodyFont, bodyPt, FontStyle.Regular, out oldBody);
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
            int effectiveSrcW = string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal)
                ? (int)Math.Round(132 * s)
                : (_isScreenshot ? (int)Math.Round(102 * s) : srcW);
            _sourceLabel.Bounds = new Rectangle(pad, hdrY, effectiveSrcW, ctrlH);

            _targetBtn.Font = newBold;
            _targetBtn.Bounds = new Rectangle(pad + effectiveSrcW + (int)Math.Round(2 * s), hdrY, tgtW, ctrlH);

            int statusX = _targetBtn.Visible
                ? (_targetBtn.Right + (int)Math.Round(6 * s))
                : (_sourceLabel.Right + (int)Math.Round(6 * s));
            int closeX = w - pad - closeW;
            int pinW = (int)Math.Round(26 * s);
            int pinX = closeX - (int)Math.Round(3 * s) - pinW;
            _statusLabel.Font = newUi;
            _pinFloatingBtn.Font = newUi;
            _pinFloatingBtn.Bounds = new Rectangle(pinX, hdrY, pinW, ctrlH);

            _closeBtn.Font = newBold;
            _closeBtn.Bounds = new Rectangle(closeX, hdrY, closeW, ctrlH);
            AdjustStatusLabelBounds(statusX, hdrY, ctrlH, s);

            _headerSep.Bounds = new Rectangle(1, headerH, w - 2, 1);

            _outputBox.Font = newBody;
            _outputBox.Bounds = new Rectangle(
                pad,
                headerH + (int)Math.Round(8 * s),
                w - pad * 2,
                Math.Max(60, h - headerH - footerH - (int)Math.Round(16 * s)));

            _langPickerPanel.Bounds = new Rectangle(pad + (int)Math.Round(64 * s), headerH + 2, (int)Math.Round(250 * s), (int)Math.Round(104 * s));

            _footerSep.Bounds = new Rectangle(1, h - footerH, w - 2, 1);

            _replaceBtn.Font = newBold;
            _switchEngineBtn.Font = newUi;
            _speakBtn.Font = newUi;
            _errorActionBtn.Font = newBold;
            _copyBtn.Font = newUi;
            _zoomInBtn.Font = newBold;
            _zoomResetBtn.Font = newLang;
            _zoomResetBtn.Text = _translationFontScale + "%";
            _zoomOutBtn.Font = newBold;
            LayoutFooterButtons();

            _speakMenu.ApplyScale(_toolbarScale, targetMonitorPt);
            UpdateZoomButtons();
            RebuildLangPicker();

            if (Visible && string.Equals(_tokenId, "preview", StringComparison.Ordinal))
            {
                _latestTranslation = BuildPreviewText();
                RenderMarkdownToOutputBox(_latestTranslation, false, false);
            }
            else if (_showingErrorText)
            {
                RenderErrorToOutputBox(_lastErrorText, false);
            }
            else if (!string.IsNullOrEmpty(_latestTranslation))
            {
                RenderMarkdownToOutputBox(_latestTranslation, false, false);
            }

            // Dispose previous GDI fonts only when size/style actually changed and after all controls switched.
            SafeDisposeFont(oldUi);
            SafeDisposeFont(oldBold);
            SafeDisposeFont(oldBody);
            SafeDisposeFont(oldLang);

            ResizeNoActivateIfVisible();
        }

        private void LayoutFooterButtons()
        {
            float dpiScale = _appliedDpiScale > 0f ? _appliedDpiScale : GetDpiScale();
            float s = dpiScale * (_toolbarScale / 100f);
            int w = Width;
            int h = Height;
            int pad = Math.Max(6, (int)Math.Round(10 * s));
            int footerH = (int)Math.Round(44 * s);
            int btnH = (int)Math.Round(28 * s);
            int btnY = h - footerH + (footerH - btnH) / 2;
            int gap = Math.Max(3, (int)Math.Round(6 * s));
            int tinyGap = Math.Max(2, (int)Math.Round(2 * s));

            int replaceW = (int)Math.Round(90 * s);
            int copyW = (int)Math.Round(54 * s);
            int speakW = (int)Math.Round(76 * s);
            int wideErrW = (int)Math.Round(94 * s);
            int zoomBtnW = (int)Math.Round(28 * s);
            int zoomPctW = (int)Math.Round(42 * s);

            _replaceBtn.Bounds = new Rectangle(pad, btnY, replaceW, btnH);
            _switchEngineBtn.Bounds = _replaceBtn.Bounds;

            bool wideErrorAction = _errorActionBtn.Visible &&
                                   string.Equals(_errorAction, "switch_engine", StringComparison.Ordinal);
            int rightSlotW = wideErrorAction ? wideErrW : speakW;
            int speakX = w - pad - speakW;
            int errX = w - pad - rightSlotW;
            int copyX = errX - gap - copyW;
            int zoomInX = copyX - (int)Math.Round(10 * s) - zoomBtnW;
            int zoomResetX = zoomInX - tinyGap - zoomPctW;
            int zoomOutX = zoomResetX - tinyGap - zoomBtnW;

            _speakBtn.Bounds = new Rectangle(speakX, btnY, speakW, btnH);
            _errorActionBtn.Bounds = new Rectangle(errX, btnY, rightSlotW, btnH);
            _copyBtn.Bounds = new Rectangle(copyX, btnY, copyW, btnH);
            _zoomInBtn.Bounds = new Rectangle(zoomInX, btnY, zoomBtnW, btnH);
            _zoomResetBtn.Bounds = new Rectangle(zoomResetX, btnY, zoomPctW, btnH);
            _zoomOutBtn.Bounds = new Rectangle(zoomOutX, btnY, zoomBtnW, btnH);
        }

        private void UpdateSwitchEngineButton(bool enabled)
        {
            bool show = _isScreenshot && !_canReplace && _allowEngineSwitch;
            _switchEngineBtn.Text = string.Equals(_screenshotEngine, "local_ocr", StringComparison.Ordinal)
                ? "✦ 视觉重译"
                : "⚡ 本地 OCR";
            _switchEngineBtn.Visible = show;
            _switchEngineBtn.Enabled = show && enabled;
            if (!show || !enabled)
            {
                _switchEngineBtn.ResetHoverVisual();
            }
        }

        private string BuildPreviewText()
        {
            return "**皮肤与富文本卡片预览**（字号 `" + _translationFontScale + "%`，工具栏 `" + _toolbarScale + "%`）\n" +
                   "- **悬停副功能**：将鼠标移至上方工具栏带标记按钮可预览 **90%** 悬停副动作\n" +
                   "- **实时生效**：点击下方 `A-` / `100%` / `A+` 或切换节气 / 节日皮肤立即更新\n" +
                   "  - 点击右上角 `×` 或按 `Esc` 关闭预览";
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
            _pinFloatingBtn.StyleColors(Color.Transparent, _palette.HoverBg, _palette.TextMuted, false);
            _closeBtn.StyleColors(Color.Transparent, _palette.HoverBg, _palette.TextMuted, false);
            _headerSep.BackColor = _palette.Divider;
            _footerSep.BackColor = _palette.Divider;
            Color prevOutputFore = _outputBox.ForeColor;
            _outputBox.BackColor = _palette.Surface;
            _outputBox.ForeColor = _palette.TextPrimary;
            if (_showingErrorText)
            {
                RenderErrorToOutputBox(_lastErrorText, false);
            }
            else if (!string.IsNullOrEmpty(_latestTranslation))
            {
                RenderMarkdownToOutputBox(_latestTranslation, false, false);
            }
            else if (_outputBox.TextLength > 0 && prevOutputFore.ToArgb() != _palette.TextPrimary.ToArgb())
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
            _switchEngineBtn.StyleColors(_palette.HoverBg, _palette.Border, _palette.TextPrimary, false);
            _errorActionBtn.StyleColors(_palette.AccentBg, _palette.AccentHoverBg, _palette.AccentText, true);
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
            if (string.Equals(_mode, "explain", StringComparison.Ordinal)) return "解释中…";
            if (string.Equals(_mode, "summary", StringComparison.Ordinal)) return "总结中…";
            if (string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal)) return "优化中…";
            return "翻译中…";
        }

        private string TruncatedStatusText()
        {
            if (string.Equals(_mode, "explain", StringComparison.Ordinal)) return "解释被截断";
            if (string.Equals(_mode, "summary", StringComparison.Ordinal)) return "摘要被截断";
            if (string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal)) return "结果被截断";
            return "译文被截断";
        }

        private Color ResolveInlineCodeColor()
        {
            if (_palette == null) return Color.FromArgb(79, 146, 252);
            Color c = _palette.IsDark ? _palette.AccentTop : _palette.AccentBg;
            if (_palette.IsDark && c.GetBrightness() < 0.55f)
            {
                return ControlPaint.Light(c, 0.35f);
            }
            if (!_palette.IsDark && c.GetBrightness() > 0.58f)
            {
                return ControlPaint.Dark(c, 0.25f);
            }
            return c;
        }

        private void OnMarkdownRenderTimerTick(object sender, EventArgs e)
        {
            _mdRenderTimer.Stop();
            if (!_mdRenderPending || _isComplete || _showingErrorText)
            {
                _mdRenderPending = false;
                return;
            }
            _mdRenderPending = false;
            _hasRenderedStreamChunk = true;
            _lastMdRenderTick = unchecked((uint)Environment.TickCount);
            RenderMarkdownToOutputBox(_latestTranslation, true, false);
        }

        private void RedrawOutputBoxWithFrame()
        {
            if (_outputBox == null || _outputBox.IsDisposed || !_outputBox.IsHandleCreated) return;
            NativeMethods.RedrawWindow(
                _outputBox.Handle,
                IntPtr.Zero,
                IntPtr.Zero,
                NativeMethods.RDW_ERASE | NativeMethods.RDW_FRAME | NativeMethods.RDW_INVALIDATE | NativeMethods.RDW_ALLCHILDREN);
        }

        private static void AppendRtfColorEntry(StringBuilder sb, Color c)
        {
            sb.Append("\\red").Append(c.R).Append("\\green").Append(c.G).Append("\\blue").Append(c.B).Append(';');
        }

        private static void AppendRtfEscaped(StringBuilder sb, string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\\') sb.Append("\\\\");
                else if (ch == '{') sb.Append("\\{");
                else if (ch == '}') sb.Append("\\}");
                else if (ch == '\t') sb.Append("\\tab ");
                else if (ch == '\r' || ch == '\n') sb.Append("\\line ");
                else if (ch >= 0x20 && ch <= 0x7E) sb.Append(ch);
                else
                {
                    short u = unchecked((short)ch);
                    sb.Append("\\u").Append(u).Append('?');
                }
            }
        }

        private static void AppendRtfInlineCodeSegments(StringBuilder sb, string text, bool isBold, int baseColorIdx, int codeColorIdx)
        {
            if (string.IsNullOrEmpty(text)) return;
            int plainStart = 0;
            int i = 0;
            int len = text.Length;
            while (i < len)
            {
                if (text[i] == '`')
                {
                    int close = text.IndexOf('`', i + 1);
                    if (close > i + 1)
                    {
                        if (i > plainStart)
                        {
                            if (isBold) sb.Append("\\b ");
                            AppendRtfEscaped(sb, text.Substring(plainStart, i - plainStart));
                            if (isBold) sb.Append("\\b0 ");
                        }
                        if (isBold) sb.Append("\\b");
                        sb.Append("\\cf").Append(codeColorIdx).Append(' ');
                        AppendRtfEscaped(sb, text.Substring(i + 1, close - i - 1));
                        sb.Append("\\cf").Append(baseColorIdx);
                        if (isBold) sb.Append("\\b0");
                        sb.Append(' ');
                        i = close + 1;
                        plainStart = i;
                        continue;
                    }
                }
                i++;
            }
            if (plainStart < len)
            {
                if (isBold) sb.Append("\\b ");
                AppendRtfEscaped(sb, text.Substring(plainStart));
                if (isBold) sb.Append("\\b0 ");
            }
        }

        private static void AppendRtfInlineMarkdown(StringBuilder sb, string line, bool defaultBold, int baseColorIdx, int codeColorIdx)
        {
            if (string.IsNullOrEmpty(line)) return;
            int plainStart = 0;
            int i = 0;
            int len = line.Length;
            while (i < len)
            {
                if (line[i] == '*' && i + 1 < len && line[i + 1] == '*')
                {
                    int close = line.IndexOf("**", i + 2, StringComparison.Ordinal);
                    if (close > i + 2)
                    {
                        if (i > plainStart)
                        {
                            if (defaultBold) sb.Append("\\b ");
                            AppendRtfEscaped(sb, line.Substring(plainStart, i - plainStart));
                            if (defaultBold) sb.Append("\\b0 ");
                        }
                        string inner = line.Substring(i + 2, close - i - 2);
                        AppendRtfInlineCodeSegments(sb, inner, true, baseColorIdx, codeColorIdx);
                        i = close + 2;
                        plainStart = i;
                        continue;
                    }
                }
                else if (line[i] == '`')
                {
                    int close = line.IndexOf('`', i + 1);
                    if (close > i + 1)
                    {
                        if (i > plainStart)
                        {
                            if (defaultBold) sb.Append("\\b ");
                            AppendRtfEscaped(sb, line.Substring(plainStart, i - plainStart));
                            if (defaultBold) sb.Append("\\b0 ");
                        }
                        if (defaultBold) sb.Append("\\b");
                        sb.Append("\\cf").Append(codeColorIdx).Append(' ');
                        AppendRtfEscaped(sb, line.Substring(i + 1, close - i - 1));
                        sb.Append("\\cf").Append(baseColorIdx);
                        if (defaultBold) sb.Append("\\b0");
                        sb.Append(' ');
                        i = close + 1;
                        plainStart = i;
                        continue;
                    }
                }
                i++;
            }
            if (plainStart < len)
            {
                if (defaultBold) sb.Append("\\b ");
                AppendRtfEscaped(sb, line.Substring(plainStart));
                if (defaultBold) sb.Append("\\b0 ");
            }
        }

        private string BuildPlainRtf(string plainText)
        {
            string normalized = (plainText ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
            int fsHalfPt = Math.Max(16, (int)Math.Round((_bodyFont != null ? _bodyFont.SizeInPoints : 10f) * 2f));
            StringBuilder sb = new StringBuilder(Math.Max(192, normalized.Length * 3 + 128));
            sb.Append("{\\rtf1\\ansi\\ansicpg936\\deff0{\\fonttbl{\\f0\\fnil\\fcharset134 Microsoft YaHei UI;}}{\\colortbl;");
            AppendRtfColorEntry(sb, _palette.TextPrimary);
            sb.Append("}\\viewkind4\\uc1\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\cf1 ");
            AppendRtfEscaped(sb, normalized);
            sb.Append('}');
            return sb.ToString();
        }

        private string BuildMarkdownRtf(string markdown, bool dimmedPartial, string interruptedReason)
        {
            string text = markdown ?? "";
            int fsHalfPt = Math.Max(16, (int)Math.Round((_bodyFont != null ? _bodyFont.SizeInPoints : 10f) * 2f));
            float fontRatio = _translationFontScale / 100f;
            int indent1Twips = Math.Max(30, (int)Math.Round(60 * fontRatio));
            int hang1Twips = Math.Max(120, (int)Math.Round(180 * fontRatio));
            int indent2Twips = Math.Max(150, (int)Math.Round(270 * fontRatio));
            int hang2Twips = Math.Max(120, (int)Math.Round(180 * fontRatio));

            Color primaryColor = _palette.TextPrimary;
            Color codeColor = ResolveInlineCodeColor();
            Color mutedColor = _palette.TextMuted;
            Color dangerColor = _palette.DangerBg;

            int baseColorIdx = dimmedPartial ? 3 : 1;
            int codeColorIdx = dimmedPartial ? 3 : 2;
            const int bulletColorIdx = 3;

            StringBuilder sb = new StringBuilder(Math.Max(256, text.Length * 3 + 256));
            sb.Append("{\\rtf1\\ansi\\ansicpg936\\deff0{\\fonttbl{\\f0\\fnil\\fcharset134 Microsoft YaHei UI;}}{\\colortbl;");
            AppendRtfColorEntry(sb, primaryColor);
            AppendRtfColorEntry(sb, codeColor);
            AppendRtfColorEntry(sb, mutedColor);
            AppendRtfColorEntry(sb, dangerColor);
            sb.Append("}\\viewkind4\\uc1");

            if (text.Length > 0)
            {
                string normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
                string[] lines = normalized.Split('\n');
                bool prevNonEmptyNonBullet = false;
                bool prevWasHeading = false;

                for (int i = 0; i < lines.Length; i++)
                {
                    string rawLine = lines[i];
                    int wsIdx = 0;
                    int indentCols = 0;
                    while (wsIdx < rawLine.Length && (rawLine[wsIdx] == ' ' || rawLine[wsIdx] == '\t'))
                    {
                        indentCols += (rawLine[wsIdx] == '\t') ? 2 : 1;
                        wsIdx++;
                    }
                    string trimmedStart = wsIdx > 0 ? rawLine.Substring(wsIdx) : rawLine;
                    bool isEmptyLine = trimmedStart.Trim().Length == 0;

                    bool isBullet = false;
                    bool isSubBullet = false;
                    bool isHeading = false;
                    string content = rawLine;

                    if (!isEmptyLine)
                    {
                        if (trimmedStart.StartsWith("- ", StringComparison.Ordinal) ||
                            trimmedStart.StartsWith("* ", StringComparison.Ordinal))
                        {
                            isBullet = true;
                            isSubBullet = indentCols >= 2;
                            content = trimmedStart.Substring(2);
                        }
                        else
                        {
                            int hashCount = 0;
                            while (hashCount < trimmedStart.Length && hashCount < 6 && trimmedStart[hashCount] == '#')
                            {
                                hashCount++;
                            }
                            if (hashCount > 0 && hashCount < trimmedStart.Length && trimmedStart[hashCount] == ' ')
                            {
                                isHeading = true;
                                content = trimmedStart.Substring(hashCount + 1).TrimStart(' ');
                            }
                        }
                    }

                    if (i > 0)
                    {
                        if (isBullet && prevNonEmptyNonBullet && !prevWasHeading)
                        {
                            sb.Append("\\par\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\par");
                        }
                        else
                        {
                            sb.Append("\\par");
                        }
                    }

                    if (isBullet)
                    {
                        int leftTwips = isSubBullet ? (indent2Twips + hang2Twips) : (indent1Twips + hang1Twips);
                        int firstTwips = isSubBullet ? -hang2Twips : -hang1Twips;
                        sb.Append("\\pard\\li").Append(leftTwips).Append("\\fi").Append(firstTwips)
                          .Append("\\f0\\fs").Append(fsHalfPt).Append("\\cf").Append(bulletColorIdx).Append(' ');
                        AppendRtfEscaped(sb, isSubBullet ? "◦ " : "• ");
                        sb.Append("\\cf").Append(baseColorIdx).Append(' ');
                    }
                    else
                    {
                        sb.Append("\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\cf").Append(baseColorIdx).Append(' ');
                    }

                    if (!isEmptyLine)
                    {
                        AppendRtfInlineMarkdown(sb, content, isHeading, baseColorIdx, codeColorIdx);
                    }

                    prevNonEmptyNonBullet = !isEmptyLine && !isBullet;
                    prevWasHeading = isHeading;
                }
            }
            else
            {
                sb.Append("\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\cf").Append(baseColorIdx).Append(' ');
            }

            if (interruptedReason != null)
            {
                if (text.Length > 0)
                {
                    sb.Append("\\par\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\par");
                }
                sb.Append("\\pard\\li0\\fi0\\f0\\fs").Append(fsHalfPt).Append("\\cf4\\b ");
                AppendRtfEscaped(sb, "⚠ 已中断：");
                sb.Append("\\b0 ");
                string cleanReason = (string.IsNullOrWhiteSpace(interruptedReason) ? "请求失败" : interruptedReason)
                    .Replace("\r\n", "\n")
                    .Replace('\r', '\n');
                AppendRtfEscaped(sb, cleanReason);
            }

            sb.Append('}');
            return sb.ToString();
        }

        private void RenderMarkdownToOutputBox(string markdown, bool scrollToEnd, bool resetScrollToTop = false)
        {
            if (_outputBox == null || _outputBox.IsDisposed) return;
            string text = markdown ?? "";
            bool hasHandle = _outputBox.IsHandleCreated;
            NativeMethods.POINT savedScroll = new NativeMethods.POINT();
            int savedSelStart = 0;
            int savedSelLen = 0;
            if (hasHandle)
            {
                if (!scrollToEnd && !resetScrollToTop)
                {
                    NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_GETSCROLLPOS, IntPtr.Zero, ref savedScroll);
                    savedSelStart = _outputBox.SelectionStart;
                    savedSelLen = _outputBox.SelectionLength;
                }
                NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.WM_SETREDRAW, IntPtr.Zero, IntPtr.Zero);
            }

            try
            {
                if (text.Length == 0)
                {
                    _outputBox.Clear();
                }
                else
                {
                    try
                    {
                        _outputBox.Rtf = _mode == "extract_text"
                            ? BuildPlainRtf(text)
                            : BuildMarkdownRtf(text, false, null);
                    }
                    catch
                    {
                        _outputBox.Text = text;
                    }
                }

                if (scrollToEnd)
                {
                    _outputBox.SelectionStart = _outputBox.TextLength;
                    _outputBox.SelectionLength = 0;
                    _outputBox.ScrollToCaret();
                }
                else if (resetScrollToTop)
                {
                    _outputBox.SelectionStart = 0;
                    _outputBox.SelectionLength = 0;
                    _outputBox.ScrollToCaret();
                }
                else
                {
                    int maxLen = _outputBox.TextLength;
                    int clampedStart = HelperUtils.Clamp(savedSelStart, 0, maxLen);
                    int clampedLen = HelperUtils.Clamp(savedSelLen, 0, maxLen - clampedStart);
                    _outputBox.Select(clampedStart, clampedLen);
                    if (hasHandle)
                    {
                        NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_SETSCROLLPOS, IntPtr.Zero, ref savedScroll);
                    }
                }
            }
            finally
            {
                if (hasHandle)
                {
                    NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.WM_SETREDRAW, new IntPtr(1), IntPtr.Zero);
                    RedrawOutputBoxWithFrame();
                }
            }
        }

        internal static string StripMarkdownForSpeech(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            string normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
            string[] lines = normalized.Split('\n');
            StringBuilder sb = new StringBuilder(normalized.Length);
            for (int i = 0; i < lines.Length; i++)
            {
                string trimmedStart = lines[i].TrimStart(' ', '\t');
                int hCount = 0;
                while (hCount < trimmedStart.Length && hCount < 6 && trimmedStart[hCount] == '#') hCount++;
                if (hCount > 0 && hCount < trimmedStart.Length && trimmedStart[hCount] == ' ')
                {
                    trimmedStart = trimmedStart.Substring(hCount + 1).TrimStart(' ');
                }
                else if (trimmedStart.StartsWith("- ", StringComparison.Ordinal) ||
                         trimmedStart.StartsWith("* ", StringComparison.Ordinal) ||
                         trimmedStart.StartsWith("• ", StringComparison.Ordinal) ||
                         trimmedStart.StartsWith("◦ ", StringComparison.Ordinal))
                {
                    trimmedStart = trimmedStart.Substring(2);
                }

                string cleaned = trimmedStart.Replace("**", "").Replace("`", "");
                if (sb.Length > 0) sb.Append('\n');
                sb.Append(cleaned);
            }
            return sb.ToString().Trim();
        }

        public void BeginScreenshotPending(
            string tokenId,
            Rectangle anchorRect,
            string statusText,
            string engine,
            bool allowEngineSwitch,
            bool preserveDraggedPos = false,
            bool extractText = false)
        {
            CloseSpeakMenu();
            _cardDragging = false;
            string nextToken = tokenId ?? "";
            bool keepDraggedPos = Visible &&
                                  _cardUserMoved &&
                                  (preserveDraggedPos ||
                                   (!string.IsNullOrEmpty(nextToken) &&
                                    string.Equals(_tokenId, nextToken, StringComparison.Ordinal)));
            if (!keepDraggedPos)
            {
                _cardUserMoved = false;
            }
            _tokenId = nextToken;
            _mode = extractText ? "extract_text" : "translate";
            _isScreenshot = true;
            _screenshotEngine = string.IsNullOrEmpty(engine) ? "local_ocr" : engine;
            _allowEngineSwitch = allowEngineSwitch;
            _fallbackEngine = "";
            _sourceText = "";
            _latestTranslation = "";
            _canReplace = false;
            _isComplete = false;
            _isTruncated = false;
            _showingErrorText = false;
            _retryWatchdogTimer.Stop();
            _retryPending = false;
            _errorAction = "none";
            _lastErrorText = "";
            _mdRenderTimer.Stop();
            _mdRenderPending = false;
            _hasRenderedStreamChunk = false;
            _lastMdRenderTick = 0;
            _ttsActiveTarget = "";
            _ttsLoading = false;
            _ttsLoadingTimer.Stop();
            _langPickerPanel.Visible = false;

            _sourceLabel.Text = extractText ? "提取全文" : "🖼 截图翻译 →";
            _targetBtn.Visible = !extractText;
            _targetBtn.Enabled = false;
            _targetBtn.Text = "识别中…";
            _speakMenu.SetResultNoun(extractText ? "原文" : "译文");
            _speakMenu.SetSourceAvailable(false);

            _statusIsError = false;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.Text = string.IsNullOrEmpty(statusText) ? "识别中…" : statusText;
            _outputBox.Clear();
            _outputBox.SelectionIndent = 0;
            _outputBox.SelectionHangingIndent = 0;

            _replaceBtn.Visible = false;
            _replaceBtn.Enabled = false;
            _switchEngineBtn.Visible = false;
            _switchEngineBtn.Enabled = false;
            _switchEngineBtn.ResetHoverVisual();
            _copyBtn.Visible = false;
            _copyBtn.Enabled = false;
            _speakBtn.Visible = false;
            _speakBtn.Enabled = false;
            _errorActionBtn.Visible = false;
            _errorActionBtn.Enabled = false;
            _errorActionBtn.ResetHoverVisual();
            UpdatePinFloatingButton();

            Point anchorCenter = keepDraggedPos
                ? HelperUtils.RectCenter(Bounds)
                : HelperUtils.RectCenter(anchorRect);
            ApplyScale(_toolbarScale, _translationFontScale, anchorCenter);
            LayoutFooterButtons();
            Point pos = keepDraggedPos
                ? ClampDraggedLocation(Location, Size, anchorCenter)
                : ClampToMonitor(anchorRect, Size, false);
            ShowTopMostNoActivate(pos);
        }

        public void BeginTranslation(
            string tokenId,
            Rectangle anchorRect,
            string sourceLabel,
            string targetCode,
            string targetLabel,
            bool canReplace,
            string sourceText = "",
            string mode = "translate",
            bool isScreenshot = false,
            string screenshotEngine = "",
            bool allowEngineSwitch = false)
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
            _isScreenshot = isScreenshot;
            _screenshotEngine = screenshotEngine ?? "";
            _allowEngineSwitch = allowEngineSwitch;
            _fallbackEngine = "";
            _targetCode = targetCode ?? "zh-Hans";
            _sourceText = sourceText ?? "";
            _latestTranslation = "";
            _canReplace = canReplace;
            _isComplete = false;
            _isTruncated = false;
            _showingErrorText = false;
            _retryWatchdogTimer.Stop();
            _retryPending = false;
            _errorAction = "none";
            _lastErrorText = "";
            _mdRenderTimer.Stop();
            _mdRenderPending = false;
            _hasRenderedStreamChunk = false;
            _lastMdRenderTick = 0;
            _ttsActiveTarget = "";
            _ttsLoading = false;
            _ttsLoadingTimer.Stop();
            _langPickerPanel.Visible = false;

            bool isPromptOpt = !_isScreenshot && string.Equals(_mode, "optimize_prompt", StringComparison.Ordinal);
            bool isSummary = !_isScreenshot && string.Equals(_mode, "summary", StringComparison.Ordinal);
            bool isExplain = !_isScreenshot && string.Equals(_mode, "explain", StringComparison.Ordinal);
            _targetBtn.Visible = !isPromptOpt;
            _targetBtn.Enabled = !isPromptOpt;
            if (_isScreenshot)
            {
                _sourceLabel.Text = "🖼 截图翻译 →";
                _targetBtn.Text = (string.IsNullOrEmpty(targetLabel) ? _targetCode : targetLabel) + " ▾";
                _replaceBtn.Text = "替换原文";
                _speakMenu.SetResultNoun("译文");
                _speakMenu.SetSourceAvailable(!string.IsNullOrWhiteSpace(_sourceText));
            }
            else if (isPromptOpt)
            {
                _sourceLabel.Text = "✦ 提示词优化";
                _replaceBtn.Text = "替换提示词";
                _speakMenu.SetResultNoun("结果");
                _speakMenu.SetSourceAvailable(true);
            }
            else if (isExplain)
            {
                _sourceLabel.Text = "？ 解释 →";
                _targetBtn.Text = (string.IsNullOrEmpty(targetLabel) ? _targetCode : targetLabel) + " ▾";
                _replaceBtn.Text = "替换原文";
                _speakMenu.SetResultNoun("解释");
                _speakMenu.SetSourceAvailable(true);
            }
            else
            {
                _sourceLabel.Text = isSummary
                    ? "≡ 总结 →"
                    : ((string.IsNullOrEmpty(sourceLabel) ? "自动检测" : sourceLabel) + " →");
                _targetBtn.Text = (string.IsNullOrEmpty(targetLabel) ? _targetCode : targetLabel) + " ▾";
                _replaceBtn.Text = "替换原文";
                _speakMenu.SetResultNoun(isSummary ? "总结" : "译文");
                _speakMenu.SetSourceAvailable(true);
            }

            _statusIsError = false;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.Text = RunningStatusText();
            _outputBox.Clear();
            _outputBox.SelectionIndent = 0;
            _outputBox.SelectionHangingIndent = 0;

            _replaceBtn.Visible = _canReplace;
            _replaceBtn.Enabled = false;
            UpdateSwitchEngineButton(false);
            _copyBtn.Visible = true;
            _copyBtn.Enabled = false;
            _speakBtn.Visible = false;
            _speakBtn.Enabled = false;
            _errorActionBtn.Visible = false;
            _errorActionBtn.Enabled = false;
            _errorActionBtn.ResetHoverVisual();
            UpdatePinFloatingButton();

            Point anchorCenter = keepDraggedPos
                ? HelperUtils.RectCenter(Bounds)
                : HelperUtils.RectCenter(anchorRect);
            ApplyScale(_toolbarScale, _translationFontScale, anchorCenter);
            LayoutFooterButtons();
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
            _showingErrorText = false;
            _latestTranslation += delta;
            UpdatePinFloatingButton();
            _statusIsError = false;
            _statusLabel.ForeColor = _palette.TextMuted;
            _statusLabel.Text = RunningStatusText();
            if (!_copyBtn.Enabled && !string.IsNullOrWhiteSpace(_latestTranslation))
            {
                _copyBtn.Enabled = true;
            }

            uint now = unchecked((uint)Environment.TickCount);
            bool shouldRenderNow = !_hasRenderedStreamChunk ||
                                   unchecked(now - _lastMdRenderTick) >= 90u;
            if (shouldRenderNow)
            {
                _mdRenderTimer.Stop();
                _mdRenderPending = false;
                _hasRenderedStreamChunk = true;
                _lastMdRenderTick = now;
                RenderMarkdownToOutputBox(_latestTranslation, true, false);
            }
            else if (!_mdRenderPending)
            {
                _mdRenderPending = true;
                _mdRenderTimer.Interval = 90;
                _mdRenderTimer.Start();
            }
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
            _retryWatchdogTimer.Stop();
            _retryPending = false;
            _errorAction = "none";
            _lastErrorText = "";
            _errorActionBtn.Visible = false;
            _errorActionBtn.Enabled = false;
            _errorActionBtn.ResetHoverVisual();
            _pinFloatingBtn.Visible = false;
            _pinFloatingBtn.ResetHoverVisual();
            _mdRenderTimer.Stop();
            _mdRenderPending = false;
            _hasRenderedStreamChunk = true;
            _lastMdRenderTick = unchecked((uint)Environment.TickCount);
            _showingErrorText = false;
            _latestTranslation = fullText ?? _latestTranslation;
            _isComplete = true;
            _isTruncated = truncated;
            UpdatePinFloatingButton();
            RenderMarkdownToOutputBox(_latestTranslation, false, true);
            _statusIsError = truncated;
            _statusLabel.ForeColor = truncated ? _palette.DangerBg : _palette.TextMuted;
            _statusLabel.Text = truncated ? TruncatedStatusText() : "完成";
            _replaceBtn.Visible = _canReplace;
            _replaceBtn.Enabled = _canReplace && !truncated && !string.IsNullOrWhiteSpace(_latestTranslation);
            UpdateSwitchEngineButton(true);
            bool hasResult = !string.IsNullOrWhiteSpace(_latestTranslation);
            _copyBtn.Visible = true;
            _copyBtn.Enabled = hasResult;
            _speakBtn.Visible = hasResult;
            _speakBtn.Enabled = hasResult;
            LayoutFooterButtons();
            UpdateSpeakButton();
        }

        private void RenderErrorToOutputBox(string error, bool scrollToEnd = true)
        {
            if (_outputBox == null || _outputBox.IsDisposed) return;
            bool hasHandle = _outputBox.IsHandleCreated;
            NativeMethods.POINT savedScroll = new NativeMethods.POINT();
            int savedSelStart = 0;
            int savedSelLen = 0;
            if (hasHandle)
            {
                if (!scrollToEnd)
                {
                    NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_GETSCROLLPOS, IntPtr.Zero, ref savedScroll);
                    savedSelStart = _outputBox.SelectionStart;
                    savedSelLen = _outputBox.SelectionLength;
                }
                NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.WM_SETREDRAW, IntPtr.Zero, IntPtr.Zero);
            }
            try
            {
                if (!string.IsNullOrWhiteSpace(_latestTranslation))
                {
                    string reason = string.IsNullOrWhiteSpace(error) ? "请求失败" : error;
                    try
                    {
                        _outputBox.Rtf = BuildMarkdownRtf(_latestTranslation, true, reason);
                    }
                    catch
                    {
                        _outputBox.Text = _latestTranslation + "\r\n\r\n⚠ 已中断：" + reason;
                    }
                    if (scrollToEnd)
                    {
                        _outputBox.SelectionStart = _outputBox.TextLength;
                        _outputBox.SelectionLength = 0;
                        _outputBox.ScrollToCaret();
                    }
                    else
                    {
                        int maxLen = _outputBox.TextLength;
                        int clampedStart = HelperUtils.Clamp(savedSelStart, 0, maxLen);
                        int clampedLen = HelperUtils.Clamp(savedSelLen, 0, maxLen - clampedStart);
                        _outputBox.Select(clampedStart, clampedLen);
                        if (hasHandle)
                        {
                            NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.EM_SETSCROLLPOS, IntPtr.Zero, ref savedScroll);
                        }
                    }
                }
                else
                {
                    string msg = string.IsNullOrWhiteSpace(error) ? "翻译失败" : error;
                    try
                    {
                        _outputBox.Rtf = BuildPlainRtf(msg);
                    }
                    catch
                    {
                        _outputBox.Text = msg;
                    }
                    _outputBox.SelectionStart = 0;
                    _outputBox.SelectionLength = 0;
                }
            }
            finally
            {
                if (hasHandle)
                {
                    NativeMethods.SendMessage(_outputBox.Handle, NativeMethods.WM_SETREDRAW, new IntPtr(1), IntPtr.Zero);
                    RedrawOutputBoxWithFrame();
                }
            }
        }

        public void ShowError(
            string tokenId,
            string error,
            bool disableTargetPicker = false,
            string errorAction = "none",
            string fallbackEngine = "",
            string settingsTab = "translation")
        {
            if (!string.IsNullOrEmpty(tokenId) && !string.Equals(tokenId, _tokenId, StringComparison.Ordinal)) return;
            _retryWatchdogTimer.Stop();
            _retryPending = false;
            CloseSpeakMenu();
            _mdRenderTimer.Stop();
            _mdRenderPending = false;
            _isComplete = false;
            _isTruncated = false;
            _showingErrorText = true;
            _langPickerPanel.Visible = false;
            if (disableTargetPicker) _targetBtn.Enabled = false;

            _fallbackEngine = fallbackEngine ?? "";
            _errorSettingsTab = string.IsNullOrEmpty(settingsTab) ? "translation" : settingsTab;
            if (string.Equals(errorAction, "retry", StringComparison.Ordinal))
            {
                _errorAction = "retry";
            }
            else if (string.Equals(errorAction, "open_settings", StringComparison.Ordinal))
            {
                _errorAction = "open_settings";
            }
            else if (string.Equals(errorAction, "switch_engine", StringComparison.Ordinal) &&
                     !string.IsNullOrEmpty(_fallbackEngine))
            {
                _errorAction = "switch_engine";
            }
            else
            {
                _errorAction = "none";
            }

            _lastErrorText = error ?? "";
            bool hasPartial = !string.IsNullOrWhiteSpace(_latestTranslation);

            _statusIsError = true;
            _statusLabel.ForeColor = _palette.DangerBg;
            _statusLabel.Text = hasPartial ? "已中断" : "失败";
            RenderErrorToOutputBox(_lastErrorText);

            _replaceBtn.Enabled = false;
            _copyBtn.Visible = true;
            _copyBtn.Enabled = hasPartial;
            _speakBtn.Visible = false;
            _speakBtn.Enabled = false;

            if (string.Equals(_errorAction, "retry", StringComparison.Ordinal))
            {
                _errorActionBtn.Text = "↻ 重试";
                _errorActionBtn.Visible = true;
                _errorActionBtn.Enabled = true;
                _errorActionBtn.ResetHoverVisual();
                _errorActionBtn.BringToFront();
            }
            else if (string.Equals(_errorAction, "open_settings", StringComparison.Ordinal))
            {
                _errorActionBtn.Text = "⚙ 设置";
                _errorActionBtn.Visible = true;
                _errorActionBtn.Enabled = true;
                _errorActionBtn.ResetHoverVisual();
                _errorActionBtn.BringToFront();
            }
            else if (string.Equals(_errorAction, "switch_engine", StringComparison.Ordinal))
            {
                _errorActionBtn.Text = string.Equals(_fallbackEngine, "local_ocr", StringComparison.Ordinal)
                    ? "⚡ 用本地 OCR"
                    : "✦ 视觉重试";
                _errorActionBtn.Visible = true;
                _errorActionBtn.Enabled = true;
                _errorActionBtn.ResetHoverVisual();
                _errorActionBtn.BringToFront();
            }
            else
            {
                _errorActionBtn.Visible = false;
                _errorActionBtn.Enabled = false;
                _errorActionBtn.ResetHoverVisual();
            }

            if (_isScreenshot && _allowEngineSwitch && !string.Equals(_errorAction, "switch_engine", StringComparison.Ordinal))
            {
                UpdateSwitchEngineButton(true);
            }
            else
            {
                _switchEngineBtn.Visible = false;
                _switchEngineBtn.Enabled = false;
                _switchEngineBtn.ResetHoverVisual();
            }

            LayoutFooterButtons();
        }

        public void ShowReplaceError(string reason)
        {
            bool isExpired = string.Equals(reason, "token-expired", StringComparison.Ordinal);
            _statusIsError = true;
            _statusLabel.ForeColor = _palette.DangerBg;
            _statusLabel.Text = isExpired
                ? "替换失败: 选区已超过120秒有效期，请复制译文"
                : ("替换失败: " + (reason ?? "窗口焦点已变化"));
            _replaceBtn.Enabled = !isExpired && _canReplace && _isComplete && !_isTruncated && !string.IsNullOrWhiteSpace(_latestTranslation);
        }

        public void ClearVolatileSourceAndHide()
        {
            _retryWatchdogTimer.Stop();
            _retryPending = false;
            _isComplete = false;
            _isTruncated = false;
            _errorAction = "none";
            _errorSettingsTab = "translation";
            _fallbackEngine = "";
            _isScreenshot = false;
            _screenshotEngine = "";
            _allowEngineSwitch = false;
            _lastErrorText = "";
            _errorActionBtn.Visible = false;
            _errorActionBtn.Enabled = false;
            _errorActionBtn.ResetHoverVisual();
            _pinFloatingBtn.Visible = false;
            _pinFloatingBtn.ResetHoverVisual();
            _switchEngineBtn.Visible = false;
            _switchEngineBtn.Enabled = false;
            _switchEngineBtn.ResetHoverVisual();
            _copyBtn.Visible = true;
            _speakMenu.SetSourceAvailable(true);
            CloseSpeakMenu();
            _mdRenderTimer.Stop();
            _mdRenderPending = false;
            _showingErrorText = false;
            _cardDragging = false;
            _cardUserMoved = false;
            _sourceText = "";
            _latestTranslation = "";
            _ttsActiveTarget = "";
            _ttsLoading = false;
            _ttsLoadingTimer.Stop();
            if (Visible) Hide();
        }

        private void UpdatePinFloatingButton()
        {
            bool hide = string.Equals(_tokenId, "preview", StringComparison.Ordinal) ||
                        (_isScreenshot && string.IsNullOrEmpty(_sourceText) && string.IsNullOrEmpty(_latestTranslation));
            bool nextVisible = !hide;
            if (_pinFloatingBtn.Visible != nextVisible)
            {
                _pinFloatingBtn.Visible = nextVisible;
                if (!nextVisible)
                {
                    _pinFloatingBtn.ResetHoverVisual();
                }
                float dpiScale = _appliedDpiScale > 0f ? _appliedDpiScale : GetDpiScale();
                float s = dpiScale * (_toolbarScale / 100f);
                int statusX = _targetBtn.Visible
                    ? (_targetBtn.Right + (int)Math.Round(6 * s))
                    : (_sourceLabel.Right + (int)Math.Round(6 * s));
                AdjustStatusLabelBounds(statusX, _closeBtn.Top, _closeBtn.Height, s);
            }
        }

        private void AdjustStatusLabelBounds(int statusX, int hdrY, int ctrlH, float s)
        {
            int rightLimit = _pinFloatingBtn.Visible ? _pinFloatingBtn.Left : _closeBtn.Left;
            _statusLabel.Bounds = new Rectangle(statusX, hdrY, Math.Max(30, rightLimit - statusX - (int)Math.Round(6 * s)), ctrlH);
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
            string text = isSource ? _sourceText : StripMarkdownForSpeech(_latestTranslation);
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
            if (IsDisposed || Disposing || _langPickerPanel == null || _langPickerPanel.IsDisposed) return;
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
                    UpdateSwitchEngineButton(false);
                    Action<string, string> hnd = RetranslateRequested;
                    if (hnd != null) hnd(_tokenId, chosenCode);
                    if (IsHandleCreated && !IsDisposed)
                    {
                        BeginInvoke(new Action(RebuildLangPicker));
                    }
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
                HelperUtils.SafeDispose(_mdRenderTimer);
                HelperUtils.SafeDispose(_retryWatchdogTimer);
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

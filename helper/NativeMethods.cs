using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;

namespace SelectionHelper
{
    internal static class NativeMethods
    {
        public const int WH_MOUSE_LL = 14;
        public const int WH_KEYBOARD_LL = 13;

        public const int WM_LBUTTONDOWN = 0x0201;
        public const int WM_LBUTTONUP = 0x0202;
        public const int WM_RBUTTONDOWN = 0x0204;
        public const int WM_RBUTTONUP = 0x0205;
        public const int WM_MBUTTONDOWN = 0x0207;
        public const int WM_MOUSEWHEEL = 0x020A;
        public const int WM_MOUSEHWHEEL = 0x020E;
        public const int WM_KEYDOWN = 0x0100;
        public const int WM_KEYUP = 0x0101;
        public const int WM_SYSKEYDOWN = 0x0104;
        public const int WM_SYSKEYUP = 0x0105;

        public const uint LLKHF_LOWER_IL_INJECTED = 0x00000002;
        public const uint LLKHF_INJECTED = 0x00000010;
        public const uint LLKHF_UP = 0x00000080;

        public const int WM_MOUSEACTIVATE = 0x0021;
        public const int MA_NOACTIVATE = 3;
        public const int WM_NCHITTEST = 0x0084;
        public const int HTCLIENT = 1;
        public const int HTSYSMENU = 3;
        public const int HTHSCROLL = 6;
        public const int HTVSCROLL = 7;
        public const int HTMINBUTTON = 8;
        public const int HTMAXBUTTON = 9;
        public const int HTLEFT = 10;
        public const int HTBOTTOMRIGHT = 17;
        public const int HTCLOSE = 20;

        public const int EM_GETSEL = 0x00B0;
        public const int WM_GETTEXT = 0x000D;
        public const int WM_GETTEXTLENGTH = 0x000E;

        public const int GWL_STYLE = -16;
        public const int GWL_EXSTYLE = -20;
        public const int ES_PASSWORD = 0x0020;
        public const int ES_READONLY = 0x0800;

        public const int WS_EX_TOPMOST = 0x00000008;
        public const int WS_EX_TRANSPARENT = 0x00000020;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
        public const int WS_EX_LAYERED = 0x00080000;
        public const int WS_EX_NOACTIVATE = 0x08000000;

        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const int SW_RESTORE = 9;
        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

        public const int SM_CXDOUBLECLK = 36;
        public const int SM_CYDOUBLECLK = 37;
        public const int SM_XVIRTUALSCREEN = 76;
        public const int SM_YVIRTUALSCREEN = 77;
        public const int SM_CXVIRTUALSCREEN = 78;
        public const int SM_CYVIRTUALSCREEN = 79;

        public const int IDC_IBEAM = 32513;
        public const int CURSOR_SHOWING = 0x00000001;

        public const uint SMTO_ABORTIFHUNG = 0x0002;

        public const int VK_RETURN = 0x0D;
        public const int VK_SHIFT = 0x10;
        public const int VK_CONTROL = 0x11;
        public const int VK_MENU = 0x12;
        public const int VK_CAPITAL = 0x14;
        public const int VK_ESCAPE = 0x1B;
        public const int VK_0 = 0x30;
        public const int VK_LWIN = 0x5B;
        public const int VK_RWIN = 0x5C;
        public const int VK_NUMPAD0 = 0x60;
        public const int VK_ADD = 0x6B;
        public const int VK_SUBTRACT = 0x6D;
        public const int VK_NUMLOCK = 0x90;
        public const int VK_SCROLL = 0x91;
        public const int VK_LSHIFT = 0xA0;
        public const int VK_RSHIFT = 0xA1;
        public const int VK_LCONTROL = 0xA2;
        public const int VK_RCONTROL = 0xA3;
        public const int VK_LMENU = 0xA4;
        public const int VK_RMENU = 0xA5;
        public const int VK_OEM_PLUS = 0xBB;
        public const int VK_OEM_MINUS = 0xBD;
        public const ushort VK_A = 0x41;
        public const ushort VK_C = 0x43;
        public const ushort VK_V = 0x56;

        public const uint INPUT_MOUSE = 0;
        public const uint INPUT_KEYBOARD = 1;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;
        public const int WHEEL_DELTA = 120;

        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        public const int DWMWA_CLOAKED = 14;
        public const int RGN_DIFF = 4;
        public const int SRCCOPY = 0x00CC0020;
        public const int WM_DPICHANGED = 0x02E0;
        public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        public const uint CF_UNICODETEXT = 13;
        public const uint GMEM_MOVEABLE = 0x0002;
        public const uint GMEM_ZEROINIT = 0x0040;
        public const uint GHND = GMEM_MOVEABLE | GMEM_ZEROINIT;

        public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        public const int DWMWA_BORDER_COLOR = 34;
        public const int DWMWCP_ROUND = 2;
        public const int CS_DROPSHADOW = 0x00020000;
        public const uint WM_SETREDRAW = 0x000B;
        public const uint EM_GETSCROLLPOS = 0x04DD;
        public const uint EM_SETSCROLLPOS = 0x04DE;
        public const uint RDW_INVALIDATE = 0x0001;
        public const uint RDW_ERASE = 0x0004;
        public const uint RDW_ALLCHILDREN = 0x0080;
        public const uint RDW_FRAME = 0x0400;

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, ref POINT lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool RedrawWindow(IntPtr hWnd, IntPtr lprcUpdate, IntPtr hrgnUpdate, uint flags);

        [StructLayout(LayoutKind.Sequential)]
        public struct MARGINS
        {
            public int cxLeftWidth;
            public int cxRightWidth;
            public int cyTopHeight;
            public int cyBottomHeight;
        }

        public const uint GUI_CARETBLINKING = 0x00000001;

        public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        public delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct CURSORINFO
        {
            public int cbSize;
            public int flags;
            public IntPtr hCursor;
            public POINT ptScreenPos;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct GUITHREADINFO
        {
            public int cbSize;
            public uint flags;
            public IntPtr hwndActive;
            public IntPtr hwndFocus;
            public IntPtr hwndCapture;
            public IntPtr hwndMenuOwner;
            public IntPtr hwndMoveSize;
            public IntPtr hwndCaret;
            public RECT rcCaret;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public uint type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)]
            public MOUSEINPUT mi;
            [FieldOffset(0)]
            public KEYBDINPUT ki;
            [FieldOffset(0)]
            public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        public static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        public static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern IntPtr WindowFromPoint(POINT point);

        [DllImport("user32.dll")]
        public static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

        public const uint GA_ROOT = 2;

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        public static extern uint GetDoubleClickTime();

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetCursorInfo(ref CURSORINFO pci);

        [DllImport("user32.dll")]
        public static extern IntPtr LoadCursor(IntPtr hInstance, int lpCursorName);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeout(
            IntPtr hWnd,
            uint Msg,
            IntPtr wParam,
            IntPtr lParam,
            uint fuFlags,
            uint uTimeout,
            out IntPtr lpdwResult);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeout(
            IntPtr hWnd,
            uint Msg,
            IntPtr wParam,
            StringBuilder lParam,
            uint fuFlags,
            uint uTimeout,
            out IntPtr lpdwResult);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeout(
            IntPtr hWnd,
            uint Msg,
            out int wParam,
            out int lParam,
            uint fuFlags,
            uint uTimeout,
            out IntPtr lpdwResult);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

        public static long GetWindowStyle(IntPtr hWnd)
        {
            if (IntPtr.Size == 8)
                return GetWindowLongPtr64(hWnd, GWL_STYLE).ToInt64();
            return GetWindowLong32(hWnd, GWL_STYLE);
        }

        public static long GetWindowExStyle(IntPtr hWnd)
        {
            if (IntPtr.Size == 8)
                return GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64();
            return GetWindowLong32(hWnd, GWL_EXSTYLE);
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint pcrKey, out byte pbAlpha, out uint pdwFlags);

        public static bool IsClickThroughOrInvisibleOverlay(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero) return false;
            long ex = GetWindowExStyle(hWnd);
            bool isLayered = (ex & WS_EX_LAYERED) != 0;
            bool isTransparent = (ex & WS_EX_TRANSPARENT) != 0;
            // Standard Windows click-through transparent overlay (e.g. HUDs, cursor overlays, frameless pass-through shells).
            if (isLayered && isTransparent) return true;
            if (isLayered)
            {
                uint crKey;
                byte alpha;
                uint flags;
                if (GetLayeredWindowAttributes(hWnd, out crKey, out alpha, out flags))
                {
                    // LWA_ALPHA = 0x2
                    if ((flags & 0x2) != 0 && alpha == 0) return true;
                }
            }
            return false;
        }

        [DllImport("user32.dll")]
        public static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        public static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool OpenClipboard(IntPtr hWndNewOwner);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool CloseClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr GetClipboardData(uint uFormat);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint EnumClipboardFormats(uint format);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint RegisterClipboardFormat(string lpszFormat);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern UIntPtr GlobalSize(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalFree(IntPtr hMem);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, uint nLength, out uint lpnLengthNeeded);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiFlag);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref MARGINS pMarInset);

        [DllImport("dwmapi.dll")]
        public static extern int DwmFlush();

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, [MarshalAs(UnmanagedType.Bool)] bool fAttach);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

        public static void ExcludeFromCapture(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
            }
            catch
            {
                // Older Windows versions prior to 10 2004 ignore WDA_EXCLUDEFROMCAPTURE.
            }
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        public static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateRectRgn(int nLeftRect, int nTopRect, int nRightRect, int nBottomRect);

        [DllImport("gdi32.dll")]
        public static extern int CombineRgn(IntPtr hrgnDest, IntPtr hrgnSrc1, IntPtr hrgnSrc2, int fnCombineMode);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DeleteObject(IntPtr hObject);

        [DllImport("user32.dll")]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);

        [DllImport("gdi32.dll")]
        public static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, int dwRop);

        [DllImport("shell32.dll")]
        private static extern int SHGetKnownFolderPath(ref Guid rfid, uint dwFlags, IntPtr hToken, out IntPtr ppszPath);

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);

        [DllImport("shcore.dll")]
        private static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

        private static readonly Guid FOLDERID_Pictures = new Guid("33E28130-4E1E-4676-835A-98395C3BC3BB");

        public static string GetPicturesFolderPath()
        {
            IntPtr pPath = IntPtr.Zero;
            try
            {
                Guid id = FOLDERID_Pictures;
                if (SHGetKnownFolderPath(ref id, 0, IntPtr.Zero, out pPath) == 0 && pPath != IntPtr.Zero)
                {
                    string path = Marshal.PtrToStringUni(pPath);
                    if (!string.IsNullOrWhiteSpace(path)) return path;
                }
            }
            catch
            {
            }
            finally
            {
                if (pPath != IntPtr.Zero) Marshal.FreeCoTaskMem(pPath);
            }
            try
            {
                string fallback = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
                if (!string.IsNullOrWhiteSpace(fallback)) return fallback;
            }
            catch
            {
            }
            return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Pictures");
        }

        public static Rectangle GetVirtualScreenBounds()
        {
            int x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            int h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if (w <= 0 || h <= 0)
            {
                return System.Windows.Forms.SystemInformation.VirtualScreen;
            }
            return new Rectangle(x, y, w, h);
        }

        public static float GetMonitorDpiScaleAt(Point pt)
        {
            try
            {
                POINT npt = new POINT { X = pt.X, Y = pt.Y };
                IntPtr mon = MonitorFromPoint(npt, 2); // MONITOR_DEFAULTTONEAREST
                if (mon != IntPtr.Zero)
                {
                    uint dx, dy;
                    if (GetDpiForMonitor(mon, 0, out dx, out dy) == 0 && dx >= 72 && dx <= 480)
                    {
                        return dx / 96f;
                    }
                }
            }
            catch
            {
            }
            return 1f;
        }

        public static bool IsWindowCloaked(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            try
            {
                int cloaked = 0;
                if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0)
                {
                    return cloaked != 0;
                }
            }
            catch
            {
            }
            return false;
        }

        public static bool TryGetVisibleWindowBounds(IntPtr hwnd, out Rectangle rect)
        {
            rect = Rectangle.Empty;
            if (hwnd == IntPtr.Zero) return false;
            try
            {
                RECT r;
                if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) == 0)
                {
                    if (r.Right > r.Left && r.Bottom > r.Top)
                    {
                        rect = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
                        return true;
                    }
                }
            }
            catch
            {
            }
            return TryGetWindowRect(hwnd, out rect);
        }

        public static bool TryGetClientScreenBounds(IntPtr hwnd, out Rectangle rect)
        {
            rect = Rectangle.Empty;
            if (hwnd == IntPtr.Zero) return false;
            RECT cr;
            if (!GetClientRect(hwnd, out cr)) return false;
            int w = cr.Right - cr.Left;
            int h = cr.Bottom - cr.Top;
            if (w <= 0 || h <= 0) return false;
            POINT origin = new POINT { X = cr.Left, Y = cr.Top };
            if (!ClientToScreen(hwnd, ref origin)) return false;
            rect = new Rectangle(origin.X, origin.Y, w, h);
            return true;
        }

        public static Bitmap CaptureScreenRegion(Rectangle physicalRect)
        {
            if (physicalRect.Width <= 0 || physicalRect.Height <= 0) return null;
            IntPtr screenDc = GetDC(IntPtr.Zero);
            if (screenDc == IntPtr.Zero) return null;
            IntPtr memDc = IntPtr.Zero;
            IntPtr hBmp = IntPtr.Zero;
            IntPtr hOld = IntPtr.Zero;
            try
            {
                memDc = CreateCompatibleDC(screenDc);
                if (memDc == IntPtr.Zero) return null;
                hBmp = CreateCompatibleBitmap(screenDc, physicalRect.Width, physicalRect.Height);
                if (hBmp == IntPtr.Zero) return null;
                hOld = SelectObject(memDc, hBmp);
                if (!BitBlt(memDc, 0, 0, physicalRect.Width, physicalRect.Height, screenDc, physicalRect.X, physicalRect.Y, SRCCOPY))
                {
                    return null;
                }
                // Deselect HBITMAP from memory DC before Image.FromHbitmap reads it (per GDI specification).
                SelectObject(memDc, hOld);
                hOld = IntPtr.Zero;

                Bitmap raw = Image.FromHbitmap(hBmp);
                try
                {
                    // Copy to 32bppArgb using SourceCopy (skipping alpha-blend) so LockBits/PNG encoding stay uniform and fast.
                    Bitmap clone = new Bitmap(physicalRect.Width, physicalRect.Height, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(clone))
                    {
                        g.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
                        g.DrawImageUnscaled(raw, 0, 0);
                    }
                    return clone;
                }
                finally
                {
                    raw.Dispose();
                }
            }
            catch
            {
                return null;
            }
            finally
            {
                if (hOld != IntPtr.Zero && memDc != IntPtr.Zero) SelectObject(memDc, hOld);
                if (hBmp != IntPtr.Zero) DeleteObject(hBmp);
                if (memDc != IntPtr.Zero) DeleteDC(memDc);
                ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        public static void SendMouseWheel(int delta)
        {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].U.mi.dwFlags = MOUSEEVENTF_WHEEL;
            inputs[0].U.mi.mouseData = unchecked((uint)delta);
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void SuppressAltMenuActivation()
        {
            // Send an unassigned virtual key down/up while Alt is held so releasing Alt does not focus the active window's menu bar.
            INPUT[] inputs = new INPUT[2];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].U.ki.wVk = 0xE8;
            inputs[0].U.ki.dwFlags = 0;
            inputs[0].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;
            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].U.ki.wVk = 0xE8;
            inputs[1].U.ki.dwFlags = KEYEVENTF_KEYUP;
            inputs[1].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;
            SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void FocusWindowRobust(IntPtr targetHwnd, bool? topmost)
        {
            if (targetHwnd == IntPtr.Zero || !IsWindow(targetHwnd)) return;

            if (IsIconic(targetHwnd))
            {
                ShowWindow(targetHwnd, SW_RESTORE);
            }

            if (topmost.HasValue)
            {
                if (topmost.Value)
                {
                    SetWindowPos(
                        targetHwnd,
                        HWND_TOPMOST,
                        0, 0, 0, 0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                }
                else
                {
                    // Lift targetHwnd cleanly above the current foreground window without leaving
                    // WS_EX_TOPMOST set: TOPMOST -> NOTOPMOST places it at #1 of the normal Z-order
                    // band so any other window clicked afterward covers it normally.
                    SetWindowPos(
                        targetHwnd,
                        HWND_TOPMOST,
                        0, 0, 0, 0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                    SetWindowPos(
                        targetHwnd,
                        HWND_NOTOPMOST,
                        0, 0, 0, 0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                }
            }

            IntPtr fgHwnd = GetForegroundWindow();
            uint dummyPid;
            uint fgThread = fgHwnd != IntPtr.Zero ? GetWindowThreadProcessId(fgHwnd, out dummyPid) : 0;
            uint targetThread = GetWindowThreadProcessId(targetHwnd, out dummyPid);
            uint curThread = GetCurrentThreadId();

            bool attachedFg = false;
            bool attachedTarget = false;
            try
            {
                if (fgThread != 0 && fgThread != curThread)
                {
                    attachedFg = AttachThreadInput(curThread, fgThread, true);
                }
                if (targetThread != 0 && targetThread != curThread && targetThread != fgThread)
                {
                    attachedTarget = AttachThreadInput(curThread, targetThread, true);
                }

                SuppressAltMenuActivation();
                BringWindowToTop(targetHwnd);
                SetForegroundWindow(targetHwnd);
            }
            finally
            {
                if (attachedTarget)
                {
                    AttachThreadInput(curThread, targetThread, false);
                }
                if (attachedFg)
                {
                    AttachThreadInput(curThread, fgThread, false);
                }
            }
        }

        public static void FlushCompositorFrame()
        {
            try
            {
                DwmFlush();
                DwmFlush();
            }
            catch
            {
                System.Threading.Thread.Sleep(35);
            }
        }

        public static void EnablePerMonitorDpiAwareness()
        {
            try
            {
                if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        public static void ApplyRoundedCorners(IntPtr hwnd, Color borderColor)
        {
            try
            {
                int pref = DWMWCP_ROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
            }
            catch
            {
                // Pre-Windows 11 ignores DWMWA_WINDOW_CORNER_PREFERENCE.
            }

            if (!borderColor.IsEmpty)
            {
                try
                {
                    int colorRef = borderColor.R | (borderColor.G << 8) | (borderColor.B << 16);
                    DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref colorRef, sizeof(int));
                }
                catch
                {
                }
            }

            try
            {
                // A 1px DWM margin activates authentic soft multi-layer Windows 11 elevation shadows on borderless overlays.
                MARGINS m = new MARGINS { cxLeftWidth = 0, cxRightWidth = 0, cyTopHeight = 0, cyBottomHeight = 1 };
                DwmExtendFrameIntoClientArea(hwnd, ref m);
            }
            catch
            {
            }
        }

        public static bool IsIBeamCursor()
        {
            try
            {
                CURSORINFO ci = new CURSORINFO();
                ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
                if (!GetCursorInfo(ref ci)) return false;
                if ((ci.flags & CURSOR_SHOWING) == 0) return false;
                IntPtr ibeam = LoadCursor(IntPtr.Zero, IDC_IBEAM);
                return ci.hCursor == ibeam;
            }
            catch
            {
                return false;
            }
        }

        public static bool IsWorkstationLocked()
        {
            // DESKTOP_SWITCHDESKTOP = 0x0100, UOI_NAME = 2
            IntPtr hDesk = OpenInputDesktop(0, false, 0x0001 | 0x0100);
            if (hDesk == IntPtr.Zero)
            {
                return true;
            }
            try
            {
                StringBuilder sb = new StringBuilder(128);
                uint needed = 0;
                if (GetUserObjectInformation(hDesk, 2, sb, 256, out needed))
                {
                    string name = sb.ToString();
                    return !string.Equals(name, "Default", StringComparison.OrdinalIgnoreCase);
                }
                return false;
            }
            finally
            {
                CloseDesktop(hDesk);
            }
        }

        public static string GetWindowClassName(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return "";
            StringBuilder sb = new StringBuilder(256);
            int len = GetClassName(hwnd, sb, sb.Capacity);
            return len > 0 ? sb.ToString() : "";
        }

        public static string GetProcessNameFromPid(uint pid)
        {
            if (pid == 0) return "";
            try
            {
                using (Process p = Process.GetProcessById((int)pid))
                {
                    return (p.ProcessName ?? "").ToLowerInvariant();
                }
            }
            catch
            {
                return "";
            }
        }

        public static string GetProcessNameForWindow(IntPtr hwnd)
        {
            uint pid;
            return GetProcessNameForWindow(hwnd, out pid);
        }

        public static string GetProcessNameForWindow(IntPtr hwnd, out uint pid)
        {
            pid = 0;
            if (hwnd == IntPtr.Zero) return "";
            GetWindowThreadProcessId(hwnd, out pid);
            return GetProcessNameFromPid(pid);
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        public static bool TryGetWindowRect(IntPtr hWnd, out Rectangle rect)
        {
            rect = Rectangle.Empty;
            if (hWnd == IntPtr.Zero) return false;
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return false;
            rect = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            return true;
        }

        public static bool IsExplicitNonTextChromeHit(int hit)
        {
            if (hit == HTSYSMENU || hit == HTHSCROLL || hit == HTVSCROLL ||
                hit == HTMINBUTTON || hit == HTMAXBUTTON || hit == HTCLOSE)
            {
                return true;
            }
            return hit >= HTLEFT && hit <= HTBOTTOMRIGHT;
        }

        public static int HitTestClient(IntPtr hwnd, int x, int y)
        {
            if (hwnd == IntPtr.Zero) return 0;
            IntPtr lParam = new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
            IntPtr res;
            IntPtr ok = SendMessageTimeout(hwnd, WM_NCHITTEST, IntPtr.Zero, lParam, SMTO_ABORTIFHUNG, 60, out res);
            if (ok == IntPtr.Zero) return HTCLIENT;
            return res.ToInt32();
        }

        public static bool IsKeyDown(int vk)
        {
            return (GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        public static bool IsPhysicalCtrlDown()
        {
            return IsKeyDown(VK_LCONTROL) || IsKeyDown(VK_RCONTROL);
        }

        public static bool IsPhysicalAltDown()
        {
            return IsKeyDown(VK_LMENU) || IsKeyDown(VK_RMENU);
        }

        public static bool IsPhysicalShiftDown()
        {
            return IsKeyDown(VK_LSHIFT) || IsKeyDown(VK_RSHIFT);
        }

        public static bool IsPhysicalWinDown()
        {
            return IsKeyDown(VK_LWIN) || IsKeyDown(VK_RWIN);
        }

        public static bool IsModifierVk(uint vk)
        {
            switch (vk)
            {
                case VK_SHIFT:
                case VK_LSHIFT:
                case VK_RSHIFT:
                case VK_CONTROL:
                case VK_LCONTROL:
                case VK_RCONTROL:
                case VK_MENU:
                case VK_LMENU:
                case VK_RMENU:
                case VK_LWIN:
                case VK_RWIN:
                case VK_CAPITAL:
                case VK_NUMLOCK:
                case VK_SCROLL:
                    return true;
                default:
                    return false;
            }
        }

        public static bool IsIgnorableNonTypingVk(uint vk)
        {
            if (IsModifierVk(vk)) return true;
            if (vk == 0 || vk == 0xFF || vk == 0xE5 || vk == 0x13 || vk == 0x2C) return true;
            if (vk >= 0x15 && vk <= 0x1A) return true; // IME mode keys
            if (vk >= 0xAD && vk <= 0xB3) return true; // Volume / media keys
            return false;
        }

        public static readonly IntPtr HelperSyntheticExtraInfo = new IntPtr(0x5341484B);

        public static void SendCtrlShortcut(ushort vkKey)
        {
            // Release any held modifiers briefly? Better: wait for physical modifiers to be up before calling.
            INPUT[] inputs = new INPUT[4];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].U.ki.wVk = VK_LCONTROL;
            inputs[0].U.ki.dwFlags = 0;
            inputs[0].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;

            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].U.ki.wVk = vkKey;
            inputs[1].U.ki.dwFlags = 0;
            inputs[1].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;

            inputs[2].type = INPUT_KEYBOARD;
            inputs[2].U.ki.wVk = vkKey;
            inputs[2].U.ki.dwFlags = KEYEVENTF_KEYUP;
            inputs[2].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;

            inputs[3].type = INPUT_KEYBOARD;
            inputs[3].U.ki.wVk = VK_LCONTROL;
            inputs[3].U.ki.dwFlags = KEYEVENTF_KEYUP;
            inputs[3].U.ki.dwExtraInfo = HelperSyntheticExtraInfo;

            SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}

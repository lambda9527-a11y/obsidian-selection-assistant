using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace SelectionHelper
{
    internal static class HelperUtils
    {
        public static int Clamp(int value, int min, int max)
        {
            if (value > max) value = max;
            if (value < min) value = min;
            return value;
        }

        public static float Clamp(float value, float min, float max)
        {
            if (value > max) value = max;
            if (value < min) value = min;
            return value;
        }

        public static Point RectCenter(Rectangle rect)
        {
            return new Point(rect.Left + rect.Width / 2, rect.Top + rect.Height / 2);
        }

        public static void SafeDispose(IDisposable obj)
        {
            if (obj != null)
            {
                try { obj.Dispose(); } catch { }
            }
        }

        public static void SafeDispose<T>(ref T obj) where T : class, IDisposable
        {
            T target = obj;
            obj = null;
            if (target != null)
            {
                try { target.Dispose(); } catch { }
            }
        }

        public static void ForceHandleCreated(Control c)
        {
            if (c == null || c.IsDisposed) return;
            IntPtr h = c.Handle;
            if (h == IntPtr.Zero) return;
        }

        public static bool ContainsChineseDominant(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            int cjk = 0;
            int latin = 0;
            for (int i = 0; i < text.Length && i < 300; i++)
            {
                char ch = text[i];
                if (ch >= 0x4E00 && ch <= 0x9FFF) cjk++;
                else if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) latin++;
            }
            return cjk > 0 && cjk * 2 >= latin;
        }

        public static bool IsObsidianProcess(uint pid, uint obsidianPid, string procName)
        {
            return (obsidianPid > 0 && pid == obsidianPid) ||
                   string.Equals(procName, "obsidian", StringComparison.OrdinalIgnoreCase);
        }

        public static T RunOnMtaWithTimeout<T>(Func<T> work, int timeoutMs, out bool timedOut)
        {
            T data = default(T);
            ManualResetEventSlim done = new ManualResetEventSlim(false);
            int refCount = 0;

            Thread worker = new Thread(delegate()
            {
                try
                {
                    data = work();
                }
                catch
                {
                }
                finally
                {
                    try { done.Set(); } catch { }
                    if (Interlocked.Increment(ref refCount) == 2)
                    {
                        SafeDispose(done);
                    }
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();

            bool finished = done.Wait(timeoutMs);
            timedOut = !finished;
            T result = finished ? data : default(T);
            if (Interlocked.Increment(ref refCount) == 2)
            {
                SafeDispose(done);
            }
            return result;
        }

        public static string GetString(Dictionary<string, object> d, string key, string fallback)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null) return Convert.ToString(v);
            return fallback;
        }

        public static bool GetBool(Dictionary<string, object> d, string key, bool fallback)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                if (v is bool) return (bool)v;
                bool parsed;
                if (bool.TryParse(Convert.ToString(v), out parsed)) return parsed;
            }
            return fallback;
        }

        public static int GetInt(Dictionary<string, object> d, string key, int fallback)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                int parsed;
                if (int.TryParse(Convert.ToString(v), out parsed)) return parsed;
            }
            return fallback;
        }

        public static List<string> GetStringList(object obj)
        {
            if (obj == null || obj is string) return null;
            IEnumerable seq = obj as IEnumerable;
            if (seq == null) return null;
            List<string> list = new List<string>();
            foreach (object item in seq)
            {
                if (item != null) list.Add(Convert.ToString(item));
            }
            return list;
        }
    }
}

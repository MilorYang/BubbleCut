using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("泡幕 BubbleCut")]
[assembly: AssemblyProduct("泡幕 BubbleCut")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyInformationalVersion("1.1")]
[assembly: AssemblyFileVersion("1.1.0.0")]

static class Launcher
{
    const string Name = "泡幕 BubbleCut";
    const string Signature = "\"app\":\"bubblecut\",\"version\":\"1.1.0\"";

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        int port;
        if (!int.TryParse(Environment.GetEnvironmentVariable("CHAT_PORT"), out port) || port < 1 || port > 65535) port = 3211;
        string url = "http://127.0.0.1:" + port;
        bool showBrowser = Array.IndexOf(args, "--no-browser") < 0;
        bool owns;
        using (var mutex = new Mutex(true, @"Local\BubbleCut-" + port, out owns))
        {
            try
            {
                if (!owns)
                {
                    if (!WaitForServer(url, null)) throw new InvalidOperationException("本地服务尚未就绪。");
                    if (showBrowser) Open(url);
                    return;
                }
                string current = Read(url + "/api/version");
                if (current != null && current.Contains(Signature))
                {
                    if (showBrowser) Open(url);
                    return;
                }
                if (current != null) throw new InvalidOperationException("端口已被占用，请先退出之前启动的本地服务。");
                Run(url, port, showBrowser);
            }
            catch (Exception error) { MessageBox.Show(error.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }
    }

    static void Run(string url, int port, bool showBrowser)
    {
        string home = Path.GetDirectoryName(Application.ExecutablePath);
        string app = Unpack();
        var start = new ProcessStartInfo(Path.Combine(app, "node.exe"), "server.js");
        start.WorkingDirectory = app;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.EnvironmentVariables["CHAT_PORT"] = port.ToString();
        string encoder = Path.Combine(home, "ffmpeg.exe");
        if (File.Exists(encoder)) SetFolder(start, "CHAT_FFMPEG", encoder);
        SetFolder(start, "CHAT_DATA_DIR", Path.Combine(home, "data"));
        SetFolder(start, "CHAT_OUTPUT_DIR", Path.Combine(home, "输出"));

        using (var child = Process.Start(start))
        {
            try
            {
                if (!WaitForServer(url, child)) throw new InvalidOperationException("本地服务启动失败，请检查端口和工作目录。");
                using (var context = new ApplicationContext())
                using (var menu = new ContextMenuStrip())
                using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
                using (var tray = new NotifyIcon())
                using (var monitor = new System.Windows.Forms.Timer { Interval = 1000 })
                {
                    menu.Items.Add("打开编辑器", null, (sender, e) => Open(url));
                    menu.Items.Add("退出本地服务", null, (sender, e) =>
                    {
                        string status = Read(url + "/api/export");
                        if (status != null && status.Contains("\"state\":\"running\""))
                            MessageBox.Show("视频正在导出，请等导出完成后再退出。", Name);
                        else context.ExitThread();
                    });
                    tray.Icon = icon;
                    tray.Text = Name;
                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += (sender, e) => Open(url);
                    tray.Visible = true;
                    monitor.Tick += (sender, e) => { if (child.HasExited) context.ExitThread(); };
                    monitor.Start();
                    if (showBrowser) Open(url);
                    Application.Run(context);
                    tray.Visible = false;
                }
            }
            finally
            {
                if (!child.HasExited) child.Kill();
            }
        }
    }

    static void SetFolder(ProcessStartInfo start, string name, string fallback)
    {
        if (String.IsNullOrEmpty(start.EnvironmentVariables[name])) start.EnvironmentVariables[name] = fallback;
    }

    static string Unpack()
    {
        using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var sha = SHA256.Create())
        {
            string identity = BitConverter.ToString(sha.ComputeHash(payload)).Replace("-", "").Substring(0, 16);
            string baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BubbleCut");
            string target = Path.Combine(baseDir, identity);
            if (Directory.Exists(target)) return target;
            Directory.CreateDirectory(baseDir);
            string stage = target + "-" + Guid.NewGuid().ToString("N");
            try
            {
                payload.Position = 0;
                using (var archive = new ZipArchive(payload, ZipArchiveMode.Read, true))
                    archive.ExtractToDirectory(stage);
                try { Directory.Move(stage, target); }
                catch (IOException) { if (!Directory.Exists(target)) throw; }
                return target;
            }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }
    }

    static bool WaitForServer(string url, Process child)
    {
        for (int i = 0; i < 80; i++)
        {
            if (child != null && child.HasExited) return false;
            string status = Read(url + "/api/version");
            if (status != null && status.Contains(Signature)) return true;
            Thread.Sleep(175);
        }
        return false;
    }

    static string Read(string url)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(url);
            request.Proxy = null;
            request.Timeout = 600;
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                return reader.ReadToEnd();
        }
        catch (WebException error)
        {
            if (error.Response == null) return null;
            error.Response.Close();
            return "";
        }
    }

    static void Open(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch { MessageBox.Show("请在浏览器中打开 " + url, Name); }
    }
}

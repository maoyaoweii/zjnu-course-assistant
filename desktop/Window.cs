using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Service : IDisposable
{
    private readonly Process child = new Process();
    private bool disposed;
    public bool HasExited { get { return disposed || child.HasExited; } }
    public Uri Origin { get; private set; }
    public string Token { get; private set; }
    public const string CookieName = "ZJNU_DESKTOP";

    public async Task Start(bool selfTest)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        child.StartInfo = new ProcessStartInfo(Path.Combine(root, "python.exe"))
        {
            WorkingDirectory = root,
            Arguments = "-I -B -S -X utf8 service.py" + (selfTest ? " --self-test" : ""),
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (selfTest && e.Data != null) Console.Error.WriteLine(e.Data);
        };
        child.Start();
        child.BeginErrorReadLine();
        var ready = child.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(ready, Task.Delay(20000)) != ready)
            throw new TimeoutException("本地服务启动超时。请关闭后重试。");
        string[] parts = ((await ready) ?? "").Split(' ');
        int port;
        if (parts.Length != 2 || !int.TryParse(parts[0], out port) ||
            port < 1 || port > 65535 || port == 8765 || parts[1].Length != 64)
            throw new InvalidOperationException("本地服务未能启动。请重新解压或下载完整应用。");
        Origin = new Uri("http://127.0.0.1:" + port + "/");
        Token = parts[1];
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try
        {
            if (!child.HasExited)
            {
                child.StandardInput.Close();
                if (!child.WaitForExit(2000))
                {
                    child.Kill();
                    if (!child.WaitForExit(3000)) throw new TimeoutException("本机服务未能及时停止。");
                }
            }
        }
        catch (InvalidOperationException) { } // Failed to start, or already exited.
        finally { child.Dispose(); }
    }

    private HttpWebRequest Request(string path, bool withCookie, int timeout)
    {
        var request = (HttpWebRequest)WebRequest.Create(new Uri(Origin, path));
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = request.ReadWriteTimeout = timeout;
        if (withCookie)
        {
            request.CookieContainer = new CookieContainer();
            request.CookieContainer.Add(Origin, new Cookie(CookieName, Token, "/"));
        }
        return request;
    }

    public void CheckPlanner()
    {
        string assets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"jwxt\web\static\assets");
        string[] kernels = Directory.GetFiles(assets, "planner-*.wasm");
        if (kernels.Length != 1) throw new InvalidDataException("Missing or ambiguous planner");
        string path = "/assets/" + Path.GetFileName(kernels[0]);
        Check(path, HttpStatusCode.Forbidden);
        var request = Request(path, true, 4000);
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new BinaryReader(response.GetResponseStream()))
        {
            if (response.StatusCode != HttpStatusCode.OK ||
                response.ContentType != "application/wasm" ||
                response.ContentLength != new FileInfo(kernels[0]).Length ||
                reader.ReadUInt32() != 0x6d736100 || reader.ReadUInt32() != 1)
                throw new InvalidDataException("Invalid WebAssembly response");
        }
    }

    private string Get(string path, bool withCookie, int timeout)
    {
        var request = Request(path, withCookie, timeout);
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream()))
        {
            if (response.StatusCode != HttpStatusCode.OK)
                throw new InvalidDataException("Unexpected response from " + path);
            return reader.ReadToEnd();
        }
    }

    public const string ClosePath = "/_desktop/close-status";
    public string CloseStatus()
    {
        try { return Get(ClosePath, true, 1200); }
        catch (WebException) { return ""; }
        catch (IOException) { return ""; }
    }

    public void Check(string path, HttpStatusCode expected = HttpStatusCode.OK)
    {
        try
        {
            string text = Get(path, expected != HttpStatusCode.Forbidden, 4000);
            bool valid = path == "/" ? text.Contains("<html") :
                path == ClosePath ? text == "\"idle\"" :
                path == "/api/campus" ? text.Contains("开题报告模板") && text.Contains("双创网课") :
                Regex.IsMatch(text, @"""authenticated""\s*:\s*false");
            if (expected != HttpStatusCode.OK || !valid)
                throw new InvalidDataException("Unexpected response from " + path);
        }
        catch (WebException e)
        {
            using (var response = e.Response as HttpWebResponse)
                if (response == null || response.StatusCode != expected)
                    throw;
        }
    }
}

internal sealed class AcademicWindow : Form
{
    private readonly Service service;
    private readonly WebView2 view = new WebView2();
    private readonly Label startup = new Label();
    private readonly Label warningBar = new Label();
    private readonly NotifyIcon tray = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly ToolStripMenuItem trayStatus = new ToolStripMenuItem { Enabled = false };
    private readonly Timer monitor = new Timer { Interval = 2000 };
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly WatchState watch = new WatchState();
    public bool RestartRequested { get; private set; }
    private bool browserExited;
    private bool smartInProgress;
    private bool ready;
    private bool checkingExit;
    private bool exitConfirmed;
    private readonly HashSet<CoreWebView2DownloadOperation> downloads =
        new HashSet<CoreWebView2DownloadOperation>();
    private bool InBackground { get { return !Visible || WindowState == FormWindowState.Minimized; } }

    public AcademicWindow(Service service)
    {
        this.service = service;
        Text = Product.Name;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = Color.FromArgb(245, 249, 250);
        startup.Text = "正在启动" + Product.Name + "…";
        startup.Dock = DockStyle.Fill;
        startup.TextAlign = ContentAlignment.MiddleCenter;
        startup.ForeColor = Color.FromArgb(19, 93, 99);
        startup.Font = new Font("Microsoft YaHei UI", 13);
        Controls.Add(startup);
        warningBar.Text = "已超过 45 秒未收到补选页面响应。请检查运行状态，并核对已选课表，避免重复提交。";
        warningBar.Dock = DockStyle.Top;
        warningBar.TextAlign = ContentAlignment.MiddleCenter;
        warningBar.BackColor = Color.FromArgb(255, 243, 213);
        warningBar.ForeColor = Color.FromArgb(114, 61, 0);
        warningBar.Height = 44;
        warningBar.Visible = false;
        Controls.Add(warningBar);
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        menu.Items.Add(trayStatus);
        menu.Items.Add("打开助手", null, (s, e) => RestoreWindow());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出助手…", null, async (s, e) => await RequestExit(true));
        tray.Icon = Icon;
        tray.ContextMenuStrip = menu;
        tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) RestoreWindow(); };
        tray.BalloonTipClicked += (s, e) => RestoreWindow();
        monitor.Tick += MonitorStatus;
        Resize += (s, e) =>
        {
            if (ready && !InBackground && !watch.Running) tray.Visible = false;
        };
        Shown += Initialize;
        FormClosing += CheckForWork;
        FormClosed += (s, e) =>
        {
            ready = false;
            monitor.Dispose();
            tray.Dispose();
            menu.Dispose();
        };
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        var screen = Screen.FromControl(this).WorkingArea;
        float scale = DeviceDpi / 96f;
        Size = new Size(Math.Min((int)(1480 * scale), (int)(screen.Width * .95)),
                        Math.Min((int)(960 * scale), (int)(screen.Height * .95)));
        MinimumSize = new Size(Math.Min((int)(760 * scale), Width),
                               Math.Min((int)(480 * scale), Height));
        CenterToScreen();
        if (screen.Width < 1280 * scale || screen.Height < 760 * scale)
            WindowState = FormWindowState.Maximized;
    }

    private void RestoreWindow()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (!ready) return;
        view.Focus();
        tray.Visible = watch.Running;
    }

    private void HideToTray()
    {
        if (!ready || !Visible || !watch.CanHide || checkingExit) return;
        tray.Visible = true;
        Hide();
        Notify("自动补选仍在运行。单击托盘图标打开助手，右键可退出。请保持电脑唤醒。");
    }

    private void Notify(string message, ToolTipIcon icon = ToolTipIcon.Info)
    {
        if (tray.Visible && InBackground)
            tray.ShowBalloonTip(6000, Product.Name, message, icon);
    }

    private void RefreshStatus()
    {
        Text = watch.Running ? Product.Name + " · " + watch.Status : Product.Name;
        trayStatus.Text = watch.Status;
        tray.Text = Product.Name + " · " + watch.Status;
        // A finished job must still be reachable until the hidden window is restored.
        tray.Visible = watch.Running || InBackground;
        warningBar.Visible = watch.Stale;
    }

    private void WatchMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!ready || service.HasExited || browserExited || exitConfirmed) return;
        WatchState.Action action;
        try
        {
            var home = service.Origin.AbsoluteUri;
            var browser = view.CoreWebView2;
            if (!WatchState.IsHome(home, browser.Source) || !WatchState.IsHome(home, e.Source)) return;
            string message = e.TryGetWebMessageAsString();
            Action<string> reply = browser.PostWebMessageAsString;
            action = watch.Receive(home, e.Source, message, clock.ElapsedMilliseconds,
                                   checkingExit ? null : reply);
        }
        catch (ArgumentException) { return; } // Not a string.
        catch (InvalidOperationException) { browserExited = true; return; }
        catch (COMException) { browserExited = true; return; }
        if (action == WatchState.Action.None) return;
        if (action == WatchState.Action.RecoveryFailed) { browserExited = true; return; }
        RefreshStatus();
        switch (action)
        {
            case WatchState.Action.Hide: HideToTray(); break;
            case WatchState.Action.Confirmed: Notify("已核对选中记录。打开助手查看详情。"); break;
            case WatchState.Action.Attention: Notify("请打开助手核对补选状态，避免重复提交。", ToolTipIcon.Warning); break;
            case WatchState.Action.Ended: Notify(watch.Status + "。打开助手查看记录。"); break;
        }
    }

    private void BrowserFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (!ready || browserExited || exitConfirmed) return;
        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
        {
            browserExited = true;
            return;
        }
        if (e.ProcessFailedKind != CoreWebView2ProcessFailedKind.RenderProcessExited) return;
        if (checkingExit || service.HasExited || !watch.TryRecover(clock.ElapsedMilliseconds))
        {
            browserExited = true;
            return;
        }
        // Reload outside the callback. Do not create a new service or sign in.
        BeginInvoke(new Action(() =>
        {
            if (!ready || browserExited || service.HasExited || exitConfirmed) return;
            if (checkingExit || !watch.Recovering) { browserExited = true; return; }
            RefreshStatus();
            Notify("补选页面已中断，正在重新加载并核对任务。", ToolTipIcon.Warning);
            try { view.CoreWebView2.Reload(); }
            catch (InvalidOperationException) { browserExited = true; }
            catch (COMException) { browserExited = true; }
        }));
    }

    private void MonitorStatus(object sender, EventArgs e)
    {
        if (!ready || checkingExit) return;
        if (service.HasExited || browserExited)
        {
            ServiceLost(service.HasExited ? "本机服务已意外停止。" : "助手页面已意外关闭。");
            return;
        }
        bool recovering = watch.Recovering;
        if (watch.CheckTimeout(clock.ElapsedMilliseconds))
        {
            if (recovering)
            {
                ServiceLost("补选页面未能及时恢复。");
                return;
            }
            RefreshStatus();
            Notify(warningBar.Text, ToolTipIcon.Warning);
        }
    }

    private void ServiceLost(string reason)
    {
        if (IsDisposed || !ready) return;
        ready = false;
        monitor.Stop();
        tray.Visible = false;
        warningBar.Visible = false;
        Text = Product.Name;
        startup.Text = reason;
        view.Dispose();
        service.Dispose();
        RestoreWindow();
        RestartRequested = MessageBox.Show(this, reason +
            "\n本次登录和本机任务已结束。已发出的申请可能已生效，请先核对已选课表，避免重复提交。" +
            "\n\n是否重新启动助手？需要重新登录，任务不会自动恢复。选择“否”将退出。",
            Product.Name, MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        Close();
    }

    private async void CheckForWork(object sender, FormClosingEventArgs e)
    {
        if (!ready || exitConfirmed || e.CloseReason != CloseReason.UserClosing) return;
        e.Cancel = true;
        if (watch.CanHide) HideToTray();
        else await RequestExit(false);
    }

    private async Task RequestExit(bool fromTray)
    {
        if (!ready || checkingExit) return;
        checkingExit = true;
        if (fromTray) RestoreWindow();
        view.Enabled = false;
        // Let the initial close event finish, then query local state off the UI thread.
        await Task.Yield();
        string status = await Task.Run(() => service.CloseStatus());
        if (IsDisposed || !ready) return;
        if (!fromTray && watch.CanHide)
        {
            checkingExit = false;
            view.Enabled = true;
            HideToTray();
            return;
        }
        string warning = "";
        if (watch.Stale) warning = "补选页面未响应。请重新登录后核对已选课表，避免重复提交。\n";
        else if (watch.Running || smartInProgress)
            warning = "智能补选仍在运行。退出会停止后续检查，已提交的课程不会自动退选。\n";
        switch (status)
        {
            case "\"idle\"": break;
            case "\"tasks\"": warning += "还有等待中或运行中的选课任务，退出后任务将停止。"; break;
            case "\"busy\"": warning += "教务操作仍在进行中。退出会中断处理，已经提交的操作不会撤销。"; break;
            default: warning += "暂时无法确认任务状态。退出后本机任务将停止。"; break;
        }
        if (downloads.Count != 0) warning = "文件尚未保存完成，退出可能导致导出中断。\n" + warning;
        if (fromTray && warning == "") warning = "退出后需要重新登录。";
        exitConfirmed = warning == "" || MessageBox.Show(this, warning.TrimEnd() +
            "\n\n确定退出吗？", Product.Name, MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        checkingExit = false;
        if (exitConfirmed) Close();
        else
        {
            view.Enabled = true;
            view.Focus();
        }
    }

    private async void Initialize(object sender, EventArgs args)
    {
        try
        {
            await service.Start(false);
            if (IsDisposed) return;
            string profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "profile-" + Guid.NewGuid().ToString("N"));
            // Keep hidden-page checks and their heartbeat on the normal timer cadence.
            // The browser may still suspend under OS pressure. MonitorStatus reports this.
            var settings = new CoreWebView2EnvironmentOptions
            {
                AdditionalBrowserArguments = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"
            };
            var environment = await CoreWebView2Environment.CreateAsync(null, profile, settings);
            if (IsDisposed) return;
            var options = environment.CreateCoreWebView2ControllerOptions();
            options.IsInPrivateModeEnabled = true;
            await view.EnsureCoreWebView2Async(environment, options);
            if (IsDisposed) return;
            var browser = view.CoreWebView2;
            browser.Settings.IsPasswordAutosaveEnabled = false;
            browser.Settings.IsGeneralAutofillEnabled = false;
            browser.Settings.AreDevToolsEnabled = false;
            browser.Settings.IsStatusBarEnabled = false;
            browser.Settings.AreHostObjectsAllowed = false;
            browser.Settings.IsWebMessageEnabled = true;
            browser.Settings.IsSwipeNavigationEnabled = false;
            browser.Settings.IsZoomControlEnabled = true;
            var home = service.Origin.AbsoluteUri;
            browser.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                if (!e.IsUserInitiated || !WatchState.IsHome(home, browser.Source) ||
                    !WatchState.IsCampusLink(e.Uri)) return;
                try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); }
                catch (Exception)
                {
                    MessageBox.Show(this, "无法打开系统浏览器，请复制官网地址后访问。", Product.Name,
                                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
            };
            browser.NavigationStarting += (s, e) =>
            {
                e.Cancel = !WatchState.IsHome(home, e.Uri);
                if (!e.Cancel)
                    watch.NavigationStarting(e.NavigationId, !e.IsUserInitiated && !e.IsRedirected);
            };
            browser.FrameNavigationStarting += (s, e) => e.Cancel =
                e.Uri != "about:srcdoc" && e.Uri != "about:blank";
            browser.WebMessageReceived += WatchMessage;
            browser.ContentLoading += (s, e) =>
            {
                // A full reload replaces the script that owned the watch. A
                // cancelled beforeunload or a hash change never gets this far.
                if (!ready || !watch.PageReplaced(e.NavigationId, e.IsErrorPage)) return;
                RefreshStatus();
                const string stopped = "页面已重新加载，自动补选已停止。请先核对已选课表，避免重复提交。";
                if (InBackground) Notify(stopped, ToolTipIcon.Warning);
                else BeginInvoke(new Action(() =>
                {
                    if (ready && !checkingExit) MessageBox.Show(this, stopped, Product.Name,
                        MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }));
            };
            browser.DocumentTitleChanged += (s, e) => smartInProgress =
                (browser.DocumentTitle ?? "").StartsWith("智能补选运行中", StringComparison.Ordinal);
            browser.ProcessFailed += BrowserFailed;
            browser.DownloadStarting += SaveExport;
            try
            {
                browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
            }
            catch (NotImplementedException)
            {
                browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            }
            browser.WebResourceRequested += (s, e) =>
            {
                string url = e.Request.Uri;
                if (service.HasExited)
                    e.Response = environment.CreateWebResourceResponse(null, 503, "Unavailable", "");
                else if (!url.StartsWith(home, StringComparison.Ordinal) &&
                    !url.StartsWith("blob:" + home, StringComparison.Ordinal) &&
                    !url.StartsWith("data:", StringComparison.Ordinal) &&
                    url != "about:srcdoc" && url != "about:blank")
                    e.Response = environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
            };
            var jar = browser.CookieManager;
            var cookie = jar.CreateCookie(Service.CookieName, service.Token, service.Origin.Host, "/");
            cookie.IsHttpOnly = true;
            cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
            jar.AddOrUpdateCookie(cookie);
            view.BringToFront();
            browser.Navigate(service.Origin.AbsoluteUri);
            ready = true;
            monitor.Start();
        }
        catch (Exception error)
        {
            if (IsDisposed) return;
            Program.ShowFailure(error);
            Environment.ExitCode = 1;
            Close();
        }
    }

    private async void SaveExport(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        e.Handled = true;
        var file = e.DownloadOperation;
        string extension = Path.GetExtension(e.ResultFilePath).ToLowerInvariant();
        if (!file.Uri.StartsWith("blob:" + service.Origin.AbsoluteUri, StringComparison.Ordinal) ||
            !Regex.IsMatch(extension, @"^\.(csv|json|ics|xlsx|png|pdf|txt)$"))
        {
            e.Cancel = true;
            return;
        }

        // Don't enter a modal message loop inside a WebView2 callback.
        using (var deferral = e.GetDeferral())
        {
            await Task.Yield();
            try
            {
                using (var dialog = new SaveFileDialog
                {
                    Title = "保存教务数据",
                    FileName = Path.GetFileName(e.ResultFilePath),
                    InitialDirectory = Path.GetDirectoryName(e.ResultFilePath),
                    Filter = extension.Substring(1).ToUpperInvariant() + " 文件|*" + extension,
                    DefaultExt = extension.Substring(1),
                    RestoreDirectory = true,
                    OverwritePrompt = true
                })
                {
                    dialog.FileOk += (s, args) =>
                    {
                        if (string.Equals(Path.GetExtension(dialog.FileName), extension,
                                          StringComparison.OrdinalIgnoreCase) &&
                            !dialog.FileName.StartsWith(AppDomain.CurrentDomain.BaseDirectory,
                                                        StringComparison.OrdinalIgnoreCase)) return;
                        args.Cancel = true;
                        MessageBox.Show(this, "请在程序临时目录外选择 " + extension + " 文件。",
                            Product.Name, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    };
                    if (IsDisposed || checkingExit || dialog.ShowDialog(this) != DialogResult.OK)
                    {
                        e.Cancel = true;
                        return;
                    }
                    e.ResultFilePath = dialog.FileName;
                    file.StateChanged += ExportStateChanged;
                    downloads.Add(file);
                }
            }
            catch (Exception)
            {
                e.Cancel = true;
                if (!IsDisposed) ExportFailed();
            }
        }
    }

    private void ExportStateChanged(object sender, object args)
    {
        var file = (CoreWebView2DownloadOperation)sender;
        if (file.State == CoreWebView2DownloadState.InProgress) return;
        file.StateChanged -= ExportStateChanged;
        downloads.Remove(file);
        if (!IsDisposed && file.State == CoreWebView2DownloadState.Interrupted)
            BeginInvoke(new Action(ExportFailed));
    }

    private void ExportFailed()
    {
        MessageBox.Show(this, "导出未完成，请检查保存位置和可用空间后重试。",
                        Product.Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }
}

internal static class Program
{
    internal static void ShowFailure(Exception error)
    {
        string message = error is WebView2RuntimeNotFoundException
            ? "请安装 Microsoft Edge WebView2 运行时后重新打开。"
            : "应用无法启动。\n" + error.Message;
        MessageBox.Show(message, Product.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool selfTest = args.Length == 1 && args[0] == "--self-test";
        try
        {
            if (selfTest)
            {
                using (var service = new Service())
                {
                    Console.WriteLine("WebView2 " + CoreWebView2Environment.GetAvailableBrowserVersionString());
                    service.Start(true).GetAwaiter().GetResult();
                    service.Check("/");
                    service.CheckPlanner();
                    service.Check("/api/bootstrap");
                    service.Check("/api/bootstrap", HttpStatusCode.Forbidden);
                    service.Check("/api/campus");
                    service.Check("/api/campus", HttpStatusCode.Forbidden);
                    service.Check(Service.ClosePath);
                    service.Check(Service.ClosePath, HttpStatusCode.Forbidden);
                    service.Check("/api/grades", HttpStatusCode.Unauthorized);
                    service.Check("/api/term-timetable?year=2025&term=1", HttpStatusCode.Unauthorized);
                    service.Check("/api/exams?year=2025&term=1", HttpStatusCode.Unauthorized);
                    Console.WriteLine("PASS " + service.Origin +
                        " page, WebAssembly, API, grades, timetable, exams, close check, access isolation");
                }
            }
            else
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                // Keep the outer launcher alive so it can clean up every temporary
                // profile. Only a user's choice in the recovery dialog repeats the loop.
                bool restart;
                do
                {
                    using (var service = new Service())
                    using (var window = new AcademicWindow(service))
                    {
                        Application.Run(window);
                        restart = window.RestartRequested;
                    }
                }
                while (restart);
            }
            return Environment.ExitCode;
        }
        catch (Exception error)
        {
            if (selfTest) Console.Error.WriteLine(error);
            else ShowFailure(error);
            return 1;
        }
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Service : IDisposable
{
    private readonly Process child = new Process();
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
    private bool ready;
    private bool checkingExit;
    private bool exitConfirmed;
    private readonly HashSet<CoreWebView2DownloadOperation> downloads =
        new HashSet<CoreWebView2DownloadOperation>();

    public AcademicWindow(Service service)
    {
        this.service = service;
        Text = Product.Name;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = Color.FromArgb(245, 249, 250);
        var status = new Label
        {
            Text = "正在启动" + Product.Name + "…", Dock = DockStyle.Fill,
            TextAlign = ContentAlignment.MiddleCenter,
            ForeColor = Color.FromArgb(19, 93, 99),
            Font = new Font("Microsoft YaHei UI", 13)
        };
        Controls.Add(status);
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        Shown += Initialize;
        FormClosing += CheckForWork;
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

    private async void CheckForWork(object sender, FormClosingEventArgs e)
    {
        if (!ready || exitConfirmed || e.CloseReason != CloseReason.UserClosing) return;
        e.Cancel = true;
        if (checkingExit) return;
        checkingExit = true;
        view.Enabled = false;
        // Let the initial close event finish, then query local state off the UI thread.
        await Task.Yield();
        string status = await Task.Run(() => service.CloseStatus());
        if (IsDisposed) return;
        string warning = null;
        if (view.CoreWebView2 != null && (view.CoreWebView2.DocumentTitle ?? "").StartsWith("智能补选运行中", StringComparison.Ordinal))
            warning = "智能补选仍在运行。退出会停止后续检查，已提交的课程不会自动退选。";
        switch (status)
        {
            case "\"idle\"": break;
            case "\"tasks\"": warning = "还有等待中或运行中的选课任务，退出后任务将停止。"; break;
            case "\"busy\"": warning = "教务操作仍在进行中。退出会中断处理，已经提交的操作不会撤销。"; break;
            default: warning = "暂时无法确认任务状态。退出后本机任务将停止。"; break;
        }
        if (downloads.Count != 0) warning = "文件尚未保存完成，退出可能导致导出中断。\n" + warning;
        exitConfirmed = warning == null || MessageBox.Show(this, warning.TrimEnd() +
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
            string profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "profile");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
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
            browser.Settings.IsWebMessageEnabled = false;
            browser.Settings.IsSwipeNavigationEnabled = false;
            browser.Settings.IsZoomControlEnabled = true;
            browser.NewWindowRequested += (s, e) => e.Handled = true;
            var home = service.Origin.AbsoluteUri;
            browser.NavigationStarting += (s, e) => e.Cancel =
                e.Uri != home && !e.Uri.StartsWith(home + "#", StringComparison.Ordinal);
            browser.FrameNavigationStarting += (s, e) => e.Cancel =
                e.Uri != "about:srcdoc" && e.Uri != "about:blank";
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
                if (!url.StartsWith(home, StringComparison.Ordinal) &&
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
            using (var service = new Service())
            {
                if (selfTest)
                {
                    Console.WriteLine("WebView2 " + CoreWebView2Environment.GetAvailableBrowserVersionString());
                    service.Start(true).GetAwaiter().GetResult();
                    service.Check("/");
                    service.CheckPlanner();
                    service.Check("/api/bootstrap");
                    service.Check("/api/bootstrap", HttpStatusCode.Forbidden);
                    service.Check(Service.ClosePath);
                    service.Check(Service.ClosePath, HttpStatusCode.Forbidden);
                    service.Check("/api/grades", HttpStatusCode.Unauthorized);
                    service.Check("/api/term-timetable?year=2025&term=1", HttpStatusCode.Unauthorized);
                    service.Check("/api/exams?year=2025&term=1", HttpStatusCode.Unauthorized);
                    Console.WriteLine("PASS " + service.Origin +
                        " page, WebAssembly, API, grades, timetable, exams, close check, access isolation");
                }
                else
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var window = new AcademicWindow(service)) Application.Run(window);
                }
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

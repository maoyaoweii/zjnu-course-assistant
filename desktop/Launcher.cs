using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

// The outer process never loads an extracted DLL. It can therefore remove the
// embedded runtime, WebView profile and application as soon as the window exits.
internal static class Launcher
{
    private static int Run(string folder, bool selfTest)
    {
        Directory.CreateDirectory(folder);
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
            zip.ExtractToDirectory(folder);

        var start = new ProcessStartInfo(Path.Combine(folder, Product.Name + ".exe"))
        {
            UseShellExecute = false,
            WorkingDirectory = folder,
            Arguments = selfTest ? "--self-test" : "",
            CreateNoWindow = true,
            RedirectStandardError = selfTest,
            RedirectStandardOutput = selfTest
        };
        using (var child = Process.Start(start))
        {
            if (selfTest)
            {
                var output = child.StandardOutput.ReadToEndAsync();
                var errors = child.StandardError.ReadToEndAsync();
                if (!child.WaitForExit(45000))
                {
                    child.Kill();
                    child.WaitForExit(3000);
                    throw new TimeoutException("桌面应用自检超时。");
                }
                Console.Write(output.Result);
                Console.Error.Write(errors.Result);
            }
            else child.WaitForExit();
            return child.ExitCode;
        }
    }

    private static bool Cleanup(string folder)
    {
        // WebView2 releases temporary profile files shortly after the last controller closes.
        for (int attempt = 0; attempt != 50; ++attempt)
        {
            try
            {
                if (Directory.Exists(folder)) Directory.Delete(folder, true);
                return true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            Thread.Sleep(150);
        }
        return false;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        bool selfTest = args.Length == 1 && args[0] == "--self-test";
        string folder = Path.Combine(Path.GetTempPath(), "ZJNU-" + Guid.NewGuid().ToString("N"));
        int result = 1;
        try
        {
            result = Run(folder, selfTest);
        }
        catch (Exception error)
        {
            if (selfTest) Console.Error.WriteLine(error);
            else MessageBox.Show("无法启动应用，请检查临时目录的访问权限和可用空间。\n" +
                error.Message, Product.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            if (!Cleanup(folder))
            {
                if (selfTest) Console.Error.WriteLine("Temporary directory cleanup failed.");
                else MessageBox.Show("临时目录仍被占用，未能清理。请在应用完全退出后删除以下目录：\n" +
                    folder, Product.Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                result = 2;
            }
        }
        return result;
    }
}

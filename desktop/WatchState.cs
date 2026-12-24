using System;
using System.Text;
using System.Text.RegularExpressions;

// The page owns the job. The desktop only observes it and never submits a request.
internal sealed class WatchState
{
    public enum Action { None, Refresh, Hide, Ended, Confirmed, Attention, RecoveryFailed }

    private const string SavePrefix = "zjnu-watch:checkpoint:";
    private const string ClearPrefix = "zjnu-watch:clear:";
    private const int MaxBytes = 256 * 1024;
    private const int TimeoutMs = 45000;
    private enum Recovery { None, Reload, Navigating, WaitingForPage, Validating }
    private Recovery recovery;
    private ulong navigationId;
    private string checkpoint;
    private long? lastRecovery;

    private long lastBeat;
    private bool confirmed;
    private bool attention;
    public bool Running { get; private set; }
    public bool Stale { get; private set; }
    public bool Recovering { get { return recovery != Recovery.None; } }
    public bool CanHide { get { return Running && !Stale && !attention; } }

    public string Status
    {
        get
        {
            if (attention) return "补选结果需要核对";
            if (Stale) return "补选页面未响应";
            if (Recovering) return "补选页面恢复中 · 等待核对";
            if (Running) return confirmed ? "自动补选中 · 已有选中记录" : "自动补选中";
            return confirmed ? "补选已结束 · 已有选中记录" : "自动补选已结束";
        }
    }

    public static bool IsHome(string home, string url)
    {
        return !string.IsNullOrEmpty(home) && url != null &&
            (url == home || url.StartsWith(home + "#", StringComparison.Ordinal));
    }

    // External links never navigate the embedded browser away from the local service.
    public static bool IsCampusLink(string url)
    {
        if (url == "https://www.gqt.org.cn/xxgk/tngz_gfxwj/other_tngz/202308/t20230818_792869.htm" ||
            url == "https://www.12371.cn/2026/05/18/ARTI1779102179030620.shtml") return true;
        if (url != null && Regex.IsMatch(url, @"\Ahttps://xsfw\.zjnu\.edu\.cn/xsfw/sys/(xshdapp|rychapp|zhcptybbapp|jxjapp|xszhcxapp)/\*default/index\.do\z")) return true;
        if (url != null && Regex.IsMatch(url, @"\Ahttps://ehall\.zjnu\.edu\.cn/appShow\?appId=[0-9]{16}\z")) return true;
        if (url == "https://yzt.zjnu.edu.cn/application" || url == "https://ehall.zjnu.edu.cn/new/indexzjnu.html") return true;
        Uri uri;
        if (String.IsNullOrEmpty(url) || url.Length > 1024 ||
            !Regex.IsMatch(url, @"\Ahttps://(jwc|wdxy|info|my|sxxy|tiwei|hcxy|xsc)\.zjnu\.edu\.cn/[a-zA-Z0-9_./-]*(?:#page=[0-9]+)?\z") ||
            !Uri.TryCreate(url, UriKind.Absolute, out uri) || url != uri.AbsoluteUri) return false;
        return uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && uri.UserInfo.Length == 0;
    }

    private bool Fresh(long nowMs)
    {
        return CanHide && nowMs >= lastBeat && nowMs - lastBeat < TimeoutMs;
    }

    private void Clear()
    {
        checkpoint = null;
        recovery = Recovery.None;
    }

    // Volatile, opaque data from an idle interval between reads. The page must
    // receive its own clear acknowledgement before it can submit anything.
    public Action Receive(string home, string source, string message, long nowMs,
                          System.Action<string> reply = null)
    {
        if (!IsHome(home, source) || message == null) return Action.None;
        if (message == "zjnu-watch:clear" || message.StartsWith(ClearPrefix, StringComparison.Ordinal))
        {
            Clear();
            if (reply != null && message.Length > ClearPrefix.Length && message.Length <= ClearPrefix.Length + 128)
            {
                string nonce = message.Substring(ClearPrefix.Length);
                if (Regex.IsMatch(nonce, @"\A[a-z0-9-]+\z")) reply("zjnu-watch:cleared:" + nonce);
            }
            return Action.None;
        }
        if (message == "zjnu-watch:ready" && recovery == Recovery.WaitingForPage)
        {
            string data = checkpoint;
            Clear(); // Never offer it to a second document, even if posting fails.
            if (reply == null || data == null || !Fresh(nowMs)) return Action.RecoveryFailed;
            recovery = Recovery.Validating;
            reply("zjnu-watch:resume:" + data);
            return Action.Refresh;
        }
        if (message == "zjnu-watch:idle" || message == "zjnu-watch:attention") Clear();
        if (Recovering && recovery != Recovery.Validating) return Action.None;
        if (message.StartsWith(SavePrefix, StringComparison.Ordinal))
        {
            checkpoint = null; // An invalid replacement must not leave an older checkpoint usable.
            int length = message.Length - SavePrefix.Length;
            if (!Recovering && Fresh(nowMs) && length > 0 && length <= MaxBytes &&
                Encoding.UTF8.GetByteCount(message) <= MaxBytes + SavePrefix.Length)
                checkpoint = message.Substring(SavePrefix.Length);
            return Action.None;
        }
        if (message == "zjnu-watch:active")
        {
            // On wake, a heartbeat can be delivered before the monitor ticks.
            if (!Fresh(nowMs)) checkpoint = null;
            lastBeat = nowMs;
            if (Running && !Stale && !Recovering) return Action.None;
            recovery = Recovery.None;
            if (!Running) confirmed = attention = false;
            Running = true;
            Stale = false;
            return Action.Refresh;
        }
        if (!Running) return Action.None;
        switch (message)
        {
            case "zjnu-watch:hide":
                return CanHide ? Action.Hide : Action.None;
            case "zjnu-watch:confirmed":
                confirmed = true;
                return Action.Confirmed;
            case "zjnu-watch:attention":
                attention = true;
                return Action.Attention;
            case "zjnu-watch:idle":
                Running = Stale = false;
                return attention ? Action.Refresh : Action.Ended;
            default:
                return Action.None;
        }
    }

    // nowMs comes from a monotonic stopwatch. A missed heartbeat is never
    // evidence that a submission failed, or permission to restart a job.
    public bool CheckTimeout(long nowMs)
    {
        if (!Running || Stale || attention || Fresh(nowMs)) return false;
        Clear();
        Stale = true;
        return true;
    }

    // Only a renderer exit can arm one same-service reload. A second crash
    // while recovering or within five minutes falls back to manual recovery.
    public bool TryRecover(long nowMs)
    {
        if (Recovering || !Fresh(nowMs) || checkpoint == null ||
            (lastRecovery.HasValue && nowMs - lastRecovery.Value < 300000))
        {
            Clear();
            return false;
        }
        lastRecovery = nowMs;
        recovery = Recovery.Reload;
        return true;
    }

    public void NavigationStarting(ulong id, bool programmatic)
    {
        if (recovery == Recovery.Reload && programmatic)
        {
            navigationId = id;
            recovery = Recovery.Navigating;
        }
        else Clear();
    }

    public bool PageReplaced(ulong id = 0, bool error = false)
    {
        if (!error && recovery == Recovery.Navigating && id == navigationId)
        {
            recovery = Recovery.WaitingForPage;
            return false;
        }
        Clear();
        if (!Running) return false;
        Running = Stale = false;
        attention = true;
        return true;
    }
}

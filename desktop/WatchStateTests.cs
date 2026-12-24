using System;
using System.Collections.Generic;

// Runs at build time without a browser, a user account, or a live clock.
internal static class WatchStateTests
{
    private const string Home = "http://127.0.0.1:52819/";

    private static void Check(bool condition, string name)
    {
        if (!condition) throw new Exception("Watch state: " + name);
    }

    private static WatchState Waiting()
    {
        var watch = new WatchState();
        watch.Receive(Home, Home, "zjnu-watch:active", 0);
        watch.Receive(Home, Home, "zjnu-watch:checkpoint:{\"mock\":1}", 1);
        return watch;
    }

    private static void RecoveryTests()
    {
        var replies = new List<string>();
        var watch = new WatchState();
        const string save = "zjnu-watch:checkpoint:";
        const string ready = "zjnu-watch:ready";
        watch.Receive(Home, Home, save + "{}", 0);
        watch.Receive(Home, Home, "zjnu-watch:active", 1);
        watch.Receive(Home, "about:srcdoc", save + "{}", 2);
        Check(!watch.TryRecover(3), "no checkpoint from idle job or frame");
        foreach (string msg in new[] { "clear", "idle", "attention", "checkpoint:",
                                        "checkpoint:" + new string('课', 90000) })
        {
            watch = Waiting();
            watch.Receive(Home, Home, "zjnu-watch:" + msg, 2);
            Check(!watch.TryRecover(3), "clearing or invalid replacement");
        }
        watch = Waiting();
        watch.Receive(Home, Home, save + new string('x', 262144), 2);
        Check(watch.TryRecover(3), "256 KiB boundary");
        Check(!watch.TryRecover(4), "duplicate failure before reload");
        watch = Waiting();
        Check(!watch.TryRecover(45000), "stale even before timer tick");
        watch = Waiting();
        watch.CheckTimeout(45000);
        watch.Receive(Home, Home, "zjnu-watch:active", 46000);
        Check(!watch.TryRecover(46001), "stale checkpoint discarded");
        watch = Waiting();
        watch.Receive(Home, Home, "zjnu-watch:active", 45001);
        Check(!watch.TryRecover(45002), "a late heartbeat cannot revive a stale checkpoint");
        watch = Waiting();
        watch.Receive(Home, Home, "zjnu-watch:clear:id-12", 3, value =>
        {
            Check(!watch.TryRecover(4), "clear must precede acknowledgment");
            replies.Add(value);
        });
        foreach (string nonce in new[] { "", "A", "a:b", "a\n", "ä", new string('a', 129) })
            watch.Receive(Home, Home, "zjnu-watch:clear:" + nonce, 4, replies.Add);
        watch.Receive(Home, Home + "other", "zjnu-watch:clear:other", 5, replies.Add);
        Check(replies.Count == 1 && replies[0] == "zjnu-watch:cleared:id-12", "strict ack");
        replies.Clear();

        watch = Waiting();
        watch.NavigationStarting(1, false);
        Check(!watch.TryRecover(10), "manual navigation discards checkpoint");
        watch = Waiting();
        Check(watch.TryRecover(10), "fresh checkpoint");
        watch.NavigationStarting(2, true);
        Check(watch.PageReplaced(3), "unrelated navigation cannot recover");
        watch = Waiting();
        watch.TryRecover(10);
        watch.NavigationStarting(2, true);
        Check(watch.PageReplaced(2, true), "no recovery on error page");
        watch = Waiting();
        watch.TryRecover(10);
        watch.NavigationStarting(2, true);
        watch.PageReplaced(2);
        Check(watch.Receive(Home, Home, ready, 45000, replies.Add) == WatchState.Action.RecoveryFailed,
              "reload does not renew heartbeat");
        watch = Waiting();
        watch.Receive(Home, Home, save + "{\"mock\":2}", 2);
        watch.Receive(Home, Home, ready, 3, replies.Add);
        Check(watch.TryRecover(10), "recovery armed");
        watch.Receive(Home, Home, ready, 11, replies.Add);
        watch.NavigationStarting(42, true);
        watch.Receive(Home, Home, ready, 12, replies.Add);
        Check(!watch.PageReplaced(42), "expected reload");
        watch.Receive(Home, "about:blank", ready, 13, replies.Add);
        Check(replies.Count == 0, "no early resume or frame delivery");
        watch.Receive(Home, Home, ready, 14, replies.Add);
        watch.Receive(Home, Home, ready, 15, replies.Add);
        Check(replies.Count == 1 && replies[0] == "zjnu-watch:resume:{\"mock\":2}",
              "only the latest checkpoint, exactly once");
        watch.Receive(Home, Home, "zjnu-watch:active", 16);
        Check(watch.Running && !watch.Recovering, "page revalidated");
        watch.Receive(Home, Home, save + "{}", 20);
        Check(!watch.TryRecover(21), "cooldown");
        watch.Receive(Home, Home, "zjnu-watch:active", 300009);
        watch.Receive(Home, Home, save + "{}", 300009);
        Check(watch.TryRecover(300010), "cooldown expires after five minutes");
    }

    public static void Main()
    {
        RecoveryTests();
        var watch = new WatchState();
        foreach (string source in new string[] {
            null, "about:blank", "about:srcdoc", "http://127.0.0.1:52819.example.org/",
            "http://localhost:52819/", "http://127.0.0.1:52820/", Home + "assets/page",
            Home + "?login=1", "https://127.0.0.1:52819/"
        })
            Check(watch.Receive(Home, source, "zjnu-watch:active", 0) == WatchState.Action.None,
                  "rejected source");
        const string hall = "https://ehall.zjnu.edu.cn/appShow?appId=7394603407121063";
        Check(WatchState.IsCampusLink(hall) &&
              !WatchState.IsCampusLink(hall + "&next=elsewhere") &&
              !WatchState.IsCampusLink(hall + "#x") &&
              !WatchState.IsCampusLink(hall.Replace("ehall.", "other.")), "explicit service links");
        Check(WatchState.IsCampusLink("https://jwc.zjnu.edu.cn/xkgl/list.htm") &&
              WatchState.IsCampusLink("https://info.zjnu.edu.cn/") &&
              WatchState.IsCampusLink("https://wdxy.zjnu.edu.cn/_upload/files/test.pdf#page=5") &&
              !WatchState.IsCampusLink("https://info.zjnu.edu.cn.evil.example/page.htm") &&
              !WatchState.IsCampusLink("https://info.zjnu.edu.cn@evil.example/page.htm") &&
              !WatchState.IsCampusLink("http://info.zjnu.edu.cn/") &&
              !WatchState.IsCampusLink("file:///test") &&
              !WatchState.IsCampusLink("https://info.zjnu.edu.cn/?go=evil"), "public campus links");
        Check(watch.Receive(Home, Home, "zjnu-watch:hide", 0) == WatchState.Action.None,
              "idle window cannot be hidden");
        Check(watch.Receive(Home, Home, "zjnu-watch:active ", 0) == WatchState.Action.None,
              "exact commands only");
        Check(!watch.Running && !watch.CanHide, "default close behavior");
        Check(watch.Receive(Home, Home + "#smart", "zjnu-watch:active", 0) == WatchState.Action.Refresh,
              "hash navigation");
        Check(watch.CanHide && watch.Receive(Home, Home, "zjnu-watch:hide", 0) == WatchState.Action.Hide,
              "active window hides");
        watch.Receive(Home, Home, "zjnu-watch:active", 10000);
        watch.Receive(Home, Home + "assets/", "zjnu-watch:idle", 20000);
        Check(watch.Running && !watch.CheckTimeout(54999), "heartbeat refresh");
        Check(watch.CheckTimeout(55000) && !watch.CanHide && watch.Running, "stale is not stopped");
        Check(!watch.CheckTimeout(60000), "warn once");
        Check(watch.Receive(Home, Home, "zjnu-watch:active", 61000) == WatchState.Action.Refresh &&
              watch.CanHide && !watch.Stale, "heartbeat resumes");
        Check(watch.Receive(Home, Home, "zjnu-watch:confirmed", 62000) == WatchState.Action.Confirmed &&
              watch.Running, "one success does not end the job");
        Check(watch.Receive(Home, Home, "zjnu-watch:idle", 63000) == WatchState.Action.Ended &&
              !watch.Running && !watch.CheckTimeout(180000), "finished job stays idle");
        watch.Receive(Home, Home, "zjnu-watch:active", 190000);
        Check(watch.Receive(Home, Home, "zjnu-watch:attention", 200000) == WatchState.Action.Attention &&
              !watch.CanHide, "requires review");
        string warning = watch.Status;
        Check(watch.Receive(Home, Home, "zjnu-watch:idle", 210000) == WatchState.Action.Refresh &&
              !watch.Running && watch.Status == warning, "end cannot obscure the warning");
        watch.Receive(Home, Home, "zjnu-watch:active", 220000);
        Check(watch.CanHide && watch.Status != warning, "fresh watch resets the warning");
        Check(watch.PageReplaced() && !watch.Running && !watch.CanHide && watch.Status == warning &&
              !watch.PageReplaced(), "a full reload ends only an active watch");
        Console.WriteLine("PASS desktop watch messages, origin, tray, heartbeat, clear and renderer recovery");
    }
}

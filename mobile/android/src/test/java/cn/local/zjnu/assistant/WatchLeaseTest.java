package cn.local.zjnu.assistant;

/** Run by build.ps1 on the host JDK, with no device, clock waits, or network. */
public final class WatchLeaseTest {
    public static void main(String[] args) {
        if (!WatchLeaseTest.class.desiredAssertionStatus()) throw new IllegalStateException("Enable assertions");
        WatchLease watch = new WatchLease();
        assert !watch.active();
        assert !watch.expire(0);
        for (long t = 0; t <= 600_000; t += 10_000) {
            assert watch.heartbeat(t);
            assert watch.active() && watch.remaining(t) == 120_000;
        }
        assert !watch.expire(719_999) && watch.remaining(719_999) == 1;
        // A queued heartbeat arrives before the timer callback after deep sleep.
        assert !watch.heartbeat(720_000);
        assert watch.expire(720_000);
        assert !watch.expire(720_001) && !watch.active();
        assert !watch.heartbeat(720_002);
        watch.reset();
        assert watch.heartbeat(720_003);
        // The timer fires first. A delayed heartbeat still cannot restart the task.
        assert watch.expire(1_000_000);
        assert !watch.heartbeat(1_000_001);
        watch.reset();
        assert watch.heartbeat(1_000_002);
        watch.reset();
        assert !watch.active() && !watch.expire(2_000_000);
        System.out.println("Watch heartbeat, timeout, explicit reset and late callbacks verified.");
    }
}

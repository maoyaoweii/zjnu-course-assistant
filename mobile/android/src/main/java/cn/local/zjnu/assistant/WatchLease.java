package cn.local.zjnu.assistant;

/** Driven by the main thread, using elapsed time including device sleep. */
final class WatchLease {
    static final long TIMEOUT_MS = 120_000;
    private long deadline;
    private boolean expired;

    boolean active() { return deadline != 0; }

    boolean heartbeat(long now) {
        // A delayed heartbeat cannot silently restart an expired watch.
        if (expired || (active() && now >= deadline)) return false;
        deadline = now + TIMEOUT_MS;
        return true;
    }

    long remaining(long now) { return Math.max(0, deadline - now); }

    boolean expire(long now) {
        if (!active() || now < deadline) return false;
        deadline = 0;
        expired = true;
        return true;
    }

    void reset() {
        deadline = 0;
        expired = false;
    }
}

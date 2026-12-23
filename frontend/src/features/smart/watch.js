// One visible watch per client. Credentials stay with the local service. Never
// store a write payload to replay after a crash, refresh or device suspension.
export const MAX_SILENCE = 120000;
export const clientType = (host = window) => host.ZjnuWatch?.setActive ? "android"
  : host.chrome?.webview?.postMessage ? "windows" : "web";
export function watchHint(type) {
  if (type === "windows") return "关闭窗口会收起到系统托盘。保持电脑唤醒并联网，退出程序会结束任务。";
  if (type === "android") return "请允许常驻通知。系统可能限制后台运行，心跳中断后请回到应用核对。";
  return "请保持此页面打开并联网。刷新、关闭或长时间休眠会结束任务。";
}

export function retryReadDelay(error, failures) {
  if ([401, 403, 409, 429].includes(error?.status)) return 0;
  if (!["smart_busy", "smart_timeout", "smart_network"].includes(error?.code)) return 0;
  return Math.min(300000, 60000 * 2 ** Math.min(failures - 1, 3));
}

export function signalWatch(event, host = window) {
  try {
    if (clientType(host) === "android") {
      if (event === "active" || event === "idle") host.ZjnuWatch.setActive(event === "active");
    } else if (clientType(host) === "windows") host.chrome.webview.postMessage("zjnu-watch:" + event);
  } catch { return false; }
  return true;
}

export function beginWatch(job, host = window, clock = Date.now) {
  let last = clock(), closed = false;
  const interrupt = () => {
    if (job.stop || closed) return;
    job.stale = true;
    job.stop = true;
    job.abortRead?.();
    job.wake?.();
  };
  const check = () => {
    const t = clock();
    if (t < last - 5000 || t - last >= MAX_SILENCE) interrupt();
  };
  const beat = () => {
    check();
    if (job.stop || closed) return;
    last = clock();
    if (!signalWatch("active",host)) interrupt();
  };
  job.checkHeartbeat = check;
  host.addEventListener("zjnu-watch-timeout", interrupt);
  host.addEventListener("pageshow", check);
  const timer = host.setInterval(beat,10000);
  beat();
  return () => {
    if (closed) return;
    closed = true;
    host.clearInterval(timer);
    host.removeEventListener("zjnu-watch-timeout", interrupt);
    host.removeEventListener("pageshow", check);
    if (job.stale || job.attention) signalWatch("attention",host);
    signalWatch("idle",host);
  };
}

// Web Locks arbitrate watches among tabs sharing a service origin. The service
// separately validates the account, selected section and original schedule.
export async function reserveWriter(locks = globalThis.navigator?.locks) {
  if (!locks?.request) return () => {};
  return new Promise((resolve, reject) => {
    locks.request("zjnu-smart-writer", {ifAvailable:true}, lock => {
      if (!lock) { reject(Error("另一个窗口正在补选，请先停止该任务。")); return; }
      return new Promise(release => resolve(release));
    }).catch(reject);
  });
}

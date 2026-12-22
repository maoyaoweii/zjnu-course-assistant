import { apiGet, apiPost } from "../../api/client.js";

export const cancelled = Symbol("stop");
export const clockEnd = Symbol("end");

export function scanId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

export function readLimit(path) {
  if (path.startsWith("/api/academic-status")) return 95000;
  if (path.startsWith("/api/grades") || path.startsWith("/api/term-timetable")) return 30000;
  return 18000;
}

const codes = {
  smart_busy: "另一项教务查询正在运行。等它完成后再试。",
  smart_timeout: "教务系统未及时响应。请重试，或只选一个课程大类。",
  smart_network: "连接教务系统中断，请检查校园网或 VPN 后重试。",
  smart_format: "返回的数据不完整或格式异常，请重试并核对选课中心。",
  smart_pagination: "教务系统的分页结果异常，请缩小范围后重试。",
  smart_session_changed: "登录账号已变化，请重新进入智能补选。",
  smart_scan_changed: "课表、查询范围或当前筛选任务已变化，请在同一窗口重新筛选。",
  session_expired: "教务登录已过期，请重新登录。",
  unauthorized: "请先登录教务系统。",
};
export function failure(error, where = "") {
  const status = Number(error?.status) || 0;
  const code = String(error?.code || "");
  let message = codes[code] || "";
  if (status === 401) message = codes.session_expired;
  else if (status === 429) message = "教务系统限制了请求频率，请稍后再试。";
  else if (status === 403) message = "当前会话没有查询权限，请重新登录并核对开放时间。";
  else if (!message && error?.name === "SyntaxError") message = "未收到有效的教务数据，请检查登录状态并重试。";
  else if (!message && (error?.name === "TypeError" || error?.name === "NetworkError")) {
    message = "读取助手服务失败，请检查本地应用和网络连接后重试。";
  }
  const detail = String(error?.message || "");
  const useful = ["smart_network", "smart_pagination", "smart_format"].includes(code);
  const safe = !/(?:<\s*[a-z!/]|https?:\/\/|(?:cookie|token|sessionid|password|authorization|bearer)|\d{11,})/i.test(detail);
  if (safe && detail && (!message || useful)) message = detail.slice(0,180);
  if (code === "smart_timeout" && /培养方案|在修课表|已修成绩|本轮已选/.test(where))
    message = "教务系统未及时响应。请检查网络或先打开相应页面刷新，稍后再试。";
  if (!message) message = "读取失败，请检查教务系统后重试。";
  const label = /^[a-z][a-z0-9_]{1,40}$/.test(code) ? code : "";
  return { where, message, code: label, status };
}

export function allowPartial(error) {
  return error instanceof Error && ![401,403,409,429].includes(error.status)
    && !["smart_session_changed","smart_scan_changed","unauthorized","session_expired"].includes(error.code);
}

// The local HTTP reader and JSON decoder share a deadline. The separate rejection
// also covers WebViews or transports that don't immediately honor AbortSignal.
export async function boundedRead(job, execute, limit) {
  const remaining = Math.min(limit, job.until - Date.now());
  if (job.stop) throw cancelled;
  if (remaining <= 0) throw clockEnd;
  const controller = new AbortController();
  let timer, cancel;
  const interrupt = new Promise((_, reject) => {
    const fail = reason => { reject(reason); controller.abort(); };
    cancel = () => fail(cancelled);
    job.abortRead = cancel;
    timer = setTimeout(() => fail(remaining < limit ? clockEnd :
      Object.assign(Error("查询超时"), {code:"smart_timeout", status:504})), remaining);
  });
  try {
    return await Promise.race([interrupt, execute(controller.signal)]);
  } finally {
    clearTimeout(timer);
    if (job.abortRead === cancel) job.abortRead = null;
  }
}

export function requestSmart(job, path, data) {
  const headers = { "X-Smart-Session": job.session, "X-Smart-Mode": job.mode, "X-Smart-Scan": job.id };
  if (data !== undefined && path !== "/api/courses/search") throw Error("仅允许查询课程目录。");
  return boundedRead(job, signal => data === undefined
    ? apiGet(path, {signal, headers}) : apiPost(path, data, {signal, headers}), readLimit(path));
}

// A stop must never interrupt an in-flight write. If even the verification times
// out, the caller marks the result uncertain and blocks any further submission.
export async function chooseOnce(payload, limit = 120000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  try { return await apiPost("/api/choose", payload, {signal:controller.signal}); }
  catch (error) {
    if (controller.signal.aborted) throw Error("提交后未能及时核实结果，请先刷新本轮已选，勿重复提交。");
    throw error;
  } finally { clearTimeout(timer); }
}

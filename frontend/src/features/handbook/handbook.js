// The public catalogue is intentionally separate from the student's account state.
let result = null;
let pending = null;
let checked = 0;
export function syncHandbooks(refresh = false) {
  if (pending) return pending;
  if (!refresh && result && Date.now() - checked < 60000) return Promise.resolve(result);
  pending = fetch("/api/handbooks" + (refresh ? "?refresh=1" : ""), { cache: "no-store" })
    .then(async response => {
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.items) || !body.items.length)
        throw Error(body.error || "未获取到可用的选课手册。");
      checked = Date.now();
      result = body;
      return body;
    }).finally(() => { pending = null; });
  return pending;
}

export function startHandbookSync() {
  const period = 6 * 3600000;
  let timer, generation = 0;
  const sync = () => {
    const current = ++generation;
    clearTimeout(timer);
    if (document.hidden) return;
    const remaining = checked + (result?.stale ? 15 * 60000 : period) - Date.now();
    if (remaining > 0 && remaining <= period) {
      timer = setTimeout(sync, remaining);
      return;
    }
    // Start the interval on completion so network latency cannot skip a refresh.
    const schedule = delay => {
      if (current === generation) timer = setTimeout(sync, delay);
    };
    syncHandbooks().then(data => schedule(data.stale ? 15 * 60000 : period))
      .catch(() => schedule(15 * 60000));
  };
  sync();
  document.addEventListener("visibilitychange", sync);
}

export function queryText(value) {
  return String(value).normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}
export function pageNumber(input, pages) {
  const value = Number(input);
  return Number.isSafeInteger(value) && value >= 1 && value <= pages ? value : null;
}

export async function fetchHandbook(id, signal) {
  const response = await fetch("/api/handbooks/pdf?id=" + encodeURIComponent(id), { signal, cache: "no-store" });
  if (!response.ok) {
    const message = await response.json().catch(() => ({}));
    throw Error(message.error || "手册下载失败，请检查网络后重试。");
  }
  const blob = await response.blob();
  if (blob.type !== "application/pdf" || !blob.size) throw Error("手册格式不正确，请重新同步。");
  return blob;
}

export function exportHandbook(item, blob) {
  const a = document.createElement("a");
  a.dataset.handbookId = item.id;
  a.download = "浙师大选课手册-" + item.year + "-" + item.term + ".pdf";
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

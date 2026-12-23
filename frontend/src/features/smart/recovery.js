import { clientType, signalWatch } from "./watch.js";
import { scanId } from "./transport.js";
import { signature, validateFilters } from "./engine.js";

const owns = "zjnu-watch:";
const bytes = text => new TextEncoder().encode(text);
const digest = async (text, crypto) => Array.from(new Uint8Array(
  await crypto.subtle.digest("SHA-256",bytes(text))),n=>n.toString(16).padStart(2,"0")).join("");

// Store only the scope already confirmed by the user, in the desktop process.
// No login token, fresh operation ID, submitted payload, or raw course record.
export async function checkpoint(job, form, table, selected, locked, removed, previous, next, host = window) {
  if (clientType(host)!=="windows" || !host.crypto?.subtle) return;
  const [identity, timetable] = await Promise.all([
    digest(job.session,host.crypto),digest(signature(table),host.crypto)
  ]);
  if (job.stop || job.writing) return;
  const message = JSON.stringify({
    identity, timetable, form, selected, locked:[...locked],
    removed:removed.filter(k=>k.startsWith("[")),
    previous:previous.map(({courseName,kchId,classNo,creditValue})=>({courseName,kchId,classNo,creditValue})),
    next, until:job.until, version:1
  });
  if (bytes(message).length>262144) return;
  host.chrome.webview.postMessage(owns+"checkpoint:"+message);
  job.saved = true;
}

export function clearCheckpoint(job, host = window) {
  if (!job.saved) return;
  const bridge=host.chrome.webview, nonce=scanId();
  return new Promise((resolve,reject)=>{
    function end(ok) {
      host.clearTimeout(timeout);
      bridge.removeEventListener("message",receive);
      if (ok) { job.saved=false; resolve(); }
      else reject(Error("未收到桌面保活确认，已停止补选。请核对课表后再试。"));
    }
    function receive(e) {
      if (e.data===owns+"cleared:"+nonce) end(true);
    }
    const timeout=host.setTimeout(()=>end(false),5000);
    bridge.addEventListener("message",receive);
    try { bridge.postMessage(owns+"clear:"+nonce); } catch { end(false); }
  });
}

export async function validateRecovery(raw, session, table, now=Date.now(), host=window) {
  if (!session || typeof raw!=="string" || bytes(raw).length>262144) throw Error("无法读取恢复记录");
  const saved=JSON.parse(raw);
  if (saved.version!==1 || !(Number.isSafeInteger(saved.until) && Number.isSafeInteger(saved.next)) ||
    saved.until <= now || saved.next > saved.until || now - saved.next > 120000 ||
    saved.until - now > 480*60000 || saved.next - now > 300000 ||
    !table || !Array.isArray(table.entries) || table.partial ||
    !Array.isArray(saved.previous) || !Array.isArray(saved.selected) || !Array.isArray(saved.removed) || !Array.isArray(saved.locked) ||
    typeof saved.form?.manual!=="boolean" || (saved.form.manual && !saved.selected.length) ||
    saved.previous.some(c=>!c.kchId || !(Number(c.creditValue)>0) || !table.entries.some(e=>
      e.kchId===c.kchId && e.classNo===c.classNo && String(e.sxbj)==="1")) ||
    saved.identity!==await digest(session,host.crypto) ||
    saved.timetable!==await digest(signature(table),host.crypto)) throw Error("无法验证上次任务");
  validateFilters(saved.form);
  saved.choices=saved.selected.map(key=>{
    const [categoryId,kchId,jxbId,classNo]=JSON.parse(key);
    if (!categoryId || !kchId || !jxbId || !classNo) throw Error("无效的选班记录");
    return {key,c:{categoryId,kchId,jxbId,classNo}};
  });
  return saved;
}

export function listenForRecovery(account, current, restore, fail, host=window) {
  if (!account?.authenticated || !account.smartSession || clientType(host)!=="windows") return;
  const bridge=host.chrome.webview;
  if(!bridge.addEventListener) return;
  let disposed=false, received=false;
  async function receive(event) {
    const prefix=owns+"resume:";
    if (received || typeof event.data!=="string" || !event.data.startsWith(prefix)) return;
    received=true;
    try {
      const snapshot=current();
      const saved=await validateRecovery(event.data.slice(prefix.length),account.smartSession,snapshot,Date.now(),host);
      if (disposed || current()!==snapshot) throw Error();
      restore(saved);
    } catch {
      if (!disposed) fail();
      signalWatch("attention",host);signalWatch("idle",host);
    }
  }
  bridge.addEventListener("message",receive);
  signalWatch("ready",host);
  return ()=>{ disposed=true;bridge.removeEventListener("message",receive); };
}

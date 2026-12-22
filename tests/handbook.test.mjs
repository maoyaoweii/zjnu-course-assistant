import test from "node:test";
import assert from "node:assert/strict";
import { pageNumber, queryText } from "../frontend/src/features/handbook/handbook.js";

// The module keeps a per-window catalogue. Each test gets an isolated instance.
// Every request is handled in memory, including error and retry paths.
let sequence = 0;
async function windowWith(t, ...replies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    assert.ok(replies.length, "unexpected extra request: " + url);
    const next = replies.shift();
    return typeof next === "function" ? next(options) : next;
  });
  const api = await import("../frontend/src/features/handbook/handbook.js?window=" + (++sequence));
  return { api, calls };
}

const catalogue = id => ({ items: [{ id, year: "2026", term: "2" }] });
const json = (body, status = 200) => Response.json(body, { status });
const bytes = "%PDF-1.7\n%fixture\n%%EOF\n";
const file = (text = bytes, mime = "application/pdf") =>
  new Response(text, { headers: { "Content-Type": mime } });

test("handbook queries normalize full-width characters, mixed case and whitespace", () => {
  assert.equal(queryText(" 浙师　　大\nＡｂＣ ０４\t ２  "), "浙师大ABC042");
  assert.equal(queryText("课程（一）"), queryText("课 程(一)"));
  assert.equal(queryText(" \t\n"), "");
  assert.equal(queryText(103), "103");
});

test("handbook page entry accepts the inclusive bounds and rejects invalid indexes", () => {
  assert.equal(pageNumber(" 01 ", 35), 1);
  assert.equal(pageNumber(35, 35), 35);
  assert.equal(pageNumber("16", 35), 16);
  for (const value of ["", "  ", "0", -1, "2.5", "3页", 36, NaN, Infinity, undefined]) {
    assert.equal(pageNumber(value, 35), null, String(value));
  }
  assert.equal(pageNumber(1, 0), null);
  assert.equal(pageNumber(Number.MAX_SAFE_INTEGER + 1, Infinity), null);
});

test("simultaneous catalogue readers and refresh clicks share one in-flight request", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { api, calls } = await windowWith(t, () => gate);
  const first = api.syncHandbooks();
  const later = api.syncHandbooks();
  const manual = api.syncHandbooks(true);
  assert.equal(first, later);
  assert.equal(first, manual);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/handbooks");
  assert.equal(calls[0].options.cache, "no-store");
  release(json(catalogue("101")));
  const results = await Promise.all([first, later, manual]);
  assert.deepEqual(results, Array(3).fill(catalogue("101")));
});

test("manual sync refreshes a warm cache and restarts the one-minute cache period", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const { api, calls } = await windowWith(t, json(catalogue("101")), json(catalogue("102")), json(catalogue("103")));
  assert.deepEqual(await api.syncHandbooks(), catalogue("101"));
  now += 30000;
  assert.deepEqual(await api.syncHandbooks(), catalogue("101"));
  assert.deepEqual(await api.syncHandbooks(true), catalogue("102"));
  now += 59999;
  assert.deepEqual(await api.syncHandbooks(), catalogue("102"));
  assert.equal(calls.length, 2);
  now++;
  assert.deepEqual(await api.syncHandbooks(), catalogue("103"));
  assert.deepEqual(calls.map(c => c.url), ["/api/handbooks", "/api/handbooks?refresh=1", "/api/handbooks"]);
  assert.ok(calls.every(c => c.options.cache === "no-store"));
});

test("a failed refresh preserves the last good catalogue and allows a new request", async t => {
  const { api, calls } = await windowWith(t, json(catalogue("201")),
    json({ error: "手册暂时不可用" }, 503), json(catalogue("202")));
  await api.syncHandbooks();
  await assert.rejects(api.syncHandbooks(true), /手册暂时不可用/);
  assert.deepEqual(await api.syncHandbooks(), catalogue("201"));
  assert.deepEqual(await api.syncHandbooks(true), catalogue("202"));
  assert.equal(calls.length, 3);
});

test("catalogue HTTP and empty payload failures do not become cached successes", async t => {
  const { api, calls } = await windowWith(t, json(catalogue("101"), 502), json({ items: [] }),
    json({ items: "error" }), new Response("bad json"), () => { throw Error("offline"); }, json(catalogue("102")));
  for (let i = 0; i < 3; i++) await assert.rejects(api.syncHandbooks(), /未获取到可用的选课手册/);
  await assert.rejects(api.syncHandbooks(), SyntaxError);
  await assert.rejects(api.syncHandbooks(), /offline/);
  assert.deepEqual(await api.syncHandbooks(), catalogue("102"));
  assert.equal(calls.length, 6);
});

test("background catalogue sync skips hidden windows and runs on returning after six hours", async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  const doc = new EventTarget();
  doc.hidden = true;
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else delete globalThis.document;
  });
  const period = 6 * 3600000;
  let now = 1_800_000_000_000, tick;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    assert.ok(delay > 0 && delay <= period);
    tick = fn;
  });
  const { api, calls } = await windowWith(t, json(catalogue("301")), json(catalogue("302")));
  api.startHandbookSync();
  assert.equal(tick, undefined);
  assert.equal(calls.length, 0);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls.length, 1);
  assert.deepEqual(await api.syncHandbooks(), catalogue("301"));
  now += period - 1;
  tick();
  assert.equal(calls.length, 1);
  doc.hidden = true;
  now += 2;
  tick();
  assert.equal(calls.length, 1);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls.length, 2);
  assert.deepEqual(await api.syncHandbooks(), catalogue("302"));
});

test("PDF fetch only uses the local endpoint, escapes ID and preserves abort signal", async t => {
  const { api, calls } = await windowWith(t, file());
  const controller = new AbortController();
  const blob = await api.fetchHandbook("123&v=2/ #", controller.signal);
  assert.equal(blob.type, "application/pdf");
  assert.equal(await blob.text(), bytes);
  assert.equal(calls[0].url, "/api/handbooks/pdf?id=123%26v%3D2%2F%20%23");
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[0].options.cache, "no-store");
});

test("PDF fetch surfaces server errors and falls back for non-JSON error pages", async t => {
  const { api } = await windowWith(t, json({ error: "手册编号不存在" }, 404),
    new Response("<html>offline</html>", { status: 502 }));
  await assert.rejects(api.fetchHandbook("99"), /手册编号不存在/);
  await assert.rejects(api.fetchHandbook("99"), /手册下载失败/);
});

test("a successful HTTP status cannot turn HTML or an empty response into a PDF", async t => {
  const { api } = await windowWith(t, file("<html>not a PDF</html>", "text/html"), file(""));
  await assert.rejects(api.fetchHandbook("98"), /手册格式不正确/);
  await assert.rejects(api.fetchHandbook("98"), /手册格式不正确/);
});

test("aborted PDF requests do not start a second fetch", async t => {
  const { api, calls } = await windowWith(t, ({ signal }) => signal.throwIfAborted());
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(api.fetchHandbook("102", controller.signal), { name: "AbortError" });
  assert.equal(calls.length, 1);
});

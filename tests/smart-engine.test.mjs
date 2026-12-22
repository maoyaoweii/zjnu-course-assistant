import test from "node:test";
import assert from "node:assert/strict";
import { defaults, discover, assemble, submitPlan, readProfile, signature, stamp } from "../frontend/src/features/smart/engine.js";

// In-memory school responses. No fetch, shared state, login data, or real requests.
const categories = [{ id: 0, name: "主修课程" }, { id: 2, name: "通识选修课" }];
const course = (kchId, courseName, categoryId = 2) => ({ kchId, courseName, categoryId, creditValue: 1 });
const film = course("000000X121A117", "影视鉴赏");
const music = course("000000X121A119", "中外钢琴音乐鉴赏");
const theatre = course("000000X121A114", "戏剧鉴赏");
const workshop = course("000000X121C085", "皮艺入门与创作");
const painting = course("000000X121A019", "中国名画鉴赏");
const lab = course("X1", "光学实验", 0), coding = course("X2", "计算方法", 0);
const profile = {
  status: { complete: true, nodes: [{ id: "main", requiredCredit: 120, earnedCredit: 20, children: [
    { id: "art", name: "通识一般课程-艺术素养类", isLeaf: true, requiredCredit: 2, earnedCredit: 0, courses: [] },
    { id: "major", name: "实验", isLeaf: true, requiredCredit: 1, earnedCredit: 0,
      courses: [{ ...lab, name: lab.courseName, statusType: "not_started" }] },
  ] }] }, grades: [], lessons: [],
};
function section(row, day, more = {}) {
  return { ...row, classNo: "0" + day, jxbId: "class-" + day, doJxbId: "submit-" + day, capacity: 30,
    selectedCount: 12, teacherName: "示例教师", location: "模拟楼",
    sksj: "星期" + "一二三四五六日"[day - 1] + "第3节{1周}", slots: [[1, day, 3]], ...more };
}
const a = section(film, 1), b = section(music, 2), c = section(theatre, 3);
const confirmed = (row, extra = {}) => ({ ...row, name: row.courseName, sxbj: "1", ...extra });
const table = (...entries) => ({ entries, currentCredit: entries.reduce((n, r) => n + r.creditValue, 0), maxCredit: 20 });
const filters = (overrides = {}) => ({ ...defaults, ...overrides });

function scanner({ current = table(), pages, classes } = {}) {
  const queries = [], details = [];
  const byPage = pages || { 0: [[lab, coding]], 2: [[film, painting], [film, music, theatre, workshop]] };
  const byCourse = classes || [a, b, c, section(workshop, 4), section(lab, 5), section(coding, 6)];
  return {
    queries, details, note() {}, table(t) { assert.equal(t, current); },
    async get(path) {
      if (path === "/api/timetable?refresh=1") return current;
      const url = new URL(path, "https://fixture.invalid");
      assert.equal(url.pathname, "/api/classes");
      assert.equal(url.searchParams.get("refresh"), "1");
      const kchId = url.searchParams.get("kch_id");
      details.push(kchId);
      return { kchId, classes: byCourse.filter(row => row.kchId === kchId) };
    },
    async post(path, payload) {
      assert.equal(path, "/api/courses/search");
      const { categoryId, page } = payload;
      assert.deepEqual(payload.filters, { hasCapacity: ["1"], timeConflict: ["0"] });
      queries.push([categoryId, page]);
      return { categoryId, page, nextPage: page + 1, hasMore: page < byPage[categoryId].length,
        courses: byPage[categoryId][page - 1] };
    },
    choose() { assert.fail("discovery must be read-only"); },
  };
}

test("readProfile requires complete results for the selected term", async () => {
  const io = { note() {}, async get(path) {
    const url = new URL(path, "https://fixture.invalid");
    if (url.pathname === "/api/academic-status") return profile.status;
    if (url.pathname === "/api/grades") return { source: "transcript", items: [] };
    assert.equal(url.pathname, "/api/term-timetable");
    return { items: [], ...Object.fromEntries(url.searchParams) };
  } };
  assert.equal((await readProfile(io)).fallback, false);
  await assert.rejects(readProfile({ ...io, get: async () => ({ ...profile.status, partial: true }) }));
  await assert.rejects(readProfile({ ...io, get: async path => path.includes("term-timetable")
    ? { year: "1999", term: "1", items: [] } : io.get(path) }));
});

test("discovery pages through general electives once and includes only verified art appreciation courses", async () => {
  const io = scanner();
  const scan = await discover(io, filters(), categories, profile);
  assert.deepEqual(io.queries, [[2, 1], [2, 2]]);
  assert.deepEqual(io.details, [film.kchId, music.kchId, theatre.kchId]);
  assert.equal(scan.offered, 5);
  assert.equal(scan.matched, 3);
  assert.equal(assemble(scan, filters()).credits, 2);
  assert.equal(assemble(scan, filters({ strategy: "all" })).chosen.length, 3);
  const alt = assemble(scan, filters(), [a.doJxbId]);
  assert.equal(alt.chosen.length, 2);
  assert.ok(!alt.chosen.includes(a) && alt.chosen.every(s => s.doJxbId !== a.doJxbId));
  const allArt = await discover(scanner(), filters({ mode: "arts" }), categories, profile);
  assert.equal(allArt.matched, 4);
});

test("plan group and custom keyword searches use precise category scope including category zero", async () => {
  const plan = await discover(scanner(), filters({ mode: "plan", groupId: "major" }), categories, profile);
  assert.deepEqual(plan.sections.map(s => s.kchId), [lab.kchId]);
  const io = scanner();
  const options = filters({ mode: "custom", query: " Ｘ２ ， 光学 ", exclude: "方法", category: "0" });
  const scan = await discover(io, options, categories, profile);
  assert.deepEqual(io.queries, [[0, 1]]);
  assert.deepEqual(scan.sections.map(s => s.kchId), [lab.kchId]);
  await assert.rejects(discover(io, filters({ mode: "custom", query: "，" }), categories, profile));
  await assert.rejects(discover(io, filters({ maxCourses: "-1" }), categories, profile));
  assert.equal(io.queries.length, 1);
});

test("grades, excluded rooms and inconsistent section credits never reach the plan", async () => {
  const io = scanner({ classes: [a, { ...b, location: "远校区" }, { ...c, creditValue: 2 }] });
  const scan = await discover(io, filters({ exclude: "远校区" }), categories, {
    ...profile, grades: [{ name: film.courseName, kchId: film.kchId, statusType: "passed" }],
  });
  assert.deepEqual(io.details, [music.kchId, theatre.kchId]);
  assert.equal(scan.ignored.length, 3);
  assert.deepEqual(assemble(scan, filters()).chosen, []);
});

test("monitoring deducts earlier successes from count and credit limits and stops querying once covered", async () => {
  const io = scanner({ current: table(confirmed(a)) });
  const all = filters({ strategy: "all", maxCourses: "2", maxCredits: "2" });
  const scan = await discover(io, all, categories, profile, [a]);
  assert.equal(scan.needs.groups.find(g => g.id === "art").remaining, 1);
  assert.deepEqual(io.details, [music.kchId, theatre.kchId]);
  assert.equal(assemble(scan, all, [], [a]).chosen.length, 1);
  assert.equal(assemble(scan, { ...all, maxCredits: "1.5" }, [], [a]).chosen.length, 0);
  assert.equal(assemble(scan, { ...all, maxCourses: "" }, [], [a, b]).done, true);
  assert.equal(assemble(scan, { ...all, maxCredits: "" }, [], [a, b]).done, true);
  const full = scanner({ current: table(confirmed(a), confirmed(b)) });
  for (const f of [filters(), all]) {
    const result = await discover(full, f, categories, profile, [a, b]);
    assert.equal(assemble(result, f, [], [a, b]).done, true);
  }
  assert.deepEqual(full.queries, []);
});

test("malformed pagination, invalid timetable and partial profiles abort before reading classes", async () => {
  const io = scanner();
  io.post = async () => ({ courses: [film], hasMore: true, nextPage: 1 });
  await assert.rejects(discover(io, filters(), categories, profile));
  await assert.rejects(discover(scanner({ current: { entries: [] } }), filters(), categories, profile));
  await assert.rejects(discover(io, filters(), categories, { ...profile, status: { ...profile.status, partial: true } }));
  assert.deepEqual(io.details, []);
});

function writer(replies, stopAfter = Infinity) {
  const writes = [], events = [], tables = [];
  return {
    writes, events, tables, uncertainCount: 0, note() {},
    table(t) { tables.push(t); },
    ensure() { if (writes.length >= stopAfter) throw Error("已取消"); },
    async choose(payload) {
      writes.push(payload);
      const reply = replies[writes.length - 1];
      if (reply instanceof Error) throw reply;
      return reply;
    },
    uncertain() { this.uncertainCount++; },
    record(row, status) { events.push([row.kchId, status]); },
  };
}
const accepted = (...items) => ({ ok: true, timetable: table(...items.map(row => confirmed(row))) });
const run = (io, rows = [a, b], before = table()) => submitPlan(io, rows, before, "fixture-session");

test("submitPlan sends each exact approved class once, then verifies it and updates the next request", async () => {
  const io = writer([accepted(a), accepted(b, a)]);
  const result = await run(io);
  assert.deepEqual(io.writes.map(w => w.doJxbId), [a.doJxbId, b.doJxbId]);
  assert.deepEqual(io.events, [[a.kchId, "success"], [b.kchId, "success"]]);
  assert.equal(io.uncertainCount, 0);
  assert.deepEqual(io.writes[0].smartSelection.enrolled, []);
  assert.equal(io.writes[1].smartSelection.currentCredit, 1);
  assert.deepEqual(io.writes[1].smartSelection.enrolled, stamp(table(confirmed(a))));
  assert.equal(io.writes[1].smartSelection.session, "fixture-session");
  assert.equal(io.writes[1].smartSelection.classNo, b.classNo);
  assert.deepEqual(result.taken, [a, b]);
  assert.equal(signature(result.table), signature(table(confirmed(a), confirmed(b))));
});

test("already occupied classes, duplicate choices, missing sessions and cancellation avoid additional writes", async () => {
  for (const before of [table(confirmed(a)), table(confirmed(a, { sxbj: "0" }))]) {
    const io = writer([]);
    await assert.rejects(run(io, [a], before));
    assert.equal(io.writes.length, 0);
  }
  const missing = writer([]);
  await assert.rejects(submitPlan(missing, [a], table(), ""));
  assert.equal(missing.writes.length, 0);
  const duplicate = writer([accepted(a)]);
  await assert.rejects(run(duplicate, [a, a]));
  assert.equal(duplicate.writes.length, 1);
  for (const count of [0, 1]) {
    const io = writer([accepted(a)], count);
    await assert.rejects(run(io), /已取消/);
    assert.equal(io.writes.length, count);
    assert.equal(io.events.length, count);
  }
});

for (const [label, response, state] of [
  ["network error", Error("offline transport"), "uncertain"],
  ["ambiguous response", { ok: true, uncertain: true, timetable: table() }, "uncertain"],
  ["missing timetable", { ok: true }, "uncertain"],
  ["incomplete timetable", { ok: true, timetable: { entries: [confirmed(a)] } }, "uncertain"],
  ["success without the class", { ok: true, timetable: table() }, "uncertain"],
  ["wrong class of same course", accepted({ ...a, classNo: "other" }), "uncertain"],
  ["unexpected screening state", { ok: true, timetable: table(confirmed(a, { sxbj: "unknown" })) }, "uncertain"],
  ["rejected despite class appearing", { ...accepted(a), ok: false }, "uncertain"],
  ["explicit rejection", { ok: false, timetable: table() }, "failed"],
  ["awaiting school screening", { ok: true, timetable: table(confirmed(a, { sxbj: "0" })) }, "pending"],
]) {
  test("submitPlan stops without retries on " + label, async () => {
    const io = writer([response]);
    await assert.rejects(run(io));
    assert.equal(io.writes.length, 1);
    assert.deepEqual(io.events, [[a.kchId, state]]);
    if (state === "uncertain") assert.ok(io.uncertainCount > 0);
  });
}

test("unexpected changes to other selections or total credits pause all subsequent submissions", async () => {
  for (const reply of [
    accepted(a, c), { ok: true, timetable: { ...table(confirmed(a)), currentCredit: 2 } },
    accepted({ ...a, sksj: "星期四第3节{1周}" }),
    { ok: true, timetable: { ...table(confirmed(a)), maxCredit: 12 } },
    { ok: true, timetable: { ...table(confirmed(a, { creditValue: 2 })), currentCredit: 1 } },
  ]) {
    const io = writer([reply]);
    await assert.rejects(run(io));
    assert.equal(io.writes.length, 1);
    assert.ok(io.uncertainCount > 0);
  }
});

test("the server can reject a specific class before writing without marking the result uncertain",async()=>{
  const io=writer([Object.assign(Error("教学班已满"),{code:"smart_preflight",status:400})]);
  await assert.rejects(submitPlan(io,[a,b],table(),"fixture-session"),/未提交.*教学班已满/);
  assert.equal(io.writes.length,1);
  assert.equal(io.writes[0].smartSelection.jxbId,a.jxbId);
  assert.equal(io.uncertainCount,0);
  assert.deepEqual(io.events,[[a.kchId,"failed"]]);
});

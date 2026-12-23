import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assemble, defaults, discover, submitPlan, validateFilters } from "../frontend/src/features/smart/engine.js";
import { individualChoices, planSections } from "../frontend/src/features/smart/planner.js";
import { loadPlannerKernel } from "../frontend/src/features/smart/plannerKernel.js";

const table = { maxCredit: 20, currentCredit: 0, entries: [] };
const section = (id, day, extra = {}) => ({
  kchId: id, courseName: "课程" + id, classNo: id, jxbId: "班" + id, doJxbId: "选" + id,
  slots: [[1, day, 3]], sksj: "周" + day + "第3节{1周}", timeComplete: true,
  capacity: 30, selectedCount: 10, creditValue: 1, ...extra,
});

test("hard weekday filters cover every meeting, blocked period and incomplete time", () => {
  const good = section("good", 7, { slots: [[1, 7, 3], [2, 2, 4]], sksj: "周天第3节{1周},星期二第4节{2周}" });
  const input = [
    good, section("outside", 2, { slots: [[1, 2, 3], [2, 5, 3]] }),
    section("blocked", 4), section("late", 2, { slots: [[1, 2, 3], [3, 2, 13]] }),
    section("incomplete", 2, { timeComplete: false }), section("missing", 2, { slots: [] }),
    section("partial", 2, { sksj: "周二第3节{1周}，周五第4节{2周}" }),
  ];
  const filters = { allowedDays: [2, 4, 7], blockedDays: [4], blockedPeriods: [13] };
  const result = planSections(input, table, filters);
  assert.deepEqual(result.chosen, [good]);
  assert.deepEqual(individualChoices(input, table, filters), [good]);
  assert.match(result.skipped[0].reason, /星期/);
  assert.deepEqual(individualChoices(input, table, { allowedDays: [] }), input.slice(0, 4));
});

test("invalid time filters cannot trigger a search or leave actionable cached rows", async () => {
  assert.deepEqual([defaults.preferredDay, defaults.allowedDays, defaults.manual], [0, [], false]);
  validateFilters({ ...defaults, preferredDay: 7, allowedDays: [7], blockedPeriods: [13] });
  for (const bad of [
    { preferredDay: -1 }, { preferredDay: 8 }, { preferredDay: "1" }, { preferredDay: 1.5 },
    { preferredDay: 1, allowedDays: [2] }, { preferredDay: 1, blockedDays: [1] },
    { allowedDays: [1], blockedDays: [1] }, { allowedDays: [0] }, { allowedDays: "2" },
    { blockedDays: [8] }, { blockedPeriods: [14] }, { blockedPeriods: [1.5] },
  ]) {
    await assert.rejects(discover({}, { ...defaults, ...bad }), /星期|节次/);
    assert.equal(planSections([section("A", 2)], table, bad).available.length, 0);
  }
});

test("preferred day follows count, credit coverage and required courses, then teacher and seats break ties", () => {
  const settings = { preferredDay: 2, preferredTeacher: "甲", maxCourses: 1 };
  const day = section("day", 2, { selectedCount: 29 });
  const teacher = section("teacher", 3, { teacherName: "甲", capacity: 200 });
  const both = section("both", 2, { teacherName: "甲", selectedCount: 29 });
  const more = section("more", 2, { teacherName: "甲" });
  const pick = rows => planSections(rows, table, settings).chosen;
  assert.deepEqual(pick([teacher, day]), [day]);
  assert.deepEqual(pick([teacher, day, both]), [both]);
  assert.deepEqual(pick([teacher, day, both, more]), [more]);
  const required = { ...teacher, priority: 1 };
  assert.deepEqual(pick([day, required]), [required]);
  const gap = { ...teacher, groupId: "need", creditValue: 2 };
  assert.deepEqual(planSections([day, gap], table, { ...settings, groupLimits: { need: 2 } }).chosen, [gap]);
  const clash = { ...day, slots: [[1, 2, 3], [1, 3, 3], [1, 4, 3]] };
  const other = section("other", 4);
  assert.deepEqual(planSections([clash, teacher, other], table, { ...settings, maxCourses: 2 }).chosen, [teacher, other]);
});

test("one preferred weekday outweighs multiple teacher matches in both JS and Rust", async () => {
  // Greedy seeds pick X and a teacher match. Both solvers must replace X
  // with two compatible Tuesday sections despite losing both teacher matches.
  const x = section("X", 2, { teacherName: "甲", slots: [[1, 2, 3], [1, 2, 4]], sksj: "周二第3-4节{1周}" });
  const a = section("A", 2), b = section("B", 2, { slots: [[1, 2, 4]], sksj: "周二第4节{1周}" });
  const rows = [x, a, b, ...["C", "D", "E"].map(id => section(id, 3, { teacherName: "甲" }))];
  const filters = { maxCourses: 2, preferredDay: 2, preferredTeacher: "甲" };
  const js = planSections(rows, table, filters);
  assert.equal(js.solver, "js");
  assert.deepEqual(js.chosen, [a, b]);
  const bytes = await readFile(new URL("../frontend/src/features/smart/planner.wasm", import.meta.url));
  assert.equal(await loadPlannerKernel(bytes), true);
  assert.deepEqual(planSections(rows, table, filters), { ...js, solver: "rust" });
});

const arts = { ...defaults, mode: "arts", strategy: "all" };
const categories = [{ id: 0, name: "主修课程" }, { id: 2, name: "通识选修课" }];
const film = section("000000X121A117", 1, { courseName: "影视鉴赏" });
const craft = section("000000X121C085", 2, { courseName: "皮艺入门与创作" });
const profile = { grades: [], lessons: [], status: { complete: true, nodes: [
  { id: "art", name: "艺术素养", isLeaf: true, requiredCredit: 1, earnedCredit: 1, courses: [] },
] } };
function school(rows, allowPartial = false) {
  const requests = [], checked = [];
  const courses = new Map(rows.map(({ kchId, courseName, creditValue }) => [kchId, { kchId, courseName, creditValue }]));
  return {
    requests, checked, allowPartial, note() {}, table() {},
    async post(path, { categoryId, filters }) {
      assert.equal(path, "/api/courses/search");
      assert.equal(categoryId, 2);
      requests.push(filters);
      return { courses: [...courses.values()], hasMore: false };
    },
    async get(path) {
      if (path === "/api/timetable?refresh=1") return table;
      const id = new URLSearchParams(path.split("?")[1]).get("kch_id");
      checked.push(id);
      return { classes: rows.filter(c => c.kchId === id) };
    },
  };
}

test("all arts works after the gap closes without widening plan mode or repeating courses", async () => {
  const rows = [film, craft, section("unknown", 3, { courseName: "艺术鉴赏" })];
  for (const f of [{ ...arts, strategy: "needed" }, { ...arts, mode: "plan" }]) {
    const io = school(rows);
    const scan = await discover(io, f, categories, profile);
    assert.equal(assemble(scan, f).done, true);
    assert.deepEqual(io.requests, []);
  }
  const scan = await discover(school(rows), arts, categories, profile);
  assert.deepEqual(assemble(scan, arts).chosen.map(c => c.kind), ["art", "art"]);
  assert.deepEqual(assemble(scan, { ...arts, mode: "art" }).chosen.map(c => c.kchId), [film.kchId]);
  assert.deepEqual(assemble(scan, { ...arts, mode: "plan" }).chosen, []);
  assert.deepEqual(assemble(scan, arts, [], [film]).chosen.map(c => c.kchId), [craft.kchId]);
  for (const [extra, previous] of [
    [{ grades: [{ name: "影视 鉴赏", statusType: "passed" }] }, []],
    [{ lessons: [{ code: film.kchId }] }, []],
    [{}, [film]],
  ]) {
    const io = school(rows);
    await discover(io, arts, categories, { ...profile, ...extra }, previous);
    assert.deepEqual(io.checked, [craft.kchId]);
  }
});

test("art restrictions are excluded before manual selection or submission", async () => {
  const restricted = ["美术专业禁选", "仅限音乐学院", "限选条件待核对", "面向绘画专业", "限金华校区",
    "须具备钢琴基础", "不限专业，需有绘画基础", "指定大一学生"].map(remark => ({ ...film, remark }));
  const io = school([...restricted, { ...craft, remark: "不限专业" }], true);
  const scan = await discover(io, { ...arts, manual: true }, categories, profile);
  assert.deepEqual(scan.sections.map(c => c.kchId), [craft.kchId]);
  assert.equal(scan.ignored.length, restricted.length);
  assert.ok(scan.ignored.every(item => item.reason.includes("禁限选")));
  await assert.rejects(submitPlan({ ensure() {} }, restricted, table, "session"), /禁限选/);
});

test("ordinary art notes stay visible and never waive incomplete meeting checks", async () => {
  const notes = ["离线模拟", "自备教材，材料费自理", "使用学习通线上平台", "不限专业", "无专业限制", "面向全校学生"];
  const rows = notes.map((remark, i) => ({ ...film, remark, classNo: String(i), jxbId: "c" + i, doJxbId: "s" + i }));
  const scan = await discover(school([...rows, { ...craft, remark: "学习通", slots: [], timeComplete: false }]),
    arts, categories, profile);
  assert.deepEqual(assemble(scan, arts).available.map(c => c.remark), notes);
});

test("only manual preview requests full classes and they can never be submitted while full", async () => {
  for (const manual of [true, false]) for (const preview of [true, false]) {
    const io = school([{ ...film, selectedCount: film.capacity }], preview);
    const f = { ...arts, manual };
    const scan = await discover(io, f, categories, profile);
    assert.equal(scan.includeFull, manual && preview);
    assert.deepEqual(io.requests, [manual && preview ? {} : { hasCapacity: ["1"] }]);
    assert.equal(scan.sections.length, 1);
    assert.deepEqual(assemble(scan, f).available, []);
  }
});

test("success is recorded only after checking the refreshed class, time, credit and other rows", async () => {
  const entry = { ...film, sxbj: "1", doJxbId: "rotated" };
  const old = { ...craft, sxbj: "1" };
  const before = { ...table, currentCredit: 1, entries: [old] };
  const rotated = { ...old, doJxbId: "also-rotated" };
  const after = { ...table, currentCredit: 2, entries: [entry, rotated] };
  for (const change of [
    { currentCredit: 3 }, { maxCredit: 30 }, { entries: [entry] },
    { entries: [entry, { ...old, sxbj: "0" }] }, { entries: [entry, { ...old, jxbId: "different" }] },
    { entries: [{ ...entry, jxbId: "wrong" }, old] }, { entries: [{ ...entry, creditValue: null }, old] },
    { entries: [{ ...entry, timeComplete: false }, old] }, { entries: [{ ...entry, sksj: "" }, old] }, null,
  ]) {
    const events = [];
    const io = {
      ensure() {}, note() {}, table() { events.push("read"); }, uncertain() { events.push("stop"); },
      record(_, status) { events.push(status); },
      async choose(payload) {
        events.push("write");
        assert.equal(payload.smartSelection.remark, "");
        return { ok: true, timetable: { ...after, ...change } };
      },
    };
    const result = submitPlan(io, [film], before, "session");
    if (change) await assert.rejects(result);
    else assert.deepEqual((await result).taken, [film]);
    assert.deepEqual(events, ["write", "read", ...(change ? ["stop", "uncertain"] : ["success"])]);
  }
});

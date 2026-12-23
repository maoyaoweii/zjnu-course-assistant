import test from "node:test";
import assert from "node:assert/strict";
import { assemble, constraints, defaults, discover, modes, submitPlan, validateFilters } from "../frontend/src/features/smart/engine.js";
import { individualChoices, planSections } from "../frontend/src/features/smart/planner.js";
import { manualPool, pickKey, selectedPlan } from "../frontend/src/features/smart/picking.js";
import { isOnlineClass, matchesTimeSlots, slotSummary, validateSlots } from "../frontend/src/features/smart/slots.js";
import { explainEmpty } from "../frontend/src/features/smart/diagnostics.js";

const table = { entries: [], currentCredit: 0, maxCredit: 18 };
const categories = ["主修课程", "通识选修课", "慕课"].map((name, id) => ({ id, name }));
const profile = { grades: [], lessons: [], status: { complete: true, nodes: [
  { id: "done", name: "专业选修课", isLeaf: true, requiredCredit: 1, earnedCredit: 1, courses: [] },
] } };
const weekend = { ...defaults, mode: "slot", timeSlots: [[6, 0], [7, 13]] };
const section = (id, categoryId, day, period, extra = {}) => ({
  categoryId, kchId: id, courseName: "课程" + id, classNo: id, jxbId: "班" + id, doJxbId: "选" + id,
  creditValue: 1, capacity: "25", selectedCount: "10", slots: [[1, day, period]], timeComplete: true,
  sksj: "周" + day + "第" + period + "节{1周}", ...extra,
});
const sat = section("A", 0, 6, 1);
const sun = section("B", 1, 7, 13, { remark: "学习通" });
const mon = section("C", 1, 1, 1);
const full = section("D", 2, 6, 13, { selectedCount: "25" });
const ids = rows => rows.map(c => c.kchId);

test("slot filters validate before discovery and invalidate cached actions across modes", async () => {
  assert.equal(modes.slot, "按课表选课");
  assert.deepEqual(defaults.timeSlots, []);
  assert.equal(defaults.onlineOnly, false);
  validateFilters(weekend);
  assert.throws(() => validateFilters({ ...weekend, mode: "custom" }), /课程名/);
  assert.equal(validateSlots({ ...weekend, blockedDays: [6] }), "");
  for (const override of [
    { timeSlots: [] }, { timeSlots: null }, { timeSlots: ["6"] }, { timeSlots: [[1]] },
    { timeSlots: [[0, 3]] }, { timeSlots: [["6", 1]] }, { timeSlots: [[6, 1.5]] },
    { timeSlots: [[7, -1]] }, { timeSlots: [[8, 1]] }, { timeSlots: [[1, 14]] },
    { timeSlots: [[7, 13, 1]] }, { allowedDays: [1, 2] }, { blockedDays: [6], blockedPeriods: [13] },
    { blockedPeriods: Array.from({ length: 13 }, (_, i) => i + 1) }, { onlineOnly: "true" },
  ]) {
    const f = { ...weekend, ...override };
    await assert.rejects(discover({}, f), /时段|课表|网课/);
    assert.deepEqual(assemble({ table, needs: { groups: [] }, sections: [sat, sun] }, f).available, []);
  }
  assert.equal(slotSummary({ timeSlots: [[6, 1], [3, 4], [6, 0], [3, 3], [3, 4]] }), "周三第3、4节、周六全天");
  assert.equal(slotSummary(defaults), "");
});

test("weekday and period stay paired, any meeting matches, all meetings must be safe", () => {
  const f = { timeSlots: [[1, 3], [5, 5], [6, 0], [7, 13]] };
  const multi = section("S", 0, 6, 1, { slots: [[1, 6, 1], [2, 2, 7]], sksj: "周六第1节{1周},周二第7节{2周}" });
  assert.equal(matchesTimeSlots(multi, f), true);
  assert.equal(matchesTimeSlots(mon, defaults), true);
  assert.equal(matchesTimeSlots(mon, { mode: "slot" }), false);
  assert.equal(matchesTimeSlots(section("X", 0, 1, 5), f), false);
  assert.equal(matchesTimeSlots(section("Y", 0, 5, 3), f), false);
  assert.equal(matchesTimeSlots(section("Z", 0, 7, 12), f), false);
  assert.deepEqual(planSections([multi, mon, sun], table, f).available, [multi, sun]);
  for (const other of [{ allowedDays: [6] }, { blockedDays: [2] }, { blockedPeriods: [7] }]) {
    assert.deepEqual(individualChoices([multi], table, { ...f, ...other }), []);
  }
  const busy = section("Z", 0, 2, 7, { slots: [[2, 2, 7]], sxbj: "0" });
  assert.deepEqual(individualChoices([multi], { ...table, entries: [busy] }, f), []);
  assert.deepEqual(individualChoices([multi], { ...table, entries: [{ ...busy, slots: [[3, 2, 7]] }] }, f), [multi]);
});

test("online detection requires positive teaching labels and rejects conflicting delivery modes", () => {
  for (const item of [{ categoryName: "网络课程" }, { courseName: "数学（ｍｏｏｃ）" }, { location: "线上" },
    { courseProperty: "慕课" }, { remark: "学习通" }, { remark: "智慧树网课" }, { location: "在线教学" }])
    assert.equal(isOnlineClass(item), true, JSON.stringify(item));
  for (const item of [{}, { teacherName: "学习通" }, { courseName: "互联网课程设计" }, { location: "待定" },
    { courseName: "计算机网络" }, { remark: "非线上课程" }, { remark: "不是慕课" },
    { categoryName: "慕课", location: "线下" }, { courseName: "网课", remark: "混合教学" },
    { remark: "线上学习通，需面授" }])
    assert.equal(isOnlineClass(item), false, JSON.stringify(item));
  for (const mode of Object.keys(modes)) {
    const f = { mode, timeSlots: weekend.timeSlots, onlineOnly: true };
    const unknown = [{ timeComplete: false }, { slots: [] }, { sksj: "待定" }, { slots: [[1, 7, 13], [1, 7, 14]] }];
    const rows = [sat, sun, { ...mon, location: "线上" }, ...unknown.map(p => ({ ...sun, ...p }))];
    assert.deepEqual(individualChoices(rows, table, f), [sun]);
  }
});

// Each page carries one listing. A repeated code on a later page may
// contribute another teaching section, so read its details exactly once.
function school(rows, options = {}) {
  const searches = [], details = [], updates = [];
  return {
    searches, details, updates, allowPartial: true, note() {}, table() {}, progress: data => updates.push(data),
    async post(path, { categoryId, page, filters }) {
      assert.equal(path, "/api/courses/search");
      searches.push([categoryId, page, filters]);
      const list = rows.filter(c => c.categoryId === categoryId);
      const courses = list.slice(page - 1, page).map(({ kchId, courseName, creditValue }) => ({ kchId, courseName, creditValue }));
      return { categoryId, page, courses, hasMore: page < list.length, nextPage: page + 1 };
    },
    async get(path) {
      if (path === "/api/timetable?refresh=1") return table;
      const url = new URL(path, "https://fixture.invalid");
      assert.equal(url.pathname, "/api/classes");
      const categoryId = Number(url.searchParams.get("category_id")), kchId = url.searchParams.get("kch_id");
      details.push([categoryId, kchId]);
      return { categoryId, kchId, classes: rows.filter(c => c.categoryId === categoryId && c.kchId === kchId) };
    },
    choose() { assert.fail("no preview may submit"); }, ...options,
  };
}

test("weekend preview visits every category including full classes after all gaps close", async () => {
  const io = school([sat, sun, mon, full]);
  const scan = await discover(io, weekend, categories, profile);
  assert.equal(scan.includeFull, true);
  assert.deepEqual(io.searches, [[0, 1, {}], [1, 1, {}], [1, 2, {}], [2, 1, {}]]);
  assert.equal(io.updates.at(-1).availableCount, 2);
  assert.deepEqual(scan.needs.groups, []);
  assert.equal(constraints(weekend, scan.needs).done, false);
  const plan = assemble(scan, weekend);
  assert.deepEqual(ids(plan.available), ["A", "B"]);
  assert.deepEqual(ids(plan.chosen), ["A", "B"]);
  assert.deepEqual(ids(assemble(scan, { ...weekend, onlineOnly: true }).available), ["B"]);
  assert.deepEqual(ids(assemble(scan, { ...weekend, timeSlots: [[1, 0]] }).available), ["C"]);
  const manual = { ...weekend, manual: true };
  assert.deepEqual(manualPool(scan, manual).map(r => [r.c.kchId, r.full]), [["A", false], ["B", false], ["D", true]]);
  assert.deepEqual(selectedPlan(scan, manual, [], [pickKey(full)]).chosen, []);
  await assert.rejects(submitPlan({ ensure() {} }, [full], table, "fixture"), /重新筛选/);
  const empty = await discover(school([]), weekend, categories, profile);
  assert.doesNotMatch(explainEmpty(empty, assemble(empty, weekend), []), /取消余量/);
});

test("category zero, keywords, exclusions, past records and restrictions still apply", async () => {
  const blocked = section("禁", 0, 6, 2, { remark: "仅限外语专业，其他学生禁选" });
  const repeat = section("修", 0, 6, 3);
  const remote = section("远", 0, 6, 4, { location: "远校区" });
  const io = school([sat, sun, blocked, repeat, remote]);
  const scan = await discover(io, weekend, categories, { ...profile, grades: [{ name: "课程 修" }] });
  assert.ok(!io.details.some(([, id]) => id === "修"));
  assert.ok(scan.ignored.some(r => r.section.kchId === "禁" && /禁限选/.test(r.reason)));
  await assert.rejects(submitPlan({ ensure() {} }, [blocked], table, "fixture"), /禁限选/);
  const f = { ...weekend, category: "0", query: "Ａ, 远", exclude: "远校区" };
  assert.deepEqual(ids(assemble(scan, f).available), ["A"]);
  const narrow = school([sat, sun, blocked, repeat, remote]);
  assert.deepEqual(ids((await discover(narrow, f, categories, profile)).sections), ["A"]);
  assert.deepEqual(narrow.details, [[0, "A"], [0, "远"]]);
  assert.equal(assemble(scan, { ...weekend, maxCourses: "1" }, [], [sat]).done, true);
});

test("live manual watches read every page but only recheck explicitly selected category/course pairs", async () => {
  const other = { ...sat, categoryId: 1 };
  const alternate = { ...sat, classNo: "alt", jxbId: "alt", doJxbId: "new" };
  const f = { ...weekend, manual: true };
  const io = school([sat, other, mon, sun, alternate, full], { allowPartial: false, watchKeys: [sat, sun] });
  const scan = await discover(io, f, categories, profile);
  assert.equal(scan.includeFull, false);
  assert.deepEqual(io.searches.map(([c, p]) => [c, p]), [[0, 1], [0, 2], [1, 1], [1, 2], [1, 3]]);
  assert.ok(io.searches.every(([, , filters]) => filters.hasCapacity[0] === "1"));
  assert.deepEqual(io.details, [[0, "A"], [1, "B"]]);
  assert.ok(scan.stats.sources.every(s => s.directoryComplete && s.state === "complete"));
  assert.deepEqual(selectedPlan(scan, f, [], [pickKey(sat)]).chosen.map(c => c.classNo), ["A"]);
  for (const watchKeys of [[], [sat]]) {
    const done = school([sat, sun], { allowPartial: false, watchKeys });
    await discover(done, f, categories, profile, [sat]);
    assert.deepEqual(done.searches, []);
  }
  const preview = school([sat, sun], { watchKeys: [sat] });
  await discover(preview, f, categories, profile);
  assert.deepEqual(preview.details, [[0, "A"], [1, "B"]]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { buildNeeds, matchNeed } from "../frontend/src/features/smart/needs.js";
import { currentTerm } from "../frontend/src/features/academic/projection.js";

const termKey = currentTerm();
const term = { academicYear: String(Math.trunc(termKey / 10)), term: String(termKey % 10) };
const art = "000000X121A117";
const music = "000000X121A116";
const craft = "000000X121C085";
const n = (kchId, name, statusType = "not_started", extra = {}) => ({
  kchId, name, statusType, creditValue: 1, ...extra,
});
const group = (id, name, courses = [], extra = {}) => ({
  id, name, isLeaf: true, earnedCredit: 0, requiredCredit: 2, passed: false, courses, ...extra,
});
const plan = (...children) => ({ complete: true, nodes: [
  { id: "root", requiredCredit: 120, earnedCredit: 89, children, passed: false },
] });
const option = (kchId, courseName, categoryName = "通识选修课") => ({ kchId, courseName, categoryName });
const artGroup = (...rows) => group("art", "通识一般课程-艺术素养类", rows);

test("art requires the catalog, not a similar title or a non-art group", () => {
  const needs = buildNeeds(plan(group("general", "通识一般课程-非艺术素养类", [n("A", "人文")]), artGroup()), {});
  assert.equal(needs.complete, true);
  assert.equal(needs.groups.find(g => g.id === "general").art, false);
  assert.equal(matchNeed(option(art, "影视鉴赏"), needs, "art").groupId, "art");
  assert.equal(matchNeed(option(art, "影视鉴赏"), needs, "plan", "general").ok, false);
  assert.equal(matchNeed(option(art, "影视鉴赏", "主修课程"), needs, "arts").ok, false);
  assert.equal(matchNeed(option("000000X121A019", "中国名画鉴赏"), needs, "art").ok, false);
  assert.equal(matchNeed(option("unknown", "艺术鉴赏"), needs, "art").ok, false);
  assert.equal(matchNeed(option(craft, "皮艺入门与创作"), needs, "arts").ok, true);
  assert.equal(matchNeed(option(craft, "皮艺入门与创作"), needs, "art").ok, false);
});

test("past, undated and pending courses block repeats without shrinking a gap", () => {
  const needs = buildNeeds(plan(artGroup(
    n(music, "音乐鉴赏", "studying", { academicYear: "2001", term: "1" }),
    n(craft, "皮艺", "studying", { ...term, termUncertain: true }),
  )), { entries: [{ ...n(art, "影视鉴赏"), sxbj: "0" }] });
  assert.equal(needs.groups[0].remaining, 2);
  for (const code of [music, art, craft]) assert.equal(matchNeed(option(code, "别名"), needs, "custom").ok, false);
  assert.equal(matchNeed(option("other", " 音乐 鉴赏"), needs, "custom").ok, false);
});

test("confirmed selection and current study count only once, including electives not on plan", () => {
  const status = plan(artGroup(n(music, "音乐鉴赏", "studying", term)));
  const selected = { ...n(music, "音乐鉴赏"), sxbj: "1" };
  assert.equal(buildNeeds(status, { entries: [selected, selected] }).groups[0].remaining, 1);
  const needs = buildNeeds(status, { entries: [selected, { ...n(art, "影视鉴赏"), sxbj: 1 }] });
  assert.equal(needs.groups.length, 0);
  assert.equal(matchNeed(option(craft, "皮艺"), needs, "plan").ok, false);
  assert.equal(matchNeed(option(craft, "皮艺"), needs, "arts").ok, true);
});

test("satisfied, obsolete, empty and uncoded groups never drive plan enrollment", () => {
  const needs = buildNeeds(plan(
    group("met", "已修满", [n("A", "甲")], { requiredCredit: 2, earnedCredit: 2 }),
    group("other", "达标组", [n("B", "乙")], { passed: true }),
    group("old", "待删除", [n("C", "丙")]), group("empty", "空"),
    group("none", "无课号", [n("", "同名")]),
    group("core", "核心", [n("D", "丁"), n("E", "戊", "substituted")]),
  ), {});
  assert.deepEqual(needs.groups.map(g => g.id), ["core"]);
  assert.deepEqual(needs.groups[0].codes, ["D"]);
  assert.equal(matchNeed(option("D", "丁"), needs, "plan").ok, true);
  assert.equal(matchNeed(option("OTHER", "丁"), needs, "plan").ok, false);
  assert.equal(matchNeed(option("E", "新名称"), needs, "custom").ok, false);
  assert.equal(matchNeed(option("A", "甲"), needs, "custom").ok, true);
});

test("fresh details override embedded courses, historical results and selected IDs block all modes", () => {
  const status = plan(group("core", "核心", [n("A", "甲")]));
  status.loadedCourses = { core: [n("B", "乙"), n("C", "丙"), n("D", "丁")] };
  status.nodes.push(group("outside", "其他课程", [n("H", "原有课程", "passed")],
    { earnedCredit: null, requiredCredit: null }));
  const needs = buildNeeds(status, { selectedCourseIds: ["C"] },
    [{ kch: "D", kchId: "different", name: "丁（一）", statusType: "failed" }]);
  assert.deepEqual(needs.groups[0].codes, ["B"]);
  assert.equal(matchNeed(option("F", "丁 (一)"), needs, "custom").ok, false);
  assert.equal(matchNeed(option("H", "改名"), needs, "custom").ok, false);
  assert.equal(matchNeed(option("K", "新课程"), needs, "bad").ok, false);
});

test("partial responses and missing requirements are not treated as complete", () => {
  assert.equal(buildNeeds(null, {}).complete, false);
  const status = plan(group("core", "核心", [n("A", "甲")], { loadFailed: true }));
  assert.equal(buildNeeds(status, {}).complete, false);
  assert.equal(buildNeeds({ ...plan(artGroup()), partial: true }, {}).complete, false);
});

test("the same course cannot close two requirements, and a passed record is never double-counted", () => {
  const a = n("A", "同一课", "studying", term), b = n("B", "新课程");
  const status = plan(group("core", "核心", [a, b]), group("track", "方向", [a, b]));
  const one = buildNeeds(status, { entries: [{ ...a, sxbj: 1 }] });
  assert.equal(one.groups.reduce((sum, g) => sum + g.remaining, 0), 3);
  const previous = buildNeeds(status, {}, [{ ...a, statusType: "passed" }]);
  assert.equal(previous.groups.reduce((sum, g) => sum + g.remaining, 0), 4);
});

test("undated study requires both a matching name and code or a unique uncoded timetable entry", () => {
  const pending = n("A", "实验课（一）", "studying", { termUncertain: true });
  const more = n("B", "实验课（二）");
  const gap = (lessons, rows = [pending, more]) => buildNeeds(plan(group("core", "核心", rows)), {}, [], lessons).groups[0].remaining;
  assert.equal(gap([{ code: "A", name: "实验课(一)" }]), 1);
  assert.equal(gap([{ code: "", name: "实验课(一)" }]), 1);
  assert.equal(gap([{ code: "other", name: "实验课(一)" }]), 2);
  assert.equal(gap([{ code: "A", name: "其他课" }]), 2);
  assert.equal(gap([{ code: "", name: "实验课(一)" }], [pending, { ...pending, kchId: "D" }, more]), 2);
  const old = { ...pending, academicYear: "2001", term: "1", termUncertain: false };
  assert.equal(gap([{ code: "A", name: "实验课(一)" }], [old, more]), 2);
});

test("course credit map normalizes aliases and rejects conflicting offered credit in plan mode", () => {
  const needs = buildNeeds(plan(group("core", "核心", [n("ab-1", "实验课", "not_started",
    { kch: "plan-ab", creditValue: "1.50" })])), {});
  assert.equal(needs.groups[0].courseCredit["AB-1"], 1.5);
  assert.equal(needs.groups[0].courseCredit["PLAN-AB"], 1.5);
  const course = { ...option("ＡＢ-１", "实验课"), creditValue: 1.5 };
  assert.equal(matchNeed(course, needs, "plan").ok, true);
  assert.equal(matchNeed({ ...course, creditValue: 2 }, needs, "plan").ok, false);
  assert.equal(matchNeed({ ...course, creditValue: 2 }, needs, "custom").ok, true);
});

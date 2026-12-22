import test from "node:test";
import assert from "node:assert/strict";
import { currentTerm } from "../frontend/src/features/academic/projection.js";
import { kindOf, catalogKind, relevantGroups, sportPrerequisite } from "../frontend/src/features/smart/requirements.js";
import { buildNeeds, matchNeed } from "../frontend/src/features/smart/needs.js";
import { assemble, defaults, discover } from "../frontend/src/features/smart/engine.js";

const categories = ["主修课程", "体育分项", "通识选修课"].map((name, id) => ({ id, name }));
const kinds = ["sports", "core", "elective", "required", "art", "other"];
const form = (kinds = [], extra = {}) => ({ ...defaults, mode: "plan", kinds, audience: "", ...extra });
const row = (kchId, courseName, categoryId = 0, creditValue = 1) => ({
  kchId, courseName, categoryId, categoryName: categories[categoryId].name, creditValue,
});
const record = (course, extra = {}) => ({
  kchId: course.kchId, name: course.courseName, creditValue: course.creditValue, statusType: "not_started", ...extra,
});
const group = (id, name, courses = [], extra = {}) => ({
  id, name, isLeaf: true, requiredCredit: 1, earnedCredit: 0, passed: false, courses, ...extra,
});
const plan = (...children) => ({ complete: true, nodes: [
  { id: "root", name: "模拟专业培养方案", requiredCredit: 16, earnedCredit: 2, children },
] });
const sport = row("000000X111D001", "大学体育—定向运动", 1);
const core = row("000000X121A019", "中国名画鉴赏", 2, 2);
const art = row("000000X121A117", "影视鉴赏", 2);
const elective = row("EL1", "图形学"), required = row("RQ1", "电路实验"), other = row("OT1", "社团实践");
const byKind = { sports: sport, core, elective, required, art, other };
const all = Object.values(byKind);
const status = plan(
  group("pe", "大学体育", [record(sport, { courseNature: "必修" })]),
  group("ge", "通识教育核心课程", [], { requiredCredit: 2 }),
  group("el", "专业选修课", [record(elective)]),
  group("rq", "专业必修课", [record(required)]),
  group("ar", "通识一般课程-艺术素养类"),
  group("ot", "第二课堂", [record(other)]),
);
const sorted = values => [...values].sort();
const codes = values => sorted(values.map(c => c.kchId));

// GETs read in-memory timetable or classes. Only search is permitted to POST.
async function scanFor(filters, { tree = status, offers = all, classes = {}, entries = [], grades = [] } = {}) {
  const searched = [], details = [];
  const table = { entries, currentCredit: entries.reduce((n, c) => n + c.creditValue, 0), maxCredit: 30 };
  const io = {
    note() {}, table(value) { assert.equal(value, table); },
    async post(path, { categoryId, page }) {
      assert.equal(path, "/api/courses/search", "discovery cannot submit enrollment or withdrawal");
      assert.equal(page, 1);
      searched.push(categoryId);
      return { categoryId, page, hasMore: false, courses: offers.filter(c => c.categoryId === categoryId) };
    },
    async get(path) {
      if (path === "/api/timetable?refresh=1") return table;
      const url = new URL(path, "https://local.invalid");
      assert.equal(url.pathname, "/api/classes");
      const kchId = url.searchParams.get("kch_id");
      const course = offers.find(c => c.kchId === kchId && String(c.categoryId) === url.searchParams.get("category_id"));
      assert.ok(course);
      details.push(kchId);
      const numbers = classes[kchId] ?? (kchId === sport.kchId ? ["03423"] : ["demo"]);
      return { kchId, classes: numbers.map(classNo => ({
        ...course, classNo, jxbId: "class-" + kchId + classNo, doJxbId: "demo-" + kchId + classNo,
        slots: [[1, 1, offers.indexOf(course) + 1]], capacity: 40, selectedCount: 16,
      })) };
    },
    choose() { assert.fail("discovery is read-only"); },
    withdraw() { assert.fail("discovery is read-only"); },
  };
  const result = await discover(io, filters, categories, { status: tree, grades, lessons: [] });
  return { result, plan: assemble(result, filters), searched, details: sorted(details) };
}

test("all six filters are independent, including required PE versus other required courses", async () => {
  for (const kind of kinds) {
    const { details, plan } = await scanFor(form([kind]));
    assert.deepEqual(details, [byKind[kind].kchId], kind);
    assert.deepEqual(codes(plan.chosen), details);
    assert.equal(plan.chosen[0].kind, kind);
  }
});

test("multiple selections union the chosen categories, empty and fully checked both mean all", async () => {
  for (const selection of [[], kinds, ["sports", "core"], ["art", "elective", "required"]]) {
    const { plan, details, searched } = await scanFor(form(selection));
    const expected = codes((selection.length ? selection : kinds).map(k => byKind[k]));
    assert.deepEqual(codes(plan.chosen), expected);
    assert.deepEqual(details, expected);
    if (selection.length === 2) assert.deepEqual(sorted(searched), [1, 2]);
  }
  await assert.rejects(scanFor(form(["invalid"])), /类别/);
});

test("a mixed plan leaf is filtered by each course's nature and shares one credit limit", async () => {
  const tree = plan(group("mix", "专业课程", [
    record(elective, { courseNature: "选修" }), record(required, { courseNature: "必修" }),
  ]));
  for (const kind of ["required", "elective"]) {
    const { result, details, plan } = await scanFor(form([kind], { groupId: "mix" }), { tree });
    assert.deepEqual(details, [byKind[kind].kchId]);
    assert.equal(plan.chosen[0].kind, kind);
    assert.equal(relevantGroups(result.needs.groups, form(["art"])).length, 0);
  }
  const { plan: both, result } = await scanFor(form(["elective", "required"]), { tree });
  assert.deepEqual(codes(both.chosen), [required.kchId]);
  assert.deepEqual(codes(assemble(result, form(["elective"])).chosen), [elective.kchId]);
});

test("course numbers, ownership, entry and credits override plausible titles", async () => {
  assert.equal(catalogKind([core.kchId]), "core");
  assert.equal(catalogKind(["000000X121A163"]), "");
  const needs = buildNeeds(status, {});
  assert.equal(matchNeed(core, needs, "art").ok, false);
  assert.equal(matchNeed(core, needs, "plan", "", ["art"]).ok, false);
  assert.equal(matchNeed(core, needs, "plan", "", ["core"]).groupId, "ge");
  const misleading = [
    row("000000X121A163", "中国古代青铜器鉴赏", 2), row("ZZ1", "影视鉴赏", 2),
    row("ZZ2", "通识核心课程", 2, 2), row("ZZ3", "大学体育—定向运动", 1), row("ZZ4", "电路实验"),
    row(sport.kchId, sport.courseName), row(core.kchId, core.courseName, 0, 2),
    row(art.kchId, art.courseName), { ...core, creditValue: 1 }, { ...sport, creditValue: 2 },
  ];
  for (const item of misleading) assert.equal(matchNeed(item, needs, "plan").ok, false, item.courseName);
  const { details, plan } = await scanFor(form(), { offers: misleading });
  assert.deepEqual(details, []);
  assert.deepEqual(plan.chosen, []);
});

test("negative labels and a course title alone cannot imply a positive requirement", () => {
  assert.equal(kindOf(["通识一般课程-非艺术素养类"]), "other");
  assert.equal(kindOf(["非专业选修课"]), "other");
  assert.equal(kindOf(["非通识核心课程"]), "other");
  assert.equal(kindOf(["社会实践"], { courseName: "大学体育" }), "other");
  assert.equal(kindOf(["专业教育", "方向课程"], { courseNature: "限选" }), "elective");
});

test("sports require a matching class number and default to unrestricted classes only", async () => {
  const dance = row("000000X111D007", "大学体育—健美操（初级）", 1);
  const ball = row("000000X111D015", "大学体育—篮球（初级）", 1);
  const classes = { [dance.kchId]: ["03473", "03479", "99999", "03423"], [ball.kchId]: ["03517"] };
  for (const [audience, expected] of [["", ["03479"]], ["女", ["03473", "03479"]], ["男", ["03479", "03517"]]]) {
    const { result, searched } = await scanFor(form(["sports"], { audience }), { offers: [dance, ball], classes });
    assert.deepEqual(searched, [1]);
    assert.deepEqual(sorted(result.sections.map(s => s.classNo)), expected);
    assert.equal(result.sections.length + result.ignored.length, 5);
    const cleared = assemble(result, form(["sports"]));
    assert.deepEqual(cleared.chosen.map(c => c.classNo), ["03479"]);
  }
});

test("only a passed corresponding introductory PE course unlocks intermediate classes", async () => {
  const intro = row("000000X111D003", "大学体育—户外健身（初级）", 1);
  const intermediate = row("000000X111D004", "大学体育—户外健身（中级）", 1);
  const options = { offers: [intermediate], classes: { [intermediate.kchId]: ["03453"] } };
  for (const grade of [record(sport, { statusType: "passed" }), record(intro, { statusType: "failed" }),
    record(intro, { statusType: "studying" })]) {
    const { details, plan } = await scanFor(form(["sports"]), { ...options, grades: [grade] });
    assert.deepEqual(details, []);
    assert.equal(plan.chosen.length, 0);
  }
  const { plan } = await scanFor(form(["sports"]), { ...options, grades: [record(intro, { statusType: "passed" })] });
  assert.deepEqual(codes(plan.chosen), [intermediate.kchId]);
  assert.equal(sportPrerequisite("000000X111D047", ["000000X111D041"]), true);
  assert.equal(sportPrerequisite("000000X111D047", [intro.kchId]), false);
});

test("current study and confirmed selections count once, pending entries do not reduce the gap", () => {
  const now = currentTerm();
  const active = record(row("ST1", "在修实验"), {
    academicYear: String(Math.floor(now / 10)), term: String(now % 10), statusType: "studying",
  });
  const selected = record(row("SEL", "已选实验")), pending = record(row("PEND", "待筛实验"));
  const tree = plan(group("el", "专业选修课", [active, selected, pending, record(elective)], { requiredCredit: 3 }));
  const entries = [active, selected, selected].map(c => ({ ...c, sxbj: "1" }));
  entries.push({ ...pending, sxbj: "0" });
  const needs = buildNeeds(tree, { entries });
  assert.deepEqual(needs.groups.map(g => [g.studying, g.selected, g.remaining]), [[1, 1, 1]]);
  assert.deepEqual(needs.groups[0].codes, [elective.kchId]);
});

test("a covered category skips searches and classes despite unrelated outstanding requirements", async () => {
  const tree = plan(group("done", "专业选修课", [record(elective)], { earnedCredit: 1, passed: true }),
    group("art", "艺术素养"), group("rq", "专业必修课", [record(required)]));
  const entries = [{ ...art, sxbj: "1" }];
  for (const strategy of ["needed", "all"]) {
    const { searched, details, plan } = await scanFor(form(["elective", "art"], { strategy }), { tree, entries });
    assert.equal(plan.done, true);
    assert.deepEqual([searched, details, plan.chosen], [[], [], []]);
  }
  const strict = await scanFor(form(["required"], { groupId: "art" }), { tree, entries });
  assert.equal(strict.plan.done, true);
  assert.deepEqual(strict.searched, []);
});

test("ambiguous course codes require an explicit compatible group", async () => {
  const tree = plan(group("one", "专业选修课", [record(elective)]), group("two", "实践", [record(elective)]));
  assert.deepEqual((await scanFor(form(), { tree })).details, []);
  assert.deepEqual((await scanFor(form(["elective"], { groupId: "two" }), { tree })).details, []);
  assert.deepEqual((await scanFor(form(["elective"], { groupId: "one" }), { tree })).details, [elective.kchId]);
});

test("narrowing a broad scan cannot carry over other categories or plan groups", async () => {
  const { result } = await scanFor(form());
  for (const strategy of ["needed", "all"]) {
    const narrowed = assemble(result, form(["elective", "art"], { strategy }));
    assert.deepEqual(codes(narrowed.chosen), codes([elective, art]));
    const groupOnly = assemble(result, form([], { strategy, groupId: "rq" }));
    assert.deepEqual(codes(groupOnly.chosen), [required.kchId]);
    const majorOnly = assemble(result, form([], { strategy, category: "0" }));
    assert.deepEqual(codes(majorOnly.chosen), codes([elective, required, other]));
  }
});

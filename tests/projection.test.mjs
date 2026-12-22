import test from "node:test";
import assert from "node:assert/strict";
import { currentTerm, projectCredits, withFuture } from "../frontend/src/features/academic/projection.js";

const now = new Date(2026, 11, 22);
const status = { nodes: [{ name: "培养方案", id: "plan", earnedCredit: 90, requiredCredit: 120, isLeaf: true }] };
function row(key, creditValue, academicYear, term, extra = {}) {
  return { kchId: key, name: key, creditValue, academicYear, term, courseNature: "必修", statusType: "studying", ...extra };
}
const previous = row("往期一", 2, "2025-2026", "第二学期");
const current = row("当前", 3.5, "2026–2027 学年", "第一学期");
const suggested = row("建议", 1.5, "2026-2027", "1", { termUncertain: true });
const later = row("后期", 2.25, "2026", "２");

test("current term matches the timetable's local February and September cutovers", () => {
  for (const [month, expected] of [[1, 20251], [2, 20252], [8, 20252], [9, 20261], [12, 20261]]) {
    assert.equal(currentTerm(new Date(2026, month - 1, 1)), expected);
  }
});

test("exclude individual old and uncertain courses without dropping other term subtotals", () => {
  const plan = [previous, row("往期二", 0.5, "2025", "下学期"), current, suggested, later];
  const all = projectCredits(status, { plan }, [], { now });
  assert.equal(all.studyCredits, 9.75);
  const excluded = new Set(["往期一", "建议"]);
  const result = projectCredits(status, { plan }, [], { now, excluded });
  assert.deepEqual(result.studyTerms.map(g => [g.period, g.credits, g.included]), [
    ["后续学期", 2.25, 1], ["本学期", 3.5, 1], ["往期", 0.5, 1], ["未知", 0, 0],
  ]);
  assert.equal(result.studyTerms.at(-1).courses[0].key, "建议");
  assert.equal(result.studyCredits, 6.25);
  assert.equal(result.subtotal, 96.25);
});

test("unparseable or incomplete actual dates never become previous enrollments", () => {
  const plan = [row("缺学期", 1, "2023"), row("错学年", 1, "2024-2026", "1"), row("短期", 2, "2025", "暑期")];
  const p = projectCredits(status, { plan }, [], { now });
  assert.deepEqual(p.studyTerms.map(g => [g.id, g.credits]), [[null, 4]]);
});

test("an excluded course cannot reappear through the selected or future course lists", () => {
  const selected = row("本轮", 3, "", "", { statusType: "not_started" });
  const future = row("未修", 4, "", "", { statusType: "not_started" });
  const plan = [previous, current, selected, future, { ...previous, statusType: "not_started" }];
  const entries = [previous, previous, selected].map(c => ({ ...c, sxbj: "1" }));
  const p = projectCredits(status, { plan }, entries, { now, excluded: new Set([previous.kchId]) });
  assert.equal(p.overlap, 1);
  assert.equal(p.studyCredits, 3.5);
  assert.equal(p.newCredits, 3);
  assert.deepEqual(p.future.map(c => c.key), ["未修"]);
  assert.deepEqual(withFuture(p, new Set(["未修", "往期一", "本轮"])), { planned: 4, total: 100.5, gap: 19.5 });
});

test("repeated in-progress rows use the latest confirmed term and passed rows take priority", () => {
  const rows = [previous, current, suggested].map(c => ({ ...c, kchId: "重复", creditValue: 2 }));
  for (const plan of [rows, [...rows].reverse()]) {
    const p = projectCredits(status, { plan }, [], { now });
    assert.deepEqual(p.studyTerms.map(g => [g.id, g.credits]), [[20261, 2]]);
    const passed = { ...plan[0], statusType: "passed" };
    assert.equal(projectCredits(status, { plan: [passed, ...plan] }, [], { now }).studyCredits, 0);
  }
});

test("completed alternative tracks and obsolete or zero-credit groups add no future credits", () => {
  const nodes = [{ ...status.nodes[0], isLeaf: false, children: [
    { id:"alt", name:"语言", requiredCredit:3, earnedCredit:3, passed:true, isLeaf:true },
    { id:"old", name:"待删除", requiredCredit:0, passed:true, isLeaf:true },
    { id:"zero", name:"可选项", requiredCredit:0, isLeaf:true },
    { id:"must", name:"实训", requiredCredit:12, passed:false, isLeaf:true },
  ]}];
  const future = key => row(key,3,"","",{statusType:"not_started"});
  const p = projectCredits({nodes},{alt:[future("语种甲"),future("语种乙"),current],old:[future("过期")],zero:[future("无要求")],must:[future("实训")]},[],{now});
  assert.equal(p.missing,0);
  assert.deepEqual(p.future.map(c=>c.name), ["实训"]);
  assert.equal(p.studyCredits,3.5);
});
test("timetable and confirmed selections separate undated courses from stale records", () => {
  const selected = row("新课",1.5);
  const school = row("本期课",2);
  const data = {plan:[previous,suggested,selected,school]};
  const entries = [{...selected,sxbj:"1"}];
  const p = projectCredits(status,data,entries,{now,lessons:[{name:school.name, code:""},{name:suggested.name,code:"wrong-code"}]});
  assert.equal(p.reviewCredits,3.5);
  assert.equal(p.overlap,1);
  assert.deepEqual(p.studyTerms.map(g=>[g.period,g.credits]),[["本轮已选",1.5],["本学期",2],["往期",2],["未知",1.5]]);
  assert.equal(p.subtotal,97);
});

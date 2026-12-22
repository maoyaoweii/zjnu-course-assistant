import { test } from "node:test";
import assert from "node:assert/strict";
import { planSections, exclusionKey } from "../frontend/src/features/smart/planner.js";

const table = Object.freeze({ maxCredit: 32, currentCredit: 0, entries: [] });
function course(id, day, extra = {}) {
  return { kchId: id, courseName: "测试课" + id, doJxbId: "选" + id, jxbId: "班" + id, creditValue: 1,
    selectedCount: "20", capacity: "30", slots: [[1, day, 3]], ...extra };
}
const keys = p => p.chosen.map(c => c.doJxbId).sort();

test("switches section instead of losing a course; returns original rows and one reason per skip", () => {
  const a1 = Object.freeze(course("A",1,{priority:99, capacity:100}));
  const a2 = course("A",2,{doJxbId:"A2",jxbId:"班A2"});
  const b = course("B",1);
  const r = planSections(Object.freeze([a1,a2,b]), table);
  assert.deepEqual(keys(r), ["A2","选B"]);
  assert.ok(r.chosen.includes(a2));
  assert.equal(r.skipped[0].section,a1);
  assert.match(r.skipped[0].reason,/同课/);
  assert.equal(r.approximate,false);
});

test("one busy class is rejected for two classes that can coexist", () => {
  const r=planSections([course("A",1,{slots:[[1,1,3],[1,2,3]],priority:100}),course("B",1),course("C",2)],table);
  assert.deepEqual(keys(r),["选B","选C"]);
  assert.match(r.skipped[0].reason,/冲突/);
});

test("confirmed and pending classes block by name, course, ID and exact week/day/period only", () => {
  const pending = { name:"测试 课Ａ", sxbj:"0", slots:[[1,5,3],[2,1,3]] };
  const existing = { kchId:"B", sxbj:"1", slots:[] };
  const t = { ...table, entries:[pending,existing], selectedClassIds:["班C"], selectedDoJxbIds:["选D"], selectedCourseIds:["E"] };
  const r=planSections(["A","B","C","D","E","F"].map(k=>course(k,5)).concat(
    course("G",5,{slots:[[3,5,3]]}),course("H",1,{slots:[[2,1,3]]}),course("I",1)),t);
  assert.deepEqual(keys(r),["选G","选I"]);
  assert.equal(r.unknownTimeCount,1);
  assert.equal(r.skipped.length,7);
  assert.match(r.skipped[0].reason,/同名/);
});

test("invalid sections never become actionable and recognized numeric text is accepted", () => {
  const bad = [{ doJxbId:"" },{ courseName:"" }, { creditValue:"未知" },{ creditValue:"" },{ creditValue:-1 },
    { capacity:"?" },{ selectedCount:null },{ selectedCount:"" },{ selectedCount:30 },{ selectedCount:0.5 },
    { slots:[] },{ slots:[[1,3,8],[2,3]] },{ slots:[[0,1,1]] },{ slots:[[1,1,14]] },{ sksj:"时间待定" },
    { sksj:"星期一第3节{1周}, 星期二第3节{待定}" }];
  const input=bad.map((overrides,i)=>course(String(i),1,overrides));
  const good=course("good",1,{ creditValue:undefined,creditText:"0.50",selectedCount:0 });
  const r=planSections([...input,good],table);
  assert.deepEqual(r.chosen,[good]);
  assert.equal(r.skipped.length,bad.length);
  assert.ok(r.skipped.every(item=>item.reason));
});

test("personal limits, excluded sections and time preferences are hard constraints", () => {
  const input=[course("A",1),course("B",2),course("C",3,{slots:[[1,3,4]]}),course("D",4),course("E",5,{creditValue:3})];
  const r=planSections(input,table,{maxCredits:2,excluded:["选A"],blockedDays:[2],blockedPeriods:[4]});
  assert.deepEqual(keys(r),["选D"]);
  assert.equal(planSections(input,table,{maxCourses:1}).chosen.length,1);
  for (const invalid of [{maxCourses:-1},{maxCourses:0.5},{maxCredits:-2}]) assert.equal(planSections(input,table,invalid).chosen.length,0);
  for (const invalid of [null,{}, {...table,currentCredit:"?"}]) assert.equal(planSections(input,invalid).chosen.length,0);
});

test("school and personal remaining budgets are combined in exact credit units", () => {
  const input=[course("A",1,{creditValue:0.1}),course("B",2,{creditValue:0.2}),course("C",3,{creditValue:0.3,priority:99})];
  assert.deepEqual(keys(planSections(input,{...table,currentCredit:31.7})),["选A","选B"]);
  assert.deepEqual(keys(planSections(input,table,{maxCredits:0.30})),["选A","选B"]);
  assert.deepEqual(keys(planSections(input,{...table,entries:[{creditValue:31.9}]})),["选A"]);
});

test("same names across course codes, duplicate sections and preference ranking", () => {
  const a=course("A",1), b=course("B",2,{courseName:a.courseName,teacherName:"某甲、某乙"});
  const c=course("C",3,{jxbId:b.jxbId,courseName:a.courseName,capacity:"99"});
  const values=[a,b,c];
  assert.deepEqual(planSections(values,table).chosen,[c]);
  assert.deepEqual(planSections(values,table,{preferredTeacher:"某丙，某乙"}).chosen,[b]);
  assert.deepEqual(keys(planSections([{...a,priority:1},b,c],table,{preferredTeacher:"某乙"})),["选A"]);
  assert.equal(planSections([b,b],table).skipped.length,1);
});

test("a selected group may cover a gap but must not contain a removable class", () => {
  const a=course("A",1,{groupId:0,creditValue:2}), b=course("B",2,{groupId:0}), c=course("C",3,{groupId:0});
  const d=course("D",4,{groupId:"art"}), e=course("E",5,{groupId:"art"});
  const r=planSections([a,b,c,d,e],table,{groupLimits:{0:2,art:1}});
  assert.equal(r.chosen.length,3);
  assert.equal(r.chosen.includes(a),false);
  assert.ok(r.chosen.includes(b) && r.chosen.includes(c));
  assert.deepEqual(planSections([a],table,{groupLimits:{0:1}}).chosen,[a]);
  assert.equal(planSections([a,b],table,{groupLimits:{0:1}}).chosen.length,1);
  assert.equal(planSections([a,b],table,{groupLimits:{0:2.5}}).chosen.length,2);
  assert.equal(planSections([a,b,c,d,e],table).chosen.length,5);
});

test("large catalog can degrade but never relaxes conflicts, group limits or credit budget", () => {
  const input=Array.from({length:250},(_,i)=>course(String(i),i%7+1,{groupId:String(i%2)}));
  const r=planSections(input,{...table,currentCredit:29},{groupLimits:{0:1,1:3}});
  assert.equal(r.approximate,true);
  assert.equal(r.chosen.length,3);
  assert.ok(r.chosen.filter(c=>c.groupId==="0").length<=1);
  assert.equal(new Set(r.chosen.map(c=>c.slots[0][1])).size,3);
  assert.equal(r.chosen.length+r.skipped.length,input.length);
});

test("incomplete parsed times block new enrollments while preserving known occupied slots", () => {
  const a=course("A",2,{timeComplete:false});
  const b=course("B",2);
  const c=course("C",3);
  assert.deepEqual(planSections([a],table).chosen,[]);
  const result=planSections([b,c],{...table,entries:[a]});
  assert.equal(result.unknownTimeCount,1);
  assert.deepEqual(result.chosen,[c]);
  assert.match(result.skipped[0].reason,/冲突/);
});

test("manual exclusions survive rotated operation IDs without excluding other sections",()=>{
  const original=course("A",1);
  const refreshed={...original,doJxbId:"new-A"};
  const alternative=course("A",2,{doJxbId:"new-B",jxbId:"班A2"});
  const result=planSections([refreshed,alternative],table,{excluded:[exclusionKey(original)]});
  assert.deepEqual(keys(result),["new-B"]);
  assert.equal(result.skipped[0].reason,"已手动排除");
});

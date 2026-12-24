import test from "node:test";
import assert from "node:assert/strict";
import { recognizedHours, gap, goalProgress } from "../frontend/src/features/academic/affairsProgress.js";
const header = "操作\t活动主题\t活动类型\t申请时间\t申请陈述\t审核状态\t审核意见\t学时认定";
const row = (title, type, hours, status = "无需审核") =>
  ["详情",title,type,"2026-01-15 16:11:00","",status,"",hours].join("\t");
test("uses recognized hours, not application count; drops duplicates and unrelated activities", () => {
  const a = row("示例一","心理班会","1.5");
  const clip = [header,a,a,row("示例二","心理测试","2"),row("示例三","体育运动","8"),
    row("示例四","心理类竞赛","2","未通过"),row("示例五","心理班会","待认定")].join("\r\n");
  assert.deepEqual(recognizedHours(clip),{count:2,total:3.5,skipped:4});
});
test("missing or malformed data stays unknown", () => {
  assert.equal(recognizedHours("没有数据"),null);
  assert.equal(recognizedHours("活动类型\t学时认定\n心理班会\t3"),null);
  assert.equal(gap("",10),null); assert.equal(gap(2,""),null); assert.equal(gap(1.5,3,true),null);
  assert.equal(gap(0,2),2); assert.equal(gap(3,2),0); assert.equal(gap(2.8,3),0.2);
});

test("progress bars distinguish missing data, valid zero, partial credit and completed goals", () => {
  assert.deepEqual(goalProgress("", "16"), {left: null, percent: null});
  assert.deepEqual(goalProgress("12", "0"), {left: null, percent: null});
  assert.deepEqual(goalProgress("2.5", "3", true), {left: null, percent: null});
  assert.deepEqual(goalProgress("0", "5", true), {left: 5, percent: 0});
  assert.deepEqual(goalProgress("12", "16"), {left: 4, percent: 75});
  assert.deepEqual(goalProgress("7.5", "10"), {left: 2.5, percent: 75});
  assert.deepEqual(goalProgress("5", "3", true), {left: 0, percent: 100});
});

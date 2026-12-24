import { test } from "node:test";
import assert from "node:assert/strict";
import { results, publicLink } from "../frontend/src/features/campus/campus.js";

const item = (id, title, day) => ({
  id,title,group:"activity",kw:"光赛 电赛 大创",titleOfSource:title,steps:[],files:[],
  events: day ? [{start:day,end:day,title}] : [],
});
const data = [
  item("levels","光赛、电赛、大创赛项分级"),item("math","数学竞赛","2027-01-15"),
  item("old","历史讲座","2026-12-22"),item("talk","物理学术报告","2026-12-25"),
  item("later","物理讲座","2026-12-28"),item("far","数学竞赛","2027-06-01"),
  item("match-463915","光电设计竞赛"),item("match-461612","电子设计竞赛"),
  item("innovation","创新项目申报"),
];
const find = (query, mode = "all") =>
  results(data, {query,mode}, {}, "2026-12-23").map(r=>r.item.id);

test("natural-language activity search excludes old and unconfirmed dates", () => {
  assert.deepEqual(find("最近有什么活动？"),["talk","later","math"]);
  assert.deepEqual(find("本周有哪些讲座","event"),["talk"]);
  assert.deepEqual(find("近期比赛"),["math"]);
});
test("short names prefer the requested calendar over the matching tier list", () => {
  assert.equal(find("电赛")[0],"match-461612");
  assert.equal(find("光赛")[0],"match-463915");
  assert.equal(find("大创")[0],"innovation");
});
test("only approved school and policy destinations may be opened", () => {
  assert.equal(publicLink("https://wdxy.zjnu.edu.cn/"),"https://wdxy.zjnu.edu.cn/");
  for (const value of ["https://wdxy.zjnu.edu.cn.invalid/","http://jwc.zjnu.edu.cn/",
      "https://www.12371.cn/","https://example.org@my.zjnu.edu.cn/","javascript:alert(1)"])
    assert.equal(publicLink(value),"");
});

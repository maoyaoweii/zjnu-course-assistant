import test from "node:test";
import assert from "node:assert/strict";
import { academicCreditSummary, asCredit, exportCreditData } from "../frontend/src/features/academic/credits.js";
import { projectCredits, withFuture } from "../frontend/src/features/academic/projection.js";
import { academicFilterNatures } from "../frontend/src/features/academic/filters.js";
const row = (id, earnedCredit, requiredCredit, children = []) => ({
  id, name:id, earnedCredit, requiredCredit, passed:false, children, isLeaf:!children.length,
});
const base = row("main", "81.25", "120", [row("distribution", "6", "6", [row("lab", "0", "2")]), row("practice","3","12")]);
const nodes = [base, row("outside", "", ""), row("recognition", "", "")];
const status = {nodes, rawHtml:"private-user", params:{xh_id:"private-user"}, summary:{planStudyingCourses:1}};
const course = (key, value, statusType) => ({name:key, kchId:key, creditValue:value, statusType, courseNature:"必修"});
const lab = [course("art",2,"studying"),course("prior",1,"passed")];
const practice = [course("placement",6,"not_started"),course("term",3,"not_started")];
const entry = c => ({...c,sxbj:"1"});
test("ignore non-plan roots and preserve precision", () => {
  assert.equal(academicCreditSummary(nodes).remaining,38.75);
  assert.equal(academicCreditSummary(nodes).percent,67.7);
});
test("avoid invented totals and invalid credits", () => {
  for (const value of [undefined, null, "", "  ", false, "NaN", -1, Infinity]) assert.equal(asCredit(value),null);
  for (const data of [[],[base,base],[row("a",null,40)],[row("a",0,0)]]) assert.equal(academicCreditSummary(data),null);
  assert.equal(academicCreditSummary([row("b",0,5)]).remaining,5);
});
test("separate fulfilled total and unmet distribution", () => {
  const s = academicCreditSummary(nodes);
  assert.deepEqual(s.warnings,[{name:"distribution",gaps:["lab 0/2"]}]);
  assert.equal(s.passed,false);
  const extra = academicCreditSummary([{...base, earnedCredit:125}]);
  assert.equal(extra.remaining,0);
  assert.equal(extra.passed,false);
});
test("exclude concurrent enrollment, repeats, pending seats and prior passes", () => {
  const p = projectCredits(status,{lab,practice},[entry(lab[0]),entry(lab[0]),entry(lab[1]),entry(practice[1]),{...practice[0],sxbj:"0"}]);
  assert.equal(p.overlap,1);
  assert.equal(p.subtotal,86.25);
  assert.equal(p.studyCredits,2);
  assert.equal(p.newCredits,3);
  assert.deepEqual(withFuture(p,new Set(["placement"])), {planned:6,total:92.25,gap:27.75});
  assert.equal(withFuture(p,new Set()).planned,0);
});
test("unmatched classes and incomplete reads are explicit", () => {
  const p = projectCredits(status,{practice},[entry(lab[0])]);
  assert.equal(p.missing,1);
  assert.equal(p.warnings.length,2);
  assert.equal(p.subtotal,81.25);
});
test("deduplicate per course across groups and normalize display names", () => {
  const p=projectCredits(status,{practice:[...practice,...lab],lab},[{...entry(lab[0]),kchId:"other",name:" art "}]);
  assert.equal(p.studyCredits,2);
  assert.equal(p.overlap,1);
  assert.equal(p.missing,0);
});
test("exclude original payloads and internal ids from the export", () => {
  const out=JSON.stringify(exportCreditData(status,{lab:[{...lab[0],kchId:"private-user",score:76}]}));
  assert.doesNotMatch(out,/private-user|rawHtml|score|xh_id|kchId/);
  assert.match(out,/art/);
});
test("cached leaf supersedes obsolete embedded rows", () => {
  assert.deepEqual(academicFilterNatures([{id:"lab",courses:[{courseNature:"obsolete"}]}],{lab}), ["必修"]);
});

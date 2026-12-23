import test from "node:test";
import assert from "node:assert/strict";
import { defaults, submitPlan } from "../frontend/src/features/smart/engine.js";
import { canRetryRead, daySummary, manualComplete, manualPool, matchPicker, pickKey, selectedPlan } from "../frontend/src/features/smart/picking.js";

const form = {...defaults, mode:"custom", manual:true, query:"美术", allowedDays:[1,2],preferredDay:2};
const base = {categoryId:2, kchId:"A", courseName:"美术基础", teacherName:"教师甲",
  classNo:"00001", jxbId:"class-one", doJxbId:"op-1", slots:[[1,2,3]], sksj:"星期二第3节{1周}",
  location:"教学楼", timeComplete:true, capacity:"20", selectedCount:"20", creditValue:1};
const alt = {...base, classNo:"00002", jxbId:"class-two", doJxbId:"op-2", selectedCount:"17"};
const fresh = {...base, selectedCount:"19", doJxbId:"op-new"};
const table = {entries:[],currentCredit:0,maxCredit:8};
const scan = {includeFull:true, partial:false, needs:{groups:[]}, table, sections:[base,alt]};

test("manual pool lists verified full classes, never treats a hypothetical seat as real",()=>{
  const rows=manualPool(scan,form);
  assert.deepEqual(rows.map(r=>r.full),[false,true]);
  assert.equal(matchPicker(rows[1],"００００１"),true);
  assert.equal(matchPicker(rows[1],"教师甲"),true);
  assert.deepEqual(selectedPlan(scan,form,[],[]).chosen,[]);
  assert.deepEqual(selectedPlan(scan,form,[],[pickKey(base)]).chosen,[]);
  assert.equal(scan.sections[0].selectedCount,"20");
  assert.equal(daySummary(form),"仅周一、周二 · 周二优先");
});

test("selected full class reopens; next scan uses the new operation, no substitution", async()=>{
  const key=pickKey(base);
  const data={...scan,includeFull:false,sections:[alt,fresh]};
  const plan=selectedPlan(data,form,[],[key]);
  assert.deepEqual(plan.chosen,[fresh]);
  const events=[];
  const io={ensure(){},note(){},table(){},record:(c,s)=>events.push(s),
    uncertain(){assert.fail("unexpected uncertain result")},
    choose: async p=>{
      assert.equal(p.doJxbId,"op-new");
      assert.equal(p.smartSelection.classNo,"00001");
      return {ok:true,timetable:{...table,currentCredit:1,entries:[{...fresh,sxbj:"1"}]}};
    }};
  const {taken}=await submitPlan(io,plan.chosen,table,"fixture");
  assert.deepEqual(events,["success"]);
  assert.equal(manualComplete(manualPool(scan,form),taken),true);
});

test("manual selection is bound to the exact previously reviewed class",()=>{
  for(const change of [{classNo:"3"},{jxbId:"x"},{kchId:"B"},{teacherName:"乙"},{location:"外地"},
    {sksj:"星期二第3节{2周}"},{slots:[[2,2,3]]},{remark:"需自备材料"},{creditValue:2},{categoryId:1}]) {
    const data={...scan,sections:[alt,{...fresh,...change}]};
    assert.equal(selectedPlan(data,form,[],[pickKey(base)]).chosen.length,0);
  }
  assert.equal(manualPool({...scan,partial:true},form).length,0);
  assert.equal(manualPool({...scan,sections:[{...base,jxbId:""}]},form).length,0);
});

test("full classes cannot bypass conflicts, missing time, dates, credits or duplicate checks",()=>{
  for (const item of [{timeComplete:false},{slots:[[1,3,3]]},{capacity:"unknown"},{selectedCount:"?"},
    {creditValue:9},{slots:[[1,2,3],[1,4,3]]}]) {
    assert.deepEqual(manualPool({...scan,sections:[{...base,...item}]},form),[]);
  }
  for(const original of [alt,{...alt,kchId:"B",courseName:"其它课",jxbId:"other"}]){
    assert.deepEqual(manualPool({...scan,table:{...table,entries:[original]}},form),[]);
  }
  assert.equal(selectedPlan(scan,{...form,manual:false},[],[]).chosen[0],alt);
});

test("only recover from transient reads, never authentication, throttling or uncertain writes",()=>{
  for (const code of ["smart_timeout","smart_network","smart_busy"]) assert.ok(canRetryRead({code}));
  for (const status of [401,403,409,429]) assert.ok(!canRetryRead({code:"smart_timeout",status}));
  for (const code of ["smart_preflight","smart_session_changed","smart_format","uncertain","smart_pagination"]) assert.ok(!canRetryRead({code}));
});

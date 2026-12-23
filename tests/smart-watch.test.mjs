import test from "node:test";
import assert from "node:assert/strict";
import { beginWatch, reserveWriter, retryReadDelay, signalWatch } from "../frontend/src/features/smart/watch.js";
import { calendarCells, canRefilter, requestSlot, slotDefaults, toggleSlot } from "../frontend/src/features/smart/slotSearch.js";

function host(mobile=false) {
  const log=[], listeners={};
  return {log,listeners,
    chrome:{webview:{postMessage:msg=>log.push(msg)}},
    ZjnuWatch:mobile ? {setActive:on=>log.push(on)} : undefined,
    addEventListener:(k,cb)=>listeners[k]=cb,removeEventListener:k=>delete listeners[k],
    setInterval:(cb,ms)=>{assert.equal(ms,10000);listeners.tick=cb;return 11},
    clearInterval:id=>{assert.equal(id,11);delete listeners.tick},
  };
}
test("desktop watch signals one active lease, tray and verified confirmations",()=>{
  const w=host(), job={};
  const release=beginWatch(job,w);
  w.listeners.tick();
  signalWatch("hide",w);
  signalWatch("confirmed",w);
  release(); release();
  assert.deepEqual(w.log,["active","active","hide","confirmed","idle"].map(t=>"zjnu-watch:"+t));
  assert.deepEqual(w.listeners,{});
});
test("suspension prevents the next operation, expiry interrupts a read but never replays a write",()=>{
  let t=0, aborts=0;
  const w=host(),job={abortRead(){aborts++}};
  const close=beginWatch(job,w,()=>t);
  t=120000;
  job.checkHeartbeat();
  w.listeners.tick();
  assert.equal(job.stop,true);
  assert.equal(aborts,1);
  close();
  assert.deepEqual(w.log,["zjnu-watch:active","zjnu-watch:attention","zjnu-watch:idle"]);
});
test("Android timeout stops the active watch, idle is sent once",()=>{
  const w=host(true),job={};
  const close=beginWatch(job,w);
  w.listeners["zjnu-watch-timeout"]();
  w.listeners.tick();
  close();close();
  assert.ok(job.stale);
  assert.deepEqual(w.log,[true,false]);
});
test("retry is bounded and only permitted for transient read failures",()=>{
  for(const code of ["smart_timeout","smart_busy","smart_network"]){
    assert.deepEqual([1,2,3,4,100].map(n=>retryReadDelay({code},n)),[60000,120000,240000,300000,300000]);
    for(const status of [401,403,409,429]) assert.equal(retryReadDelay({status,code},1),0);
  }
  for(const code of ["smart_format","smart_pagination","uncertain","session_expired"])assert.equal(retryReadDelay({code},1),0);
});
test("a second client cannot reserve an occupied writer", async()=>{
  await assert.rejects(reserveWriter({request:async (key,o,cb)=>cb(null)}),/另一个窗口/);
  let unlocked=false;
  const end=await reserveWriter({request:async (key,o,cb)=>{await cb({});unlocked=true}});
  assert.equal(unlocked,false);end();await Promise.resolve();assert.equal(unlocked,true);
});
test("calendar search routes only an intent and never interferes with an active watch",()=>{
  const s={schedule:{},bootstrap:{smartSession:"demo"}};
  assert.equal(requestSlot(s,[[7,0]],true),true);
  assert.equal(s.activeTab,"smart");
  const first=s.slotRequest;
  s.smartRunning=true;
  assert.equal(requestSlot(s,[[1,4]]),false);
  assert.equal(s.slotRequest,first);
  const f=slotDefaults({},first.slots,first.onlineOnly);
  assert.deepEqual([f.mode,f.maxCourses,f.manual,f.onlineOnly],["slot","1",true,true]);
  const scan={includeFull:true,profile:{},when:Date.now()};
  assert.ok(canRefilter(scan,f,{...f,onlineOnly:false},false));
  assert.ok(!canRefilter({...scan,partial:true},f,f,false));
  assert.ok(!canRefilter(scan,f,f,true));
  assert.ok(!canRefilter(scan,f,{...f,category:"8"},false));
});
test("selected and proposed classes are rendered by week without duplicates",()=>{
  const a={name:"选课甲",slots:[[1,2,3],[2,2,3]]},b={courseName:"选课乙",slots:[[3,2,3]]};
  assert.deepEqual(calendarCells([a],[b]).get("2/3").map(x=>x.planned),[false,true]);
  assert.deepEqual(calendarCells([a],[b],3).get("2/3").map(x=>x.label),["选课乙"]);
  assert.deepEqual(toggleSlot([[2,3],[3,4]],2,0,true),[[2,0],[3,4]]);
  assert.deepEqual(toggleSlot([[2,0],[3,4]],2,5,true),[[2,5],[3,4]]);
});

import {webcrypto} from "node:crypto";
import {checkpoint,clearCheckpoint,listenForRecovery,validateRecovery} from "../frontend/src/features/smart/recovery.js";
import {defaults} from "../frontend/src/features/smart/engine.js";
import {pickKey} from "../frontend/src/features/smart/picking.js";

async function savedJob() {
  const w=Object.assign(host(),{crypto:webcrypto,setTimeout,clearTimeout});
  const listeners=new Set();
  Object.assign(w.chrome.webview,{
    addEventListener:(_,f)=>listeners.add(f), removeEventListener:(_,f)=>listeners.delete(f),
  });
  w.send=data=>Promise.all(Array.from(listeners,f=>f({data})));
  const now=Date.now(),job={session:"synthetic-session",until:now+60000};
  const table={entries:[],currentCredit:0,maxCredit:28};
  const key=pickKey({categoryId:0,kchId:"mock",jxbId:"x",classNo:"99",courseName:"样例",creditValue:1,doJxbId:"volatile-id"});
  const save=()=>checkpoint(job,slotDefaults(defaults,[[7,0]],true),table,[key],new Set(),["volatile-id"],[],now+10000,w);
  await save();
  const raw=w.log[0].slice("zjnu-watch:checkpoint:".length);
  return {job,table,w,now,key,raw,save};
}
test("wait checkpoint is scoped to this session and timetable and excludes operation data",async()=>{
  const {job,table,w,now,key,raw,save}=await savedJob();
  assert.ok(job.saved);
  assert.doesNotMatch(raw,/synthetic-session|volatile-id/);
  const restored=await validateRecovery(raw,job.session,table,now,w);
  assert.equal(restored.choices[0].key,key);
  assert.equal(restored.form.onlineOnly,true);
  for(const args of [["different",table,now],[job.session,{...table,currentCredit:1},now],
      [job.session,table,job.until],[job.session,{...table,partial:true},now]]) {
    await assert.rejects(validateRecovery(raw,...args,w));
  }
  job.writing=true;await save();job.writing=false;job.stop=true;await save();
  assert.equal(w.log.length,1);
});
test("clearing a wait checkpoint requires a matching desktop receipt before writing",async()=>{
  const {job,w}=await savedJob();
  const ack=clearCheckpoint(job,w);
  await w.send("zjnu-watch:cleared:stale");
  assert.equal(job.saved,true);
  await w.send(w.log.at(-1).replace(":clear:",":cleared:"));
  await ack;
  assert.equal(job.saved,false);
  job.saved=true;
  w.setTimeout=cb=>queueMicrotask(cb);
  await assert.rejects(clearCheckpoint(job,w),/未收到/);
  assert.equal(job.saved,true);
});
test("desktop resume consumes the checkpoint once and reports a mismatched session",async()=>{
  const {job,w,table,raw}=await savedJob();
  let resumed=0,errors=0;
  for(const smartSession of [job.session,"different"]) {
    const unbind=listenForRecovery({authenticated:true,smartSession},()=>table,()=>resumed++,()=>errors++,w);
    assert.equal(w.log.at(-1),"zjnu-watch:ready");
    await Promise.all([1,2].map(()=>w.send("zjnu-watch:resume:"+raw)));
    unbind();
  }
  assert.deepEqual([resumed,errors],[1,1]);
  assert.deepEqual(w.log.slice(-2),["zjnu-watch:attention","zjnu-watch:idle"]);
});

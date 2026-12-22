import test from "node:test";
import assert from "node:assert/strict";
import { discover, defaults, assemble } from "../frontend/src/features/smart/engine.js";
import { completion, directoryStatus, groupCoverage, stoppedPreview } from "../frontend/src/features/smart/completion.js";
import { explainEmpty, rankedReasons } from "../frontend/src/features/smart/diagnostics.js";
import { boundedRead, cancelled, clockEnd, failure, requestSmart, chooseOnce } from "../frontend/src/features/smart/transport.js";

const categories = [{id:0,name:"主修课程"}, {id:1,name:"通识选修课"}];
const f = {...defaults,mode:"custom",query:"测试"};
const profile = { grades:[], lessons:[], status:{ complete:true, nodes:[
  {id:"g",name:"专业选修",isLeaf:true,requiredCredit:2,earnedCredit:0,courses:[]},
]}};
const row = n => ({courseName:"测试课"+n,kchId:"TEST"+n,creditValue:1});
const response = (categoryId,page) => ({
  categoryId,page,courses:[row(categoryId*10+page)],hasMore:!categoryId && page<4, nextPage:page+1,
});
const school = (overrides={}) => {
  const trace = [], requests = [];
  return {
    trace,requests,allowPartial:true,cachedPreview:true, note(){}, table(){},
    progress:e=>trace.push(e),
    async post(path,{categoryId,page}) {
      assert.equal(path,"/api/courses/search");
      requests.push([categoryId,page]);
      return response(categoryId,page);
    },
    async get(path) {
      if(path.startsWith("/api/timetable")) return {currentCredit:0,maxCredit:20,entries:[]};
      const url = new URL(path,"https://example.invalid");
      const id = url.searchParams.get("kch_id");
      assert.equal(url.searchParams.get("refresh"),"0");
      return {kchId:id,classes:[{doJxbId:id+"-s",classNo:id,slots:[[1,1,Number(id.slice(4))]],capacity:30,selectedCount:5}]};
    },
    ...overrides,
  };
};
const timeout = () => Object.assign(Error("network timeout"),{status:504,code:"smart_timeout"});
test("a failed fourth page retains good courses and shows the precise failure",async()=>{
  const io = school({async post(_,v){
    if(v.page===4) throw timeout();
    return {...response(v.categoryId,v.page),cached:v.page===2};
  }});
  const scan = await discover(io,f,categories,profile);
  assert.ok(scan.partial);
  assert.equal(scan.stats.pages,4);
  assert.equal(scan.stats.reused,1);
  assert.equal(scan.stats.classes,4);
  assert.deepEqual(scan.stats.sources.map(s=>s.state),["failed","complete"]);
  assert.equal(scan.stats.issues[0].where,"主修课程 · 第 4 页");
  assert.equal(scan.stats.issues[0].status,504);
  assert.equal(scan.stats.issues[0].code,"smart_timeout");
  assert.equal(io.trace.find(e=>e.pages===3).offered,3);
  assert.equal(assemble(scan,f).chosen.length,4);
});
test("a class-detail outage still shows the other rows in preview but live monitoring stops",async()=>{
  for(const preview of [true,false]){
    const io=school({allowPartial:preview});
    const get=io.get;
    io.get=path=>{if(path.includes("TEST2")) throw timeout(); return get(path);};
    if(!preview){await assert.rejects(discover(io,f,categories,profile),{code:"smart_timeout"}); continue;}
    const scan=await discover(io,f,categories,profile);
    assert.ok(scan.partial);
    assert.match(scan.stats.issues[0].where,/测试课2.*教学班/);
    assert.equal(scan.stats.checked,4);
    assert.ok(!scan.sections.some(s=>s.kchId==="TEST2"));
  }
});
test("malformed results cannot masquerade as a genuine zero-match or trigger endless requests",async()=>{
  const io=school({async post(){return {courses:[],hasMore:true,nextPage:2};}});
  const scan=await discover(io,f,[...categories,{id:2,name:"其他"}],profile);
  assert.equal(scan.stats.halted,true);
  assert.equal(scan.stats.sources[2].state,"pending");
  assert.match(explainEmpty(scan,assemble(scan,f),[]),/未能读取/);
});
test("stale sessions, denial, throttling and interruption terminate all lookup immediately",async()=>{
  for(const v of [401,403,409,429,cancelled,clockEnd]){
    let hits=0;
    const error=typeof v==="number"?Object.assign(Error("stop"),{status:v}):v;
    const io=school({async post(){ hits++; throw error; }});
    await assert.rejects(discover(io,f,categories,profile),e=>e===error);
    assert.equal(hits,1);
  }
});
test("unmatched keywords and genuine empty catalogues have different next steps",async()=>{
  const filters={...f,query:"其他专业"};
  const scan=await discover(school(),filters,categories,profile);
  const plan=assemble(scan,filters);
  assert.deepEqual(rankedReasons(scan,plan),[["未命中限定课名或课号",5]]);
  assert.match(explainEmpty(scan,plan,[]),/关键词/);
  const empty=await discover(school({async post(){return {courses:[],hasMore:false}}}),f,categories,profile);
  assert.equal(empty.partial,false);
  assert.match(explainEmpty(empty,assemble(empty,f),[]),/开放时间/);
});
test("full classes show a count and actionable explanation",async()=>{
  const io=school(), read=io.get;
  io.get=async path=>{
    const response=await read(path);
    if(response.classes) response.classes[0].selectedCount=30;
    return response;
  };
  const scan=await discover(io,f,categories,profile);
  const plan=assemble(scan,f);
  assert.match(explainEmpty(scan,plan,[]),/教学班已满/);
  assert.deepEqual(rankedReasons(scan,plan),[["教学班已满",5]]);
});
test("abort immediately releases a non-cooperating read and does not leak cancellation to the retry", async()=>{
  const job={until:Infinity};
  let active;
  const reading=boundedRead(job,s=>{active=s;return new Promise(()=>{});},18000);
  job.abortRead();
  await assert.rejects(reading,e=>e===cancelled);
  assert.ok(active.aborted);
  assert.equal(job.abortRead,null);
  assert.equal(await boundedRead(job,()=>Promise.resolve("ready"),500),"ready");
});
test("timeouts include decoding, never replay writes and never extend a watch",async t=>{
  const job={until:Infinity};
  await assert.rejects(boundedRead(job,()=>new Promise(()=>{}),8),{code:"smart_timeout"});
  await assert.rejects(boundedRead({until:Date.now()-1},()=>assert.fail(),5000),e=>e===clockEnd);
  let count=0;
  t.mock.method(globalThis,"fetch",async(path,{signal})=>{
    assert.equal(path,"/api/choose");
    count++;
    return new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("aborted"))));
  });
  await assert.rejects(chooseOnce({},8),/勿重复提交/);
  assert.equal(count,1);
});
test("only the read-only session transport sends screening headers",async t=>{
  const job={until:Infinity,session:"test",id:"example",mode:"preview"};
  let hits=0;
  t.mock.method(globalThis,"fetch",async(path,{signal,headers})=>{
    hits++;
    assert.equal(headers["X-Smart-Scan"],job.id);
    assert.equal(headers["X-Smart-Mode"],job.mode);
    assert.equal(headers["X-Smart-Session"],job.session);
    assert.ok(signal);
    return new Response('{"ok":true}');
  });
  await requestSmart(job,"/api/timetable?refresh=1");
  await requestSmart(job,"/api/courses/search",{categoryId:0,page:1});
  job.mode="fresh";
  await requestSmart(job,"/api/courses/search",{categoryId:0,page:1});
  job.mode="live";
  await requestSmart(job,"/api/classes?kch_id=DEMO");
  assert.throws(()=>requestSmart(job,"/api/choose",{}),/仅允许/);
  assert.equal(hits,4);
});
test("operator messages do not expose server HTML, tokens or student numbers",()=>{
  for (const message of ["<html>example</html>","sessionid=stub","cookie=stub","https://example.invalid","123456789012"])
    assert.ok(!failure(Error(message)).message.includes(message));
});

test("non-JSON access errors retain HTTP status and halt the scan",async t=>{
  const job={until:Infinity,session:"test",id:"mock",mode:"preview"};
  t.mock.method(globalThis,"fetch",async()=>new Response("<html>expired</html>",{status:401}));
  await assert.rejects(requestSmart(job,"/api/timetable"),error=>error.status===401 && !error.message.includes("html"));
});
test("fresh previews verify all returned pages even when a later one fails",async()=>{
  const io=school({cachedPreview:false,async post(_,v){
    if(v.page===4) throw timeout();
    return response(v.categoryId,v.page);
  }});
  const read=io.get;
  io.get=path=>read(path.replace("refresh=1","refresh=0"));
  const scan=await discover(io,f,categories,profile);
  assert.ok(scan.partial);
  assert.deepEqual(scan.sections.map(s=>s.kchId),["TEST1","TEST2","TEST3","TEST11"]);
});

const paginationFailure=()=>Object.assign(Error("分页异常"),{status:502,code:"smart_pagination"});
test("an outage and eleven nonmatches expose all eleven names and keep completed art separate",async()=>{
  const sources=[...categories,...Array.from({length:5},(_,i)=>({id:i+2,name:"其他"+i}))];
  const filters={...f,query:"钢琴"};
  const io=school({async post(_,{categoryId}){
    if(categoryId===0) throw paginationFailure();
    return {categoryId,page:1,hasMore:false,courses:categoryId===6 ?
      [row(11)] : [row(2*categoryId-1),row(2*categoryId)]};
  }});
  const scan=await discover(io,filters,sources,profile);
  const plan=assemble(scan,filters);
  const info=completion(scan,plan);
  assert.equal(scan.offered,11);
  assert.equal(scan.stats.classes,0);
  assert.equal(info.completed,6);
  assert.equal(info.ready.length,0);
  const rows=info.sources.flatMap(s=>s.rows);
  assert.deepEqual(rows.map(r=>r.course.courseName),Array.from({length:11},(_,i)=>"测试课"+(i+1)));
  assert.ok(rows.every(r=>directoryStatus(r)==="未命中限定课名或课号"));
  assert.match(explainEmpty(scan,plan,[]),/已读 11 门/);
  assert.equal(groupCoverage({id:"a",kind:"art"},scan),"complete");
  assert.equal(groupCoverage({id:"b",kind:"required"},scan),"partial");
  assert.equal(groupCoverage({id:"c",kind:"sports"},scan),"outside");
});
test("ready includes independent alternatives but never a full class or an unverified directory entry",async()=>{
  const io=school({async post(_,{categoryId}){
    if(!categoryId) throw paginationFailure();
    return {categoryId,page:1,hasMore:false,courses:[row(1),row(2)]};
  }});
  const read=io.get;
  io.get=async path=>{
    if(path.includes("TEST2")) throw timeout();
    const data=await read(path);
    if(data.classes) {
      const c=data.classes[0];
      data.classes.push({...c,classNo:"B",doJxbId:"other"},{...c,classNo:"C",doJxbId:"full",selectedCount:30});
    }
    return data;
  };
  const scan=await discover(io,f,categories,profile);
  const info=completion(scan,assemble(scan,f));
  assert.equal(info.chosen.size,1);
  assert.equal(info.courses,1);
  assert.equal(info.ready.length,2);
  assert.equal(info.completed,0);
  assert.equal(info.sources[1].available,2);
  assert.equal(info.sources[1].proposed,1);
  assert.ok(!info.ready.some(s=>s.classNo==="C"));
  assert.match(directoryStatus(info.sources[1].rows[1]),/班级核对失败/);
  assert.equal(scan.stats.sources[1].state,"failed");
  assert.equal(io.trace.at(-1).availableCount,2);
  assert.equal(completion(scan,assemble(scan,f,["other"])).ready.length,1);
});
test("explicit stop preserves completed sections before the next category and marks them preview only",async()=>{
  let tracked;
  const io=school({trackPreview:s=>tracked=s,async post(_,{categoryId,page}){
    if(categoryId===1) throw cancelled;
    return response(categoryId,page);
  }});
  await assert.rejects(discover(io,f,categories,profile),e=>e===cancelled);
  const preview=stoppedPreview(tracked);
  assert.ok(preview.partial && preview.stopped);
  assert.equal(stoppedPreview(null),null);
  assert.deepEqual(preview.stats.sources.map(s=>s.state),["complete","stopped"]);
  assert.equal(io.trace.at(-1).recent.length,4);
  assert.equal(completion(preview,assemble(preview,f)).courses,4);
});
test("a focused check includes only the requested category, including category zero",async()=>{
  for(const id of [0,1]){
    const io=school();
    const scan=await discover(io,{...f,category:String(id)},categories,profile);
    assert.ok(io.requests.length && io.requests.every(([i])=>i===id));
    assert.equal(scan.partial,false);
    assert.equal(scan.stats.sources.length,1);
    assert.equal(scan.stats.sources[0].state,"complete");
  }
});

test("a throttled read stops all further requests while the view can retain the successful category",async()=>{
  let tracked, hits=0;
  const denied=Object.assign(Error("stop"),{status:429});
  const io=school({trackPreview:s=>tracked=s,async post(_,{categoryId,page}){
    ++hits;
    if(categoryId===1) throw denied;
    return response(categoryId,page);
  }});
  await assert.rejects(discover(io,f,[...categories,{id:2,name:"其他"}],profile),e=>e===denied);
  const partial=stoppedPreview(tracked,failure(denied,"通识选修课 · 第 1 页"));
  assert.equal(hits,5);
  assert.equal(partial.partial,true);
  assert.equal(partial.stopped,false);
  assert.equal(partial.stats.issues[0].status,429);
  assert.deepEqual(partial.stats.sources.map(s=>s.state),["complete","stopped","pending"]);
  assert.equal(partial.stats.sources[0].verified,4);
  assert.equal(completion(partial,assemble(partial,f)).courses,4);
});

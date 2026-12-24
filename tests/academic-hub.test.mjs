import { test } from "node:test";
import assert from "node:assert/strict";
import { extractRecords,rankCheck,resumeText,schoolFirstPrizes } from "../frontend/src/features/academic/achievements.js";
import { exportRecords,restoreRecords } from "../frontend/src/features/academic/awardFile.js";
import { appLink,availableServices,filterServices,noticesFor,portalUrl } from "../frontend/src/features/academic/studentServices.js";
import { angles,attachMotion } from "../frontend/src/shared/cardMotion.js";

test("personal import filters rejected, pending and duplicate awards",()=>{
  const table="获奖名称\t获奖等级\t学年\t审核状态\n校一等奖学金\t\t2025\t通过\n校一等奖学金\t\t2025\t通过\n乙\t二等\t2025\t未通过\n丙\t三等\t2025\t审核中";
  const got=extractRecords(table,"奖学金");
  assert.equal(got.skipped,3);
  assert.equal(got.rows[0].confirmed,false);
  assert.equal(schoolFirstPrizes(got.rows),0);
  got.rows[0].confirmed=true;
  assert.equal(schoolFirstPrizes(got.rows),1);
  assert.equal(extractRecords("暂无奖学金申请记录","奖学金").empty,true);
  assert.ok(extractRecords("获奖名称\t学号\nA\t1","奖学金").error);
  assert.ok(extractRecords(null,"奖学金").error);
});
test("resume only includes confirmed and selected records, with no automatic ID or hours",()=>{
  const book={role:"算法实习生",profile:{college:"示例学院",number:"student-number",gpa:"3.2",hours:25},
    records:[{name:"奖A",confirmed:false},{name:"奖B",confirmed:true,selected:false},{name:"奖C",confirmed:true,date:"2026"}]};
  for(const style of ["resume","intro"]) {
    const draft=resumeText(book,style);
    assert.match(draft,/奖C/);
    assert.match(draft,/示例学院/);
    assert.doesNotMatch(draft,/奖A|奖B|student-number|25/);
  }
  assert.equal(resumeText({records:[]}),"");
});
test("backups omit personal details and cannot confirm awards on import",()=>{
  const row={kind:"奖学金",name:"测试项目",level:"一等",date:"2025",confirmed:true,account:"private"};
  const json=exportRecords([row,row]);
  assert.doesNotMatch(json,/private|confirmed/);
  assert.equal(restoreRecords(json).length,1);
  assert.equal(restoreRecords(json)[0].confirmed,false);
  assert.throws(()=>restoreRecords('{"format":"zjnu.awards.1","rows":[null]}'));
  assert.throws(()=>restoreRecords("[]"));
});
test("rank reports an exact gap at the 30 percent boundary",()=>{
  assert.deepEqual(rankCheck("4","10"),{limit:3,miss:1,ratio:40});
  assert.equal(rankCheck("3","10").miss,0);
  assert.equal(rankCheck("12","11"),null);
  assert.equal(rankCheck("0","0"),null);
});
test("fallback service directory supports a direct official route, filters and maintenance",()=>{
  const rows=availableServices(null);
  assert.equal(rows.length,12);
  assert.match(appLink(rows[0]),/^https:\/\/xsfw\.zjnu\.edu\.cn\/xsfw\/sys\/jxjapp\//);
  const entry={id:rows[0].id,name:"重复",closed:true};
  const extra={id:"1234567890123456",name:"咨询与查询",categories:["测试部"],key:"danger",native:{tab:"invalid"}};
  const next=availableServices([null,entry,extra,extra,{name:"bad",id:"x"}]);
  assert.equal(next.length,13);
  assert.equal(next[0].closed,true);
  assert.equal(filterServices(next,"查询 咨询","测试部").length,1);
  assert.equal(appLink(next.at(-1)),"https://ehall.zjnu.edu.cn/appShow?appId="+extra.id);
  assert.equal(next.at(-1).native,undefined);
  assert.equal(appLink({id:"bad"}),portalUrl);
});
test("application notices stay distinct from recommendations and results",()=>{
  const result={title:"奖学金申请名单公示",url:"https://xsc.zjnu.edu.cn/2026/1021/c3508a1/page.htm"};
  const apply={title:"奖学金申请通知",url:"https://xsc.zjnu.edu.cn/2026/1010/c3509a2/page.htm"};
  const data={groups:{honors:{items:[result,apply,{...apply,url:"https://outside.example"}],stale:true},awards:{items:[result]}}};
  assert.equal(noticesFor(data,"apply").length,1);
  assert.equal(noticesFor(data,"result")[0].date,"2026-10-21");
  assert.equal(noticesFor(data,"result")[0].stale,true);
  assert.equal(noticesFor(data,"all").length,2);
});
test("motion math stays bounded and follows the pointer",()=>{
  assert.equal(angles(0,0,100,80).ry,-6);
  assert.equal(angles(200,160,100,80).rx,-5);
  assert.equal(angles(60,40,120,80).x,50);
  assert.ok(angles(1000,0,1000,300).ry<1);
});
test("pointer motion cleans up on leave and is suppressed for touch and reduced motion",t=>{
  const events={}, props=new Map(),reduce={matches:false};
  const card={isConnected:true,style:{setProperty:(k,v)=>props.set(k,v),removeProperty:k=>props.delete(k)},
    closest:s=>s.includes(".lift-card")?card:null,matches:()=>false,
    getBoundingClientRect:()=>({width:150,height:100,top:0,left:0}),
    setAttribute:(k,v)=>props.set(k,v),removeAttribute:k=>props.delete(k)};
  const root={contains:()=>true,addEventListener:(k,f)=>events[k]=f,removeEventListener:k=>delete events[k]};
  let render;
  globalThis.window={...root,matchMedia:()=>reduce};
  globalThis.requestAnimationFrame=f=>{render=f;return 1;};
  globalThis.cancelAnimationFrame=()=>{};
  t.after(()=>{delete globalThis.window;delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame;});
  const cleanup=attachMotion(root);
  const event={target:card,pointerType:"mouse",clientX:35,clientY:15};
  events.pointermove(event);render();assert.equal(props.get("data-raised"),"true");
  assert.notEqual(parseFloat(props.get("--rx")),0);
  events.pointerleave();assert.equal(props.size,0);
  render=null;events.pointermove({...event,pointerType:"touch"});assert.equal(render,null);
  reduce.matches=true;events.pointermove(event);assert.equal(render,null);
  cleanup();assert.equal(Object.keys(events).length,0);
});

import { loginFeedback } from "../frontend/src/features/auth/loginFeedback.js";
test("403 messages distinguish local transport from school stage without retrying",()=>{
  assert.match(loginFeedback({status:403,message:"HTTP 403"}),/本机登录接口/);
  assert.match(loginFeedback(Error("获取登录公钥返回 HTTP 403。尚未向教务系统提交账号密码。")),/教务访问受限.*登录公钥.*尚未/);
  assert.match(loginFeedback(Error("提交登录表单返回 HTTP 403，未自动重试。")),/登录表单.*未自动重试/);
  assert.match(loginFeedback(new TypeError("failed to fetch")),/本机服务/);
});

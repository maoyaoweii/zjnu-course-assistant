import {test} from "node:test";
import assert from "node:assert/strict";
import {freshThread,askAssistant,chatStatus,describeStatus,previousQuestion,withContext} from "../frontend/src/features/academic/chatThread.js";

test("explicit follow-up keeps the previous ID, fresh conversation clears it",async()=>{
  const app={assistantChat:{...freshThread(),independent:false}};
  const sent=[];
  async function post(_,payload){sent.push(payload);return {state:"ok",reply:"答",conversationId:sent.length===1?"a":""};}
  await askAssistant(app,post,"你好");
  await askAssistant(app,post,"奖学金");
  assert.equal(app.assistantChat.conversationId,"a");
  app.assistantChat=freshThread("新提问");
  await askAssistant(app,post);
  assert.deepEqual(sent.map(s=>s.conversationId),["","a",""]);
  assert.equal(app.assistantChat.messages.length,2);
});
test("old empty response is visibly failed and the draft stays editable",async()=>{
  const app={assistantChat:freshThread("奖学金")};
  await askAssistant(app,async()=>({state:"ok",reply:"",conversationId:""}));
  assert.equal(app.assistantChat.draft,"奖学金");
  assert.equal(app.assistantChat.messages.at(-1).failed,true);
  assert.equal(app.assistantChat.busy,false);
});
test("two identical clicks make only one request and retain a newer unsent draft",async()=>{
  const app={assistantChat:freshThread("第一条")};
  let finish,calls=0;
  const post=()=>{calls++;return new Promise(r=>{finish=r;});};
  const first=askAssistant(app,post);
  app.assistantChat.draft="正在输入第二条";
  await askAssistant(app,post);
  finish({state:"error",code:"timeout",message:"超时"});
  await first;
  assert.equal(calls,1);
  assert.equal(app.assistantChat.draft,"正在输入第二条");
});
test("existing SSO is not conflated with working AI authorization",()=>{
  assert.match(describeStatus(chatStatus({loggedIn:false,hasCas:true,casState:"ok"})),/发送时连接/);
  assert.match(describeStatus(chatStatus({loggedIn:false,hasCas:true,casState:"pending"})),/待确认/);
  assert.match(describeStatus(chatStatus({loggedIn:true,hasCas:true})),/已取得 AI 授权/);
});
test("expired AI authorization keeps the draft without forcing a password submission",async()=>{
  const app={assistantChat:{...freshThread("问题"),status:{ready:true,current:true,hasCas:true}}};
  await askAssistant(app,async()=>({state:"need_login",code:"ai_expired",message:"AI 已过期"}));
  assert.equal(app.assistantChat.status.ready,false);
  assert.equal(app.assistantChat.status.hasCas,true);
  assert.equal(app.assistantChat.messages.at(-1).needLogin,false);
  assert.equal(app.assistantChat.draft,"问题");
});
test("resolving after workspace change does not populate another account",async()=>{
  const app={assistantChat:freshThread("私人问题")};
  await askAssistant(app,async()=>{
    app.assistantChat=freshThread();
    return {state:"ok",reply:"旧回答"};
  });
  assert.equal(app.assistantChat.messages.length,0);
});

test("independent questions do not reuse the school's failed conversation ID",async()=>{
  const app={assistantChat:freshThread()};
  const payloads=[];
  const post=async(_,body)=>{payloads.push(body);return {state:"ok",reply:"回答",conversationId:"c"+payloads.length};};
  await askAssistant(app,post,"你好");
  await askAssistant(app,post,"浙师大有哪些奖学金");
  assert.deepEqual(payloads.map(x=>x.conversationId),["",""]);
  assert.equal(payloads[1].message,"浙师大有哪些奖学金");
  assert.equal(previousQuestion(app.assistantChat.messages),"浙师大有哪些奖学金");
  assert.equal(app.assistantChat.messages.length,4);
});
test("observed HTTP 200 one-event empty follow-up keeps history and prepares a fresh request",async()=>{
  const app={assistantChat:{...freshThread(),independent:false,status:{current:true,ready:true}}};
  const payloads=[];
  const post=async(_,body)=>{
    payloads.push(body);
    return body.conversationId?
      {state:"error",code:"empty_reply",diagnostic:{http:200,events:1,continued:true}}:
      {state:"ok",reply:"上次已答",conversationId:"demo"};
  };
  await askAssistant(app,post,"浙师大有哪些奖学金");
  await askAssistant(app,post,"申请需要准备哪些材料？");
  const thread=app.assistantChat;
  assert.equal(payloads.length,2);
  assert.equal(thread.independent,true);
  assert.equal(thread.conversationId,"");
  assert.equal(thread.messages.at(-1).reset,true);
  assert.match(thread.messages.at(-1).detail,/HTTP 200.*1 条事件/);
  assert.equal(thread.draft,"申请需要准备哪些材料？");
  const previous=previousQuestion(thread.messages);
  thread.draft=withContext(previous,thread.draft);
  assert.equal(thread.draft,"上一个问题：浙师大有哪些奖学金\n追问：申请需要准备哪些材料？");
  assert.equal(withContext(previous,thread.draft),thread.draft);
  assert.equal(payloads.length,2);
  await askAssistant(app,post);
  assert.equal(payloads[2].conversationId,"");
  assert.doesNotMatch(payloads[2].message,/上次已答/);
});

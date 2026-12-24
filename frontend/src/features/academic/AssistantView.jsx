import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { apiGet, apiPost } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { Bot, Send, LogIn, MessageSquarePlus, RefreshCw, GraduationCap, ExternalLink, LoaderCircle } from "lucide-react";
import { Button } from "../../components/ui/button";
import { askAssistant, chatStatus, describeStatus, freshThread, previousQuestion, withContext } from "./chatThread.js";
import "./assistant.css";

export function AssistantView() {
  const app = useAppContext();
  const {assistantChat: chat}=useSnapshot(app.state);
  const [checking,check]=useState(false);
  const input=useRef(null),list=useRef(null),seq=useRef(0);
  const status=chat.status;
  const last=chat.messages.at(-1);
  const previous=previousQuestion(chat.messages);
  const attach=(question)=>{
    const thread=app.state.assistantChat;
    thread.independent=true;
    thread.draft=withContext(previous,question);
    input.current?.focus();
  };
  const login=()=>{app.state.affairsPage="auth";app.tree.switchTab("affairs");};
  const awards=()=>app.tree.switchTab("awards");
  useEffect(()=>{
    const el=list.current;
    if(el)el.scrollTop=el.scrollHeight;
  },[chat.messages.length,chat.busy]);

  async function refresh() {
    const current=app.state.assistantChat;
    const request=++seq.current;
    check(true);
    const valid=()=>request===seq.current&&current===app.state.assistantChat;
    try {
      const d=await apiGet("/api/ai/status");
      if(valid()&&!current.busy)current.status=chatStatus(d);
    } catch {
      if(valid()&&!current.busy)current.status={unknown:true};
    }finally{if(request===seq.current)check(false);}
  }
  useEffect(()=>{refresh();return ()=>{seq.current++;};},[]);

  function newThread(draft=""){
    if(app.state.assistantChat.busy)return;
    app.state.assistantChat={...freshThread(draft),status:app.state.assistantChat.status};
    input.current?.focus();
  }
  const send=()=>askAssistant(app.state,apiPost);
  return <section className="as-view" aria-label="AI 导员">
    <div className="as-head">
      <div><h2><Bot size={20}/>AI 导员 · 浙师AI助手</h2>
        <p className="as-sub">{status?.externalOnly?"可在本地查看奖学金条件，也可打开学校 AI 官网。":"问题将发送给学校 AI。请勿输入密码、验证码或其他敏感信息。"}</p></div>
      <div className="as-actions">
        <Button size="sm" variant="outline" onClick={awards}><GraduationCap size={15}/>奖学金条件</Button>
        <Button size="sm" variant="outline" onClick={()=>newThread()} disabled={chat.busy||!status?.current||!chat.messages.length}><MessageSquarePlus size={15}/>新对话</Button>
      </div>
    </div>
    <div className="as-connection" role="status">
      <span className={status?.ready?"connected":""}>{describeStatus(status)}</span>
      <button disabled={checking||chat.busy} onClick={refresh}><RefreshCw size={13}/>刷新状态</button>
      {status&&!status.ready&&!status.externalOnly&&<button onClick={login}><LogIn size={13}/>查看统一认证</button>}
      <a href="https://chatbot.zjnu.edu.cn/" target="_blank" rel="noopener noreferrer">学校 AI 官网 <ExternalLink size={13}/></a>
    </div>
    {status&&!status.unknown&&!status.current&&<p className="as-version">本机后台仍在运行旧版。新版后台启动后可重置对话并查看详细报错。</p>}
    <div className="as-list" role="log" aria-label="当前对话" aria-live="polite" ref={list}>
      {status?.externalOnly&&<div className="as-empty">
        <Bot size={34}/><h3>在学校官网继续提问</h3>
        <p>公开版未内置校方接口密钥。打开官网后，请在学校页面自行登录。</p>
        <a href="https://chatbot.zjnu.edu.cn/" target="_blank" rel="noopener noreferrer">打开浙师 AI 助手 <ExternalLink size={15}/></a>
      </div>}
      {!status?.externalOnly&&!chat.messages.length&&<div className="as-empty">
        <Bot size={34}/><h3>想了解什么校园信息？</h3>
        <p>可直接提问，或点上方「奖学金条件」查看学校通知与个人差距。</p>
        <div className="as-prompts">{["浙师大有哪些奖学金","如何查看综合测评排名","心理活动学时在哪里查"].map(q=>
          <button key={q} onClick={()=>{app.state.assistantChat.draft=q;input.current?.focus();}}>{q}</button>)}</div>
      </div>}
      {chat.messages.map((m,i)=><div key={i} className={"as-msg "+m.role+(m.failed?" failed":"")}>
        {m.role==="bot"&&<div className="as-avatar"><Bot size={16}/></div>}
        <div className="as-bubble"><div className="as-text">{m.text}</div>
          {m.standalone&&<small>学校未返回会话编号，下一条将作为独立问题发送。</small>}
          {m.failed&&<small>{m.detail}{m.reset&&" · 已转为独立提问，未自动重发"}</small>}
          {m.failed&&i===chat.messages.length-1&&!chat.busy&&<div className="as-actions">
            {m.needLogin&&<button onClick={login}>去信息中心确认</button>}
            {m.canRestart&&previous&&<button type="button" onClick={()=>attach(m.question)}>带上文重开 · 先编辑</button>}
            {m.canRestart&&!m.reset&&<button type="button" onClick={()=>newThread(m.question)}>仅用原问题重开</button>}
            {/奖学金|评优|评先/.test(previous+m.question)&&<button onClick={awards}>直接查奖学金条件</button>}
          </div>}
        </div></div>)}
      {chat.busy&&<div className="as-pending"><LoaderCircle size={16} className="animate-spin"/>正在等待学校 AI 回复…</div>}
      {!chat.busy&&last?.role==="bot"&&!last.failed&&chat.conversationId&&!chat.draft&&
        <div className="as-prompts follow-ups" aria-label="继续提问">{[/奖学金|评优|评先|申请/.test(previous)?"申请需要准备哪些材料？":"可以再详细说明吗？","能提供学校通知原文吗？"].map(q=>
          <button key={q} type="button" onClick={()=>{app.state.assistantChat.draft=q;input.current?.focus();}}>{q}</button>)}</div>}
    </div>
    {status?.current&&!status.externalOnly&&<div className="as-mode">
      <label><input type="checkbox" checked={chat.independent} disabled={chat.busy}
        onChange={e=>app.state.assistantChat.independent=e.target.checked}/> 独立提问</label>
      <span>{chat.independent?"每次另开学校对话，只发送输入框内的文字。":"沿用学校对话编号，保留校方上下文。"}</span>
      {chat.independent&&previous&&!chat.busy&&<button type="button" disabled={withContext(previous,chat.draft)===chat.draft}
        onClick={()=>attach(chat.draft)}>把上个问题加入草稿</button>}
    </div>}
    {!status?.externalOnly&&<form className="as-input-row" onSubmit={e=>{e.preventDefault();send();}}>
      <textarea ref={input} className="as-input" rows={Math.min(5,Math.max(1,chat.draft.split("\n").length))} value={chat.draft}
        onChange={e=>app.state.assistantChat.draft=e.target.value}
        onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){
          e.preventDefault();if(!checking&&!e.repeat)send();
        }}}
        placeholder={last?.failed?"原问题可编辑，确认后再发送":"输入你的问题…"} aria-label="给 AI 导员发消息"/>
      <Button size="sm" type="submit" disabled={chat.busy||!chat.draft.trim()||checking}><Send size={14}/>{last?.failed&&last.question===chat.draft?"重新发送":"发送"}</Button>
    </form>}
  </section>;
}

import { useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { ExternalLink, RefreshCw, UserCheck, ArrowUpRight, Award, Brain, Stamp } from "lucide-react";
import { Button } from "../../components/ui/button";
import { state } from "../../app/state.js";
import { useSnapshot } from "valtio";
import { goalProgress, recognizedHours } from "./affairsProgress.js";
import { RecordsView } from "./RecordsView.jsx";
import { ResumeView } from "./ResumeView.jsx";
import { noticesFor } from "./studentServices.js";
import { gradQueries } from "./gradQueries.js";
import { BookOpenCheck, ClipboardList, FileText, LogIn, Grid2X2, Trophy, ChevronRight, PencilLine, Check, Bell, Search, GraduationCap } from "lucide-react";
import { recordValue, syncStatus } from "./schoolRecords.js";
import "./affairs.css";

const portal = "https://ehall.zjnu.edu.cn/new/indexzjnu.html";
const official = (id) => "https://xsfw.zjnu.edu.cn/xsfw/sys/" + id + "/*default/index.do";
const phases = {
  idle: "未连接", need_mfa: "等待本人验证", restored: "本机会话待检查",
  pending: "门户待确认", error: "登录未完成", ok: "门户已连接",
};
const stages = {
  login_form:"登录表单", password:"校验", mfa_form:"验证方式", change_method:"切换方式",
  send:"发送验证码", mfa_submit:"验证码已提交", ticket:"请求门户票据", callback:"门户回调",
  cas_login_again:"返回了统一认证页", mfa_again:"学校仍要求二次验证", redirect_loop:"回调重复",
  redirect_limit:"跳转次数过多", redirect_unconfirmed:"连接中断或回调地址异常", callback_error:"回调请求异常",
  portal_probe:"检查门户状态", portal_ready:"门户已确认",
};
const resultLabels = {unregistered:"学校未识别回调应用", acknowledged:"已收到成功响应", redirect:"返回跳转", rejected:"学校未通过",
  unconfirmed:"响应待核对", http_error:"请求异常", transport_unknown:"提交结果未知"};
const probeLabels = {signed_in:"已登录", signed_out:"未登录", invalid_response:"响应格式异常", unreachable:"连接失败"};

function Link({href, children}) {
  return <a href={href} target="_blank" rel="noreferrer noopener">{children} <ExternalLink size={12} /></a>;
}

function CasPanel({ onAuthed, onCleared }) {
  const [session, setSession] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [cool, setCool] = useState(0);
  const [wait, setWait] = useState(0);
  const [method, setMethod] = useState("");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [otp, setOtp] = useState("");
  const inFlight = useRef(false);
  const phase = session?.state;
  const trace = session?.diagnostic || {};
  const mfa = phase === "need_mfa";
  const pending = phase === "pending" || phase === "restored";
  const choices = session?.methods || [];
  const selected = choices.find(t => String(t.id) === method);
  const sent = !!session?.challenge;

  function apply(d) {
    if (!d?.state) {
      setSession(null);
      setMessage("当前服务仍是旧版，请使用新版启动入口。在此页面不会提交密码。");
      return;
    }
    setSession(d);
    setCool(d.cooldownLeft || 0);
    setWait(d.retryAfter || 0);
    setMethod(String(d.currentType || ""));
    setMessage(d.message || "");
  }
  useEffect(() => {
    const controller = new AbortController();
    apiGet("/api/cas/status", {signal:controller.signal}).then(apply).catch(() => {
      if (!controller.signal.aborted) setMessage("无法读取本机状态，请检查助手版本。");
    });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!wait && !cool) return;
    const timer = setInterval(() => {
      setWait(v => Math.max(0,v-1)); setCool(v => Math.max(0,v-1));
    }, 1000);
    return () => clearInterval(timer);
  }, [!!wait, !!cool]);

  async function act(action, data = {}) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setOtp(""); setPass(""); setMessage("");
    try {
      const d = action === "status" ? await apiGet("/api/cas/status")
        : await apiPost("/api/cas/" + action, {flow: session?.flow || "", ...data});
      apply(d);
      if (d.loggedIn || d.state === "ok") onAuthed();
      else if (action === "reset" || action === "check") onCleared(d.state);
      if (action === "reset" || d.loggedIn) setUser("");
    } catch {
      // The server may already have consumed the OTP. Retrieving state never resubmits it.
      setSession(null);
      setMessage("本机响应中断。请先读取状态，勿重复提交密码或验证码。");
    } finally { inFlight.current = false; setBusy(false); }
  }
  return <section className="af-personal">
    <div className="af-head"><h3><UserCheck size={17}/>统一身份认证</h3>
      <span className={"af-pill " + (phase === "ok" ? "good" : "")}>{phases[phase] || "状态待确认"}</span></div>
    <p className="af-pnote">仅在本机向学校认证。密码和验证码不保存。成功后本机会保存会话，退出登录时清除。</p>
    {!session && <Button size="sm" variant="outline" disabled={busy} onClick={() => act("status")}>读取本机状态</Button>}
    {(phase === "idle" || phase === "error") && <form className="af-row" autoComplete="off" onSubmit={e => {
      e.preventDefault(); if (user.trim() && pass && !cool) act("login",{username:user.trim(),password:pass});
    }}>
      <input aria-label="学号" placeholder="当前教务学号" autoComplete="off" value={user} onChange={e=>setUser(e.target.value)} disabled={busy}/>
      <input aria-label="统一身份认证密码" placeholder="统一身份认证密码" autoComplete="off" type="password" value={pass} onChange={e=>setPass(e.target.value)} disabled={busy}/>
      <Button size="sm" type="submit" disabled={busy || !!cool || !user.trim() || !pass}>登录一站通</Button>
    </form>}
    {mfa && <div className="af-row">
      <select aria-label="验证方式" disabled={busy || sent} value={method} onChange={e=>setMethod(e.target.value)}>
        {!selected && <option value="">请选择验证方式</option>}
        {choices.map(t=><option key={t.id} value={String(t.id)}>{t.name}</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" disabled={busy || !!cool || !!wait || !selected}
        onClick={()=>act("sms",{method})}>{wait ? wait+" 秒后可重发" : (sent ? "重新发送" : "发送") + (selected?.name || "验证码")}</Button>
      {sent && <>
        <input type="text" aria-label="本人收到的验证码" inputMode="numeric" autoComplete="one-time-code" placeholder={selected?.name || "验证码"}
          maxLength={10} value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,""))} disabled={busy}/>
        <Button size="sm" disabled={busy || !!cool || otp.length<4} onClick={()=>act("verify",{code:otp,challenge:session.challenge})}>验证一次</Button>
      </>}
    </div>}
    {pending && <p className="af-pnote">请保留当前会话。检查只会读取门户状态，必要时继续一次单点登录，不会重发验证码。</p>}
    {cool>0 && <p className="af-warn">本机保护已暂停提交，还需 {cool} 秒。学校冷却时间以官网提示为准。</p>}
    {(message || busy) && <p role="status" className="af-feedback">{busy ? "处理中，请勿重复提交…" : message}</p>}
    <div className="af-row">
      {(pending || phase==="ok") && <Button size="sm" variant="outline" disabled={busy} onClick={()=>act("check")}><RefreshCw size={13}/>只检查登录状态</Button>}
      {session?.flow && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>act("reset")}>结束本次认证并清除会话</Button>}
      <Link href={portal}>学校办事大厅</Link>
    </div>
    {trace.stage && <details className="af-debug"><summary>脱敏诊断 · {stages[trace.stage] || "待确认"}</summary>
      <p>{[trace.passwordHttp && "认证响应 " + trace.passwordHttp, trace.mfaResult && "二次验证 " + resultLabels[trace.mfaResult],
        trace.mfaHttp && "提交响应 " + trace.mfaHttp, trace.ticketSeen !== undefined && (trace.ticketSeen ? "已见门户票据" : "未见门户票据"),
        trace.callbackReached !== undefined && (trace.callbackReached ? "已到回调 " + trace.callbackHttp : "未到回调"),
        trace.portal && "门户状态 " + probeLabels[trace.portal], trace.probeHttp && "状态响应 " + trace.probeHttp].filter(Boolean).join(" · ")}</p>
    </details>}
  </section>;
}

function Progress({lecture=false, personal=null}) {
  const snap = useSnapshot(state);
  const key = lecture ? "lecture" : "psych";
  const item = snap.affairsProgress[key];
  const title = lecture ? "讲座章" : "心理活动学时";
  const unit = lecture ? "枚" : "学时";
  const [hint, setHint] = useState("");
  const [editing, setEditing] = useState(false);
  const school = lecture ? null : (personal && personal.items && personal.items.psychHours) || null;
  const schoolOk = !!(school && (school.state === "ok" || school.state === "empty" || school.state === "partial")
    && typeof school.totalHours === "number");
  const shown = schoolOk ? String(school.totalHours) : item.value;
  const { left, percent } = goalProgress(shown, item.target, lecture);
  const scope = schoolOk && school.scope ? (school.scope.from && school.scope.to ? school.scope.from + " ~ " + school.scope.to : (school.scope.from || school.scope.to || "")) : "";
  const stamp = schoolOk && school.updatedAt ? new Date(school.updatedAt * 1000).toLocaleString("zh-CN", {hour12:false, month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit"}) : "";

  function change(field, value) {
    state.affairsProgress[key][field] = value;
    if (field === "value") { state.affairsProgress[key].source = ""; setHint(""); }
  }
  function paste(event) {
    event.preventDefault();
    const data = recognizedHours(event.clipboardData.getData("text/plain"));
    if (!data) { setHint("未识别到有效行。请复制申请历史整表，或直接填写已认定学时。"); return; }
    change("value", String(data.total));
    state.affairsProgress.psych.source = "复制记录中认定 " + data.count + " 条，跳过 " + data.skipped + " 条。请核对是否包含全部页。";
  }
  return <article className={"af-personal af-progress lift-card " + (lecture ? "af-lecture" : "af-psych")}>
    <div className="af-head"><h3><span className="surface-icon">{lecture ? <Stamp size={18}/> : <Brain size={18}/>}</span>{title}</h3>
      <button className="pane-edit" aria-label={(editing?"完成编辑":"编辑")+title} aria-expanded={editing} onClick={()=>setEditing(!editing)}>{editing?<><Check size={14}/>完成</>:<><PencilLine size={14}/>{schoolOk?"设目标":"填写"}</>}</button>
    </div>
    <div className="metric-row">
      <strong>{shown!==""?shown:"—"} <small>{unit}</small></strong>
      <span>{left===null?(shown!==""&&item.target?"请核对数值":item.target?"目标 "+item.target+" "+unit:"目标待设置"):left?"还差 "+left+" "+unit:"已达个人目标"}</span>
    </div>
    {percent!==null?<div className="degree-track" role="progressbar" aria-label={title+"完成比例"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <i style={{width:percent+"%"}}/></div>:<div className="degree-track no-target" aria-hidden="true"/>}
    {editing&&<div className="af-row af-values">
      <label>个人目标<input inputMode={lecture?"numeric":"decimal"} maxLength={8} value={item.target} placeholder="按学院要求填" aria-label={title+"目标"} onChange={e=>change("target",e.target.value)}/></label>
      {!lecture&&<label>{schoolOk?"手填（可选）":"已认定"}<input inputMode="decimal" maxLength={8} value={item.value} placeholder="未填写" aria-label={title+"已认定"} onChange={e=>change("value",e.target.value)}/></label>}
      {lecture&&<label>已认定<input inputMode="numeric" maxLength={8} value={item.value} placeholder="未填写" aria-label={title+"已认定"} onChange={e=>change("value",e.target.value)}/></label>}
      {!lecture&&<input className="af-paste" placeholder="也可在此粘贴申请历史整表，仅保留合计" aria-label="粘贴申请历史" value="" onChange={()=>{}} onPaste={paste}/>}
    </div>}
    {!lecture && schoolOk && <p className="af-pnote" role="status">
      学工认定 {school.recognizedCount} 条
      {school.state === "partial" ? "（仅读取到部分记录）" : ""}
      {scope ? " · " + scope : ""}{stamp ? " · " + stamp : ""}
    </p>}
    {!lecture && schoolOk && item.value !== "" && <p className="af-pnote">你之前手填的 {item.value} {unit} 保留在编辑里，不覆盖学校数据。</p>}
    {!schoolOk && item.value !== "" && <p className="af-pnote">由你填写或导入</p>}
    {lecture?<p className="af-pnote"><Link href="https://wdxy.zjnu.edu.cn/xsbg/list.htm">学院学术报告</Link>　按学院盖章记录填写</p>:
      <p className="af-pnote"><Link href={official("xshdapp")}>心理活动</Link>　可粘贴「申请历史」</p>}
    {(hint||item.source)&&<p role="status" className="af-pnote">{hint||item.source}</p>}
  </article>;
}

const pages=[["overview","信息概览",Grid2X2],["records","我的成果",Trophy],["resume","简历文案",FileText],["auth","统一认证",LogIn]];
const feeds=[["all","奖助与评优"],["apply","申报通知"],["result","公示与结果"],["mental","心理活动"]];
function Bulletin({data,refresh}){
  const [group,choose]=useState("all"),[query,search]=useState(""),[more,expand]=useState(false);
  const items=noticesFor(data,group).filter(it=>it.title.includes(query.trim()));
  return <article className="hub-box af-bulletin">
    <div className="af-head"><h3><Bell size={17}/>学生处通知</h3>
      <div className="hub-actions"><label className="notice-search"><Search size={14}/><input placeholder="搜奖项或关键词" aria-label="搜索通知" value={query} onChange={e=>search(e.target.value)}/></label>
      <button disabled={data.loading} onClick={refresh}><RefreshCw size={14}/>刷新</button></div>
    </div>
    <div className="feed-tabs">{feeds.map(([k,label])=><button key={k} aria-pressed={group===k} onClick={()=>{choose(k);expand(false);}}>{label}</button>)}</div>
    {data.warning&&<p role="status">{data.warning}</p>}
    {data.loading&&<p>正在读取学校公开通知…</p>}
    {!data.loading&&!items.length&&<p>暂无匹配通知，可直接访问下方学校栏目核对。</p>}
    <div className="bulletin-list">{items.slice(0,more?items.length:5).map(it=>
      <a key={it.url} href={it.url} target="_blank" rel="noreferrer"><time>{it.date}</time><span className={it.label==="申报通知"?"notice-open":""}>{it.stale?"缓存 · ":""}{it.label}</span>
        <b>{it.title}</b><ArrowUpRight size={15}/></a>)}</div>
    <div className="proof-links">{items.length>5&&<button onClick={()=>expand(!more)}>{more?"收起":"查看全部 "+items.length+" 条"}</button>}
      <Link href="https://xsc.zjnu.edu.cn/3508/list.htm">评优评奖</Link><Link href="https://xsc.zjnu.edu.cn/3509/list.htm">学生资助</Link>
      <small>发布时间不代表申报截止日，请查通知原文。</small>
    </div>
  </article>;
}

const services = [
  ["awards", "奖学金申请", GraduationCap], ["honors", "荣誉申请", Award],
  ["evaluation", "综合测评", BookOpenCheck], ["achievements", "我的成果", Trophy],
];

function SchoolRecords({personal, onRefresh}) {
  const {text, tone, login, showItems} = syncStatus(personal);
  const items = personal.data?.items || {};
  const achievements = items.achievements?.items || [];
  const types = items.achievements?.byType || [];
  return <section className="school-records hub-box" aria-label="学工记录">
    <div className="af-head">
      <div className="school-title">
        <h3><ClipboardList size={17}/>学工记录</h3>
        <span className={"school-status " + (tone || "")} role="status">{text}</span>
      </div>
      {login ? <button className="pane-edit" onClick={()=>state.affairsPage="auth"}>去统一认证 <ChevronRight size={14}/></button> :
        <button className="pane-edit" disabled={personal.loading} onClick={onRefresh}>
          <RefreshCw size={14} className={personal.loading?"animate-spin":""}/>{personal.loading?"读取中":"刷新数据"}
        </button>}
    </div>
    {showItems && <>
      <dl className="school-stats">
        {services.map(([key,label,Icon])=><div key={key}>
          <dt><Icon size={15}/>{label}</dt>
          <dd data-state={items[key]?.state}>{recordValue(items[key])}</dd>
        </div>)}
      </dl>
      {achievements.length > 0 && <details className="af-ach">
        <summary>查看 {achievements.length} 项成果明细</summary>
        {types.length > 0 && <p className="af-pnote">{types.map(x=>x.label+" "+x.count).join(" · ")}</p>}
        <ul className="af-ach-list">
          {achievements.map((it, index)=><li key={it.id || index}>
            <span className="af-ach-name">{it.name}</span>
            <span className="af-ach-meta">{[it.type,it.grade,it.award,it.year && it.year+" 年",it.registration && "登记号 "+it.registration,it.date,it.status].filter(Boolean).join(" · ")}</span>
          </li>)}
        </ul>
      </details>}
      <p className="school-caption">申请记录需核对获奖结果。讲座章按学院盖章记录填写，志愿服务和心理普查暂未接入。</p>
    </>}
  </section>;
}

function GradQueryPanel({authed, personal}) {
  const [psy,setPsy]=useState(null);
  useEffect(()=>{
    if(!authed){setPsy(null);return;}
    let on=true;
    apiGet("/api/grades").then(d=>{
      if(!on)return;
      const items=d.items||[];
      setPsy(items.filter(x=>/大学生心理调适与发展/.test(x.name||"")));
    }).catch(()=>{ if(on) setPsy([]); });
    return ()=>{on=false;};
  },[authed]);
  return <section className="af-grad" aria-label="毕业条件查询入口">
    <h3 className="af-section"><GraduationCap size={16}/> 毕业条件 · 查询与登录入口</h3>
    <p className="af-pnote">依据学校公开通知整理（2026-12-24）。请按本学院培养方案核对要求，部分入口需登录或使用校园网。</p>
    <div className="af-grad-grid">
      {gradQueries.map(q=> <article key={q.key} className="af-grad-card">
        <h4>{q.title}</h4>
        <p className="af-pnote">{q.rule}</p>
        {q.key==="xinli" && personal?.items?.psychHours?.state==="ok" && <p className="af-pnote">心理活动（申请历史已认定）：{personal.items.psychHours.recognizedCount} 条 · {personal.items.psychHours.totalHours} 学时</p>}
        {q.key==="xinli" && psy!==null && <p className="af-pnote" role="status">教务处成绩：{psy.length? psy.map(x=>x.name+"（"+(x.academicYear||"")+" 第"+(x.term||"")+"学期）"+x.score+" 分 · 学分 "+x.creditValue).join("；") : "成绩查询里暂时没找到这门课"}</p>}
        <ul className="af-grad-list">
          {q.items.map((it,i)=> <li key={i}>
            {it.url ? <a href={it.url} target="_blank" rel="noreferrer noopener">{it.label} <ExternalLink size={11}/></a> : <strong>{it.label}</strong>}
            {it.note && <span className="af-grad-note">{it.note}</span>}
            {it.login && <span className="af-grad-login">登录：{it.login}</span>}
          </li>)}
        </ul>
        <p className="af-grad-src">来源：{q.sources.map((x,i)=> <a key={i} href={x.url} target="_blank" rel="noreferrer noopener">{x.label}</a>)}</p>
      </article>)}
    </div>
  </section>;
}
export function AffairsView({publicNavigate}){
  const app=useAppContext(),snap=useSnapshot(state);
  const navigate=publicNavigate||((tab)=>app.tree.switchTab(tab));
  const page=publicNavigate&&snap.affairsPage==="auth"?"overview":snap.affairsPage;
  const [data,setData]=useState({loading:true});
  const scroll=useRef(null);
  const authed=!!snap.bootstrap?.authenticated;
  const acctKey=publicNavigate?"":(authed?String(snap.bootstrap?.accountLabel||"auth"):"");
  const acctRef=useRef("");acctRef.current=acctKey;
  const loadedFor=useRef("");
  const personalSeq=useRef(0);
  const [snapshot,setPersonal]=useState({loading:true,data:null,error:""});
  const personal = snapshot.owner===acctKey ? snapshot : {loading:true,data:null,error:""};
  function clearPersonal(phase){
    personalSeq.current++;
    setPersonal({owner:acctKey,loading:false,data:{state:phase==="idle"?"need_login":"unconfirmed"},error:""});
  }
  async function loadPersonal(refresh=false){
    if(publicNavigate||!acctRef.current)return;
    const seq=++personalSeq.current,keyAtStart=acctRef.current;
    setPersonal(prev=>({owner:keyAtStart,loading:true,data:prev.owner===keyAtStart?prev.data:null,error:""}));
    try{
      const d=await apiGet("/api/affairs/personal"+(refresh?"?refresh=1":""));
      if(personalSeq.current!==seq||acctRef.current!==keyAtStart)return;
      setPersonal({owner:keyAtStart,loading:false,data:d,error:""});
    }catch(e){
      if(personalSeq.current!==seq||acctRef.current!==keyAtStart)return;
      setPersonal({owner:keyAtStart,loading:false,data:null,error:"读取失败"});
    }
  }
  useEffect(()=>{
    if(publicNavigate)return;
    if(!authed){personalSeq.current++;loadedFor.current="";setPersonal({loading:false,data:null,error:""});return;}
    if(loadedFor.current===acctKey)return;
    loadedFor.current=acctKey;
    loadPersonal(false);
  },[authed,acctKey,publicNavigate]);
  const load=async(refresh=false,signal)=>{
    setData(prev=>({...prev,loading:true}));
    try{const report=await apiGet("/api/affairs"+(refresh?"?refresh=1":""),{signal});if(!signal?.aborted)setData({...report,loading:false});}
    catch{if(!signal?.aborted)setData(prev=>({...prev,loading:false,warning:"暂时无法更新，以学生处官网为准。"}));}
  };
  useEffect(()=>{const c=new AbortController();load(false,c.signal);return ()=>c.abort();},[]);
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;},[page]);
  const count=snap.achievementBook.records.filter(a=>a.confirmed).length;
  return <section className="af-view hub-view" ref={scroll} aria-label="学生事务信息中心">
    <div className="hub-heading"><div><h2>个人信息中心</h2>
      <p>手填记录和简历草稿仅保留在当前页面，刷新或退出前请导出。</p></div>
      <div className="hub-actions">
        <button onClick={()=>navigate("ehall")}><ClipboardList size={15}/>一站式服务</button>
        <button className="hub-primary" onClick={()=>navigate("awards")}><Award size={16}/>评优条件与差距<ArrowUpRight size={14}/></button>
      </div></div>
    <nav className="hub-tabs" aria-label="信息中心栏目">{pages.filter(([key])=>!publicNavigate||key!=="auth").map(([key,label,Icon])=>
      <button key={key} aria-pressed={page===key} onClick={()=>state.affairsPage=key}><Icon size={15}/>{label}</button>)}</nav>
    {page==="overview"&&<>
      <div className="af-grid">
        <Progress personal={personal.data}/><Progress lecture/>
        <article className="af-personal af-progress af-trophy lift-card">
          <div className="af-head"><h3><span className="surface-icon"><Trophy size={18}/></span>获奖与荣誉</h3><button className="pane-edit" onClick={()=>state.affairsPage="records"}>查公示 <ChevronRight size={14}/></button></div>
          <div className="metric-row"><strong>{count} <small>项已确认</small></strong><span>{snap.achievementBook.records.length-count} 项待核实</span></div>
          <button className="resume-shortcut" onClick={()=>state.affairsPage="resume"}><FileText size={15}/>生成简历文案 <ArrowUpRight size={15}/></button>
        </article>
      </div>
      {acctKey && <SchoolRecords personal={personal} onRefresh={()=>loadPersonal(true)}/>}
      <nav className="af-quick" aria-label="学校自助查询">
        <Link href={official("jxjapp")}><GraduationCap size={16}/>奖学金申请</Link>
        <Link href={official("rychapp")}><Award size={16}/>荣誉称号</Link>
        <Link href={official("zhcptybbapp")}><BookOpenCheck size={16}/>综合测评</Link>
        <Link href={official("xszhcxapp")}><UserCheck size={16}/>学生信息</Link>
        <Link href="https://yzt.zjnu.edu.cn/application">校园一站通</Link>
      </nav>
      <GradQueryPanel authed={authed} personal={personal.data}/>
      <Bulletin data={data} refresh={()=>load(true)}/>
    </>}
    {page==="records"&&<RecordsView guest={!!publicNavigate}/>}
    {page==="resume"&&<ResumeView guest={!!publicNavigate}/>}
    {page==="auth"&&<CasPanel onAuthed={()=>loadPersonal(true)} onCleared={clearPersonal}/>}
  </section>;
}

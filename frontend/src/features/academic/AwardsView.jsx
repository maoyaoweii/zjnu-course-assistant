import { useEffect, useState } from "react";
import { apiGet, apiPost } from "../../api/client.js";
import { Award, ExternalLink, RefreshCw, ShieldCheck, CircleHelp, CircleX, CircleCheck, Wand2 } from "lucide-react";
import { Button } from "../../components/ui/button";
import "./awards.css";
import { useAppContext } from "../../app/app-context.jsx";
import { useSnapshot } from "valtio";
import { state } from "../../app/state.js";
import { rankCheck, schoolFirstPrizes } from "./achievements.js";
import { studentUrl } from "./studentServices.js";

const STATUS = {
  verified: { text: "自报符合", cls: "ok", Icon: CircleCheck },
  pending: { text: "待核实", cls: "warn", Icon: CircleHelp },
  unmet: { text: "不满足", cls: "bad", Icon: CircleX },
  not_open: { text: "未开放", cls: "mute", Icon: CircleHelp },
  missing: { text: "缺失", cls: "warn", Icon: CircleHelp },
  maybe: { text: "条件暂齐 · 仍需审核", cls: "ok", Icon: ShieldCheck },
};

function badge(status, text) {
  const m = STATUS[status] || STATUS.pending;
  const I = m.Icon;
  return <span className={"aw-badge " + m.cls}><I size={13} />{text || m.text}</span>;
}

export function AwardsView({publicNavigate}) {
  const [meta, setMeta] = useState({ loading: true, fields: [], asOf: "", disclaimer: "", error: "" });
  const app=useAppContext();
  const form=useSnapshot(state.reviewForm);
  const book=useSnapshot(state.achievementBook);
  const [which,choose]=useState("all");
  const [expanded,expand]=useState(false);
  const [filter,filterBy]=useState("all");
  const rank=rankCheck(form.position||"",form.people||"");
  const confirmed=schoolFirstPrizes(book.records);
  const sectionKeys={top10:["fullTime","moral","clear","repeat","firstPrizes","exceptional","discipline"],
    postgrad:["grade","gradYear","admission"],guli:["isNormal","grade","rankTop30","discipline","fromGuli","service"],
    tianjiabing:["isNormal","grade","rankTop30","signed"]};
  const go=page=>{state.affairsPage=page;if(publicNavigate)publicNavigate("affairs");else app.tree.switchTab("affairs");};
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(null);

  async function autoFill() {
    const account=state.reviewForm;
    setBusy(true);
    try {
      const d = publicNavigate?{derived:{}}:await apiGet("/api/awards/auto-profile");
      const patch = {};
      if (d.derived?.grade) patch.grade = d.derived.grade;
      if(account!==state.reviewForm)return;
      const updated = { ...form };
      if(!form.grade&&patch.grade)updated.grade=patch.grade;
      if(!form.rankTop30&&rank)updated.rankTop30=rank.miss?"no":"yes";
      Object.assign(account,updated);
      await run(updated);
      if(!publicNavigate)setAuto(d);
    } catch (e) {
      setAuto({ error: e?.message || "自动填充失败，请先登录教务" });
    } finally { setBusy(false); }
  }

  useEffect(() => {
    let active = true;
    apiGet("/api/awards").then((d) => {
      if (!active) return;
      setMeta({ loading: false, awards:d.awards||[], fields: d.fields || [], asOf: d.asOf || "", disclaimer: "", error: "" });
    }).catch((e) => active && setMeta((p) => ({ ...p, loading: false, error: e?.message || "读取失败" })));
    return () => { active = false; };
  }, []);

  function set(key, value) {
    setResult(null);state.reviewForm[key]=value;
    if(key==="people"||key==="position") delete state.reviewForm.rankTop30;
  }

  async function run(values = form) {
    setBusy(true);
    try {
      const payload = {};
      for (const f of meta.fields) {
        const v = values[f.key];
        if (f.type === "bool") payload[f.key] = v === "yes" ? true : v === "no" ? false : undefined;
        else if (v !== undefined && v !== "") payload[f.key] = v;
      }
      const data = await apiPost("/api/awards/evaluate", payload);
      setResult(data);expand(false);filterBy("all");
    } catch (e) {
      setResult({ error: e?.message || "评估失败" });
    } finally { setBusy(false); }
  }

  const records=(result?.awards||[]).filter(a=>(which==="all"||a.id===which)&&(filter==="all"||a.verdict===filter))
    .sort((a,b)=>a.unmetCount-b.unmetCount||a.pendingCount-b.pendingCount);
  return (
    <section className="aw-view hub-view" aria-label="评优评先条件对照">
      <div className="hub-heading">
        <div><h2>评优与奖学金</h2><p>按 2026 年已结束批次对照条件。当前能否申报，请看学工系统和学院通知。</p></div>
        <div className="hub-actions"><button onClick={()=>go("records")}>我的成果</button>
          <button disabled={busy||meta.loading} className="hub-primary" onClick={autoFill}><Wand2 size={15}/>{busy?"正在核对…":publicNavigate?"按手填条件预查":"一键预查"}</button></div>
      </div>
      <div className="review-tools">
        <article className="hub-box lift-card">
          <h3>综测排名测算</h3>
          <div className="record-tools">{[["position","专业名次"],["people","专业总人数"]].map(([k,label])=>
            <label key={k}>{label}<input disabled={busy} inputMode="numeric" maxLength={5} placeholder="未填写" value={form[k]||""} onChange={e=>set(k,e.target.value.replace(/\D/g,""))}/></label>)}
            <button disabled={busy||!rank} onClick={()=>set("rankTop30",rank.miss?"no":"yes")}>填入条件</button>
          </div>
          <p>{rank?"约前 "+rank.ratio+"% · 前 30% 按取整为前 "+rank.limit+" 名，"+(rank.miss?"还差 "+rank.miss+" 名":"已达到该比例")+"。":form.position&&form.people?"请核对名次和人数。":"按综测专业名次计算，教务绩点不能代替排名。"} 具体取整看学院。{form.rankTop30&&form.rankTop30!=="unknown"&&" 已填前 30% 条件为"+(form.rankTop30==="yes"?"是":"否")+"。"}</p>
        </article>
        <article className="hub-box lift-card">
          <h3>常用核对材料</h3>
          <div className="proof-links"><a href={studentUrl("zhcptybbapp")} target="_blank" rel="noreferrer">综合测评 <ExternalLink size={13}/></a>
            <a href={studentUrl("jxjapp")} target="_blank" rel="noreferrer">奖学金申请 <ExternalLink size={13}/></a>
            <button onClick={()=>go("overview")}>奖助通知</button></div>
          <p>校一等奖学金请核对获奖学年和正式证书。{confirmed>0?"清单中已确认 "+confirmed+" 条，请核对是否为不同批次。":"未录入的记录不会按零次计算。"}</p>
          {confirmed>0&&<button disabled={busy} onClick={()=>set("firstPrizes",String(Math.min(2,confirmed)))}>采用已确认次数</button>}
        </article>
      </div>
      <div className="review-bar">
        <select value={which} aria-label="选择评选项目" onChange={e=>choose(e.target.value)}><option value="all">全部参考项目</option>
          {meta.awards?.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <button aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?"收起条件":"补充条件"} · {meta.fields.filter(f=>form[f.key]).length}/{meta.fields.length}</button>
        {!publicNavigate&&<button onClick={()=>run()} disabled={busy||meta.loading}><RefreshCw size={14}/>按已填项对照</button>}
      </div>
      {!expanded&&!result&&<div className="review-index">{meta.awards?.filter(a=>which==="all"||a.id===which).map(a=>
        <article className="hub-box lift-card" key={a.id}><h3>{a.name}</h3><p>{a.quota}</p><div className="proof-links">
          <button onClick={()=>{choose(a.id);expand(true);}}>核对这项条件</button><a href={a.url} target="_blank" rel="noreferrer">原通知 <ExternalLink size={13}/></a></div></article>)}</div>}
      {meta.error && <p className="aw-warn" role="alert">{meta.error}</p>}

      {expanded&&<div className="aw-form">
        {meta.fields.filter(f=>which==="all"||sectionKeys[which]?.includes(f.key)).map((f) => (
          <label key={f.key} className="aw-field">
            <span>{f.label}</span>
            {f.type === "bool" ? (
              <select disabled={busy} value={form[f.key] || ""} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">未填</option>
                <option value="yes">是</option>
                <option value="no">否</option>
              </select>
            ) : (
              <select disabled={busy} value={form[f.key] || ""} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">未填</option>
                {(f.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </label>
        ))}
      </div>}

      {auto?.error && <p className="aw-warn" role="alert">{auto.error}</p>}
      {auto && !auto.error && (
        <div className="aw-disclaimer">
          教务参考信息 · {Object.keys(auto.derived || {}).length > 0
            ? Object.entries(auto.derived).map(([k, v]) => k === "grade" ? ("年级=" + v) : k === "gpa" ? ("GPA=" + v) : (k + "=" + v)).join("、")
            : "无可自动项"}
          。请核对估算年级及未填写项。
        </div>
      )}
      {result?.error && <p className="aw-warn" role="alert">{result.error}</p>}
      {result?.disclaimer && <p className="aw-disclaimer">{result.disclaimer}</p>}

      {result?.awards && (
        <div className="aw-list">
          <div className="feed-tabs">{[["all","全部"],["maybe","条件初步符合"],["pending","待核实"],["unmet","有差距"]].map(([k,t])=>
            <button key={k} aria-pressed={filter===k} onClick={()=>filterBy(k)}>{t} {result.awards.filter(a=>(which==="all"||a.id===which)&&(k==="all"||a.verdict===k)).length}</button>)}</div>
          {!records.length&&<p>没有符合筛选条件的项目。</p>}
          {records.map((a) => (
            <article key={a.id} className="aw-card">
              <div className="aw-card-head">
                <div>
                  <h3>{a.name} <small>{a.year} 年通知</small></h3>
                  <p className="aw-quota">{a.quota}</p>
                </div>
                {badge(a.verdict, a.verdict === "maybe" ? "已列条件初步符合" : a.verdict === "unmet" ? "有不满足项" : "待核实")}
              </div>
              <div className="review-progress"><div className="degree-track"><i style={{width:(a.checks.length-a.pendingCount-a.unmetCount)*100/a.checks.length+"%"}}/></div>
                <span>已对照符合 {a.checks.length-a.pendingCount-a.unmetCount}/{a.checks.length}　·　还差 {a.unmetCount} 项　·　待核实 {a.pendingCount} 项</span></div>
              <ul className="aw-checks">
                {a.checks.map((c, i) => (
                  <li key={i}>
                    {badge(c.status)}
                    <span className="aw-clabel">{c.label}</span>
                    {c.note && <span className="aw-cnote">{c.note}</span>}
                  </li>
                ))}
              </ul>
              {a.prefer?.length > 0 && (
                <p className="aw-prefer">同等/优先条件：{a.prefer.join("、")}</p>
              )}
              <div className="aw-src">
                <button onClick={()=>{choose(a.id);expand(true);document.querySelector(".review-bar")?.scrollIntoView({block:"start"});}}>补充这项条件</button>
                <a href={a.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /> 通知原文</a>
                <span>{a.published} · {a.source}</span>
              </div>
            </article>
          ))}
        </div>
      )}

      {meta.asOf && <footer className="aw-foot">条件来源核对时间：{meta.asOf} · 仅对照公开通知，非个人资格结论</footer>}
    </section>
  );
}

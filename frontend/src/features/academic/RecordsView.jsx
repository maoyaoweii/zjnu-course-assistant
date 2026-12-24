import { useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ArrowUpRight, Check, CircleHelp, FileText, Plus, Search, Trash2, Trophy } from "lucide-react";
import { apiPost } from "../../api/client.js";
import { state } from "../../app/state.js";
import { extractRecords, kinds, recordKey } from "./achievements.js";
import { exportRecords, restoreRecords } from "./awardFile.js";
import { studentUrl } from "./studentServices.js";

const checks = {match:"学号命中 · 待核实",unmatched:"可读部分未匹配",manual:"需人工核对",unavailable:"暂时无法读取"};
const init={name:"",date:"",level:"",kind:kinds[0]};
function PublicLookup({guest}) {
  const book=useSnapshot(state.achievementBook);
  const [busy,setBusy]=useState(false);
  const [note,say]=useState("");
  async function search() {
    const current=state.achievementBook;
    setBusy(true);say("");
    try {
      const d=await apiPost("/api/awards/mine",{});
      if(!Array.isArray(d.items)) throw Error();
      if(current===state.achievementBook) current.checks=d;
    } catch(e){say(e.status===404?"此后台尚未支持公示核对，请打开新版助手。":"本次未完成，请从下面的学校入口核对。");}
    finally{setBusy(false);}
  }
  const rows=book.checks?.items, hits=rows?.filter(i=>i.state==="match")||[];
  return <article className="hub-box lookup-box">
    <div className="af-head"><h3><Trophy size={18}/>我的公示记录</h3>
      {guest?<a href="#">登录教务后按学号匹配公示 ↗</a>:<button className="hub-primary" onClick={search} disabled={busy}><Search size={15}/>{busy?"正在核对…":"查询我的公示"}</button>}
    </div>
    <p>仅在本机用当前教务学号核对学生处近期公示，最多 10 篇。只查可读网页表格和 XLSX，名单命中后仍需核实最终结果。</p>
    <div className="proof-links">
      <a href={studentUrl("jxjapp")} target="_blank" rel="noreferrer">奖学金 · 我的申请 <ArrowUpRight size={14}/></a>
      <a href={studentUrl("rychapp")} target="_blank" rel="noreferrer">荣誉称号 · 我的申请 <ArrowUpRight size={14}/></a>
      <a href={studentUrl("zhcptybbapp")} target="_blank" rel="noreferrer">综测成绩 <ArrowUpRight size={14}/></a>
    </div>
    {note&&<p role="alert">{note}</p>}
    {!guest&&rows&&<div className="lookup-status" role="status">
      <b>{rows.length ? "核对 "+rows.length+" 篇 · 命中 "+hits.length+" 篇 · "+rows.filter(i=>["manual","unavailable"].includes(i.state)).length+" 篇需人工查看":"当前没有可供核对的近期公示"}</b>
      <p>未命中仍可能有其他获奖记录。学号脱敏、PDF、院级与校外竞赛请对照证书。{book.checks.warning}</p>
      {hits.map(i=><a key={i.url} href={i.url} target="_blank" rel="noreferrer">{i.title}<ArrowUpRight size={14}/></a>)}
      {!!rows.length&&<details><summary>逐篇查看核对范围</summary>{rows.map(i=><div key={i.url} className="lookup-row"><a href={i.url} target="_blank" rel="noreferrer">{i.title}</a><span>{checks[i.state]}</span></div>)}</details>}
    </div>}
  </article>;
}

export function RecordsView({guest=false}) {
  const book=useSnapshot(state.achievementBook);
  const [form,setForm]=useState(init), [notice,say]=useState(""), [query,setQuery]=useState("");
  const [open,setOpen]=useState(false),[filter,setFilter]=useState("全部");
  function add(rows) {
    const list=state.achievementBook.records;
    const unique=new Set(list.map(recordKey));
    let count=0;
    for(const r of rows){
      const key=recordKey(r);
      if(unique.has(key)||list.length>=1000)continue;
      list.unshift({...r,selected:true});
      unique.add(key);count++;
    }
    if(count){setQuery("");setFilter("全部");}
    return count;
  }
  const input=useRef(null);
  function backup(){
    const blob=new Blob([exportRecords(book.records)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob), a=document.createElement("a");
    a.href=url;a.download="个人获奖清单.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  async function restore(e){
    const file=e.target.files?.[0], current=state.achievementBook;e.target.value="";
    if(!file)return;
    if(file.size>512000){say("文件过大，请选择 500 KB 以内的清单。");return;}
    try{
      const rows=restoreRecords(await file.text());
      if(current!==state.achievementBook)return;
      say("读入 "+add(rows)+" 条新记录，重复项已跳过。请核实本人获奖结果后确认。");
    }catch{say("无法读取，请使用本助手导出的 JSON 获奖清单。");}
  }
  function submit(e){
    e.preventDefault();
    if(!form.name.trim())return;
    const ok=add([{...form,name:form.name.trim(),confirmed:false,source:"本人录入"}]);
    say(ok?"已添加。核实证书或正式授予结果后，再确认获奖。":"已存在同一奖项，未重复添加。");
    if(ok)setForm({...init,kind:form.kind});
  }
  function paste(e){
    e.preventDefault();
    const parsed=extractRecords(e.clipboardData.getData("text/plain"),form.kind);
    if(parsed.error||parsed.empty){say(parsed.error||"该页显示暂无申请记录，已有奖项未改动。");return;}
    const count=add(parsed.rows);
    say("新增 "+count+" 条待核实记录，跳过 "+(parsed.skipped+parsed.rows.length-count)+" 条。");
  }
  const visible=book.records.map((r,i)=>({r,i})).filter(({r})=>
    (filter==="全部"||(filter==="已确认"?r.confirmed:!r.confirmed))&&[r.name,r.date,r.level,r.kind].join(" ").includes(query.trim()));
  return <>
    <PublicLookup guest={guest}/>
    <article className="hub-box">
      <div className="af-head"><h3>个人获奖清单 <small>{book.records.filter(r=>r.confirmed).length} 项已确认</small></h3>
        <div className="hub-actions"><button onClick={()=>setOpen(!open)} aria-expanded={open}><Plus size={14}/>{open?"收起录入":"添加或导入"}</button>
        <input ref={input} hidden type="file" accept=".json,application/json" onChange={restore} aria-label="选择清单备份"/>
        <button onClick={()=>input.current?.click()}>读入清单</button>
        {book.records.length>0&&<button onClick={backup}>导出清单</button>}
        <button onClick={()=>state.affairsPage="resume"}><FileText size={14}/>生成简历</button></div></div>
      {open&&<div className="record-editor">
        <form onSubmit={submit}>
          <select aria-label="奖项类别" value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}>{kinds.map(k=><option key={k}>{k}</option>)}</select>
          {[["name","奖项名称"],["level","获奖等级"],["date","学年或日期"]].map(([key,title])=>
            <input key={key} aria-label={title} required={key==="name"} placeholder={title} value={form[key]} maxLength={key==="name"?120:36} onChange={e=>setForm({...form,[key]:e.target.value})}/>)}
          <button className="hub-primary" type="submit">添加</button>
        </form>
        <input className="award-paste" aria-label="粘贴本人奖项表格" value="" onChange={()=>{}} onPaste={paste} placeholder="或粘贴本人表格，含奖项名称、获奖等级、学年、审核状态等表头"/>
        <p>按所选类别导入。会跳过审核中、未通过和重复记录。申请通过仍需本人确认获奖。</p>
      </div>}
      {notice&&<p role="status">{notice}</p>}
      {book.records.length>=1000&&<p role="status">当前清单已达 1000 条。请导出并整理后再添加。</p>}
      {book.records.length>0&&<div className="record-tools"><input aria-label="查找我的奖项" value={query} placeholder="搜名称、类别或学年" onChange={e=>setQuery(e.target.value)}/>
        <select aria-label="核实状态" value={filter} onChange={e=>setFilter(e.target.value)}>{["全部","已确认","待核实"].map(x=><option key={x}>{x}</option>)}</select></div>}
      {visible.map(({r,i})=><div className="record-row" key={recordKey(r)}>
        <span className="hub-icon">{r.confirmed?<Check size={18}/>:<CircleHelp size={18}/>}</span>
        <div><b>{r.name} {r.level}</b><p>{[r.kind,r.date,r.source,r.status].filter(Boolean).join(" · ")}</p></div>
        <button aria-pressed={r.confirmed} onClick={()=>state.achievementBook.records[i].confirmed=!r.confirmed}>{r.confirmed?"已确认获奖":"确认已获奖"}</button>
        <button aria-label={"移除"+r.name} onClick={()=>{state.achievementBook.records.splice(i,1);say("已从本次工作台移除。");}}><Trash2 size={15}/></button>
      </div>)}
      {!visible.length&&<p className="hub-empty">{book.records.length?"未找到匹配奖项。":"尚未添加记录。可按证书添加奖项，或粘贴本人的申请表格。"}</p>}
    </article>
  </>;
}

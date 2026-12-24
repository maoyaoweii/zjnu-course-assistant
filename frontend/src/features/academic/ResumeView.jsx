import { useState } from "react";
import { useSnapshot } from "valtio";
import { Copy, Download, FileText, GraduationCap, Sparkles } from "lucide-react";
import { apiGet } from "../../api/client.js";
import { state } from "../../app/state.js";
import { recordKey, resumeText } from "./achievements.js";
import { copyText } from "./studentServices.js";

export function ResumeView({guest=false}){
  const book=useSnapshot(state.achievementBook);
  const [style,setStyle]=useState("resume");
  const {text="",source=""}=book.drafts[style]||{};
  const edit=(value,basis=source)=>{state.achievementBook.drafts[style]={text:value,source:basis};};
  const [msg,say]=useState(""),[busy,load]=useState(false);
  const awards=book.records.map((r,i)=>({r,i})).filter(({r})=>r.confirmed);
  const changed=text&&source!==resumeText(book,style);
  async function generate(){
    const start=state.achievementBook;
    load(true);say("");
    try {
      if(!guest&&!start.readProfile){
        const data=await apiGet("/api/form-profile");
        if(start!==state.achievementBook)return;
        const patch={};
        const keys={"学院":"college","专业":"major","绩点":"gpa","已通过课程数":"passed"};
        for(const field of data.fields||[]){
          if(Object.hasOwn(keys,field.label)&&field.value)patch[keys[field.label]]=String(field.value);
        }
        start.profile={...patch,...start.profile};
        start.readProfile=Object.keys(patch).length>0;
      }
    }catch{say("暂未取得教务资料，仅使用本页已核实的内容。");}
    finally{load(false);}
    if(start!==state.achievementBook)return;
    const draft=resumeText(start,style);
    edit(draft,draft);
    if(!draft)say("暂无可写入的信息。请补充专业、项目经历或已确认的奖项。");
  }
  function download(){
    const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=style==="intro"?"自我介绍.txt":"简历文案.txt";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <div className="resume-work">
    <article className="hub-box">
      <div className="af-head"><h3><GraduationCap size={18}/>可写入的经历</h3></div>
      <p>{guest?"免登录模式仅使用手填资料。":"首次生成时读取当前教务资料。"}仅在本机组稿，不自动写入学号、联系方式、心理活动和未确认奖项。</p>
      <div className="resume-fields">
        {[["college","学院"],["major","专业"],["gpa","教务绩点"],["passed","已通过课程数"]].map(([key,title])=>
          <label key={key}>{title}<input value={book.profile[key]??""} maxLength={60} placeholder={guest?"选填":"可自动读取或补充"} onChange={e=>state.achievementBook.profile[key]=e.target.value}/></label>)}
      </div>
      {[["role","目标岗位","如 嵌入式开发实习生"],["focus","技能与工具","填入实际使用过的工具与技术"],["evidence","项目与实践","项目背景、你做了什么、取得了哪些可核实的结果"]].map(([key,label,tip])=>
        <label className="resume-field" key={key}>{label}
          {key==="evidence"?<textarea maxLength={1800} rows={3} value={book[key]} placeholder={tip} onChange={e=>state.achievementBook[key]=e.target.value}/>:
          <input maxLength={260} value={book[key]} placeholder={tip} onChange={e=>state.achievementBook[key]=e.target.value}/>}</label>)}
      <div className="af-head"><b>已确认的奖项</b><button onClick={()=>state.affairsPage="records"}>管理获奖清单</button></div>
      {awards.length===0&&<p>当前没有已确认奖项，生成时会略过这一栏。</p>}
      {awards.map(({r,i})=><label className="record-check" key={recordKey(r)}><input type="checkbox" checked={r.selected!==false}
        onChange={e=>state.achievementBook.records[i].selected=e.target.checked}/>{r.date} {r.name} {r.level}</label>)}
    </article>
    <article className="hub-box resume-preview">
      <div className="af-head"><h3><FileText size={18}/>文案预览</h3><select value={style} aria-label="文案格式" disabled={busy} onChange={e=>{setStyle(e.target.value);say("");}}>
        <option value="resume">简历分段</option><option value="intro">面试自我介绍</option></select></div>
      <textarea aria-label="可编辑简历文案" placeholder="点击下方按钮，用已知资料生成文案。生成后可在这里修改。" value={text} onChange={e=>edit(e.target.value)}/>
      <div className="hub-actions"><button className="hub-primary" disabled={busy} onClick={generate}><Sparkles size={15}/>{busy?"正在读取…":text?"重新生成":"一键生成文案"}</button>
      <button disabled={!text.trim()||!!changed} onClick={async()=>say(await copyText(text)?"文案已复制。":"请选中文案手动复制。")}><Copy size={14}/>复制</button>
      <button disabled={!text.trim()||!!changed} onClick={download}><Download size={14}/>下载 TXT</button></div>
      <p role="status">{changed?"资料或奖项已变化，请重新生成后再导出。":msg||"生成后可以继续编辑。重新生成会替换当前草稿。"}</p>
    </article>
  </div>;
}

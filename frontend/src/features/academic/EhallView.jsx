import { useState, useMemo, useEffect } from "react";
import { useAppContext } from "../../app/app-context.jsx";
import { apiGet } from "../../api/client.js";
import { state } from "../../app/state.js";
import { ArrowRight, Award, BookOpen, ClipboardList, Copy, ExternalLink, GraduationCap, Layers3, RefreshCw, Search, X, HeartPulse, School, CalendarDays, Trophy } from "lucide-react";
import { availableServices, filterServices, appLink, portalUrl, copyText } from "./studentServices.js";
import "./ehall.css";

const glyphs = [GraduationCap,Trophy,ClipboardList,HeartPulse,School,CalendarDays,BookOpen];
export function EhallView({publicNavigate}) {
  const app=useAppContext();
  const [catalog,setCatalog]=useState({loading:true});
  const [q,search]=useState(""), [cat,setCat]=useState("全部"), [page,limit]=useState(12);
  const [notice,say]=useState(""), [profile,setProfile]=useState(null);
  async function load(refresh=false,signal) {
    setCatalog(prev=>({...prev,loading:true}));
    try {
      const d=await apiGet("/api/ehall/catalog"+(refresh?"?refresh=1":""),{signal});
      if (d?.state==="error"||!Array.isArray(d?.apps)||!d.apps.length) throw Error();
      if (!signal?.aborted) setCatalog({...d,loading:false});
    } catch {
      if(!signal?.aborted)setCatalog(prev=>({...prev,loading:false,stale:true}));
    }
  }
  useEffect(()=>{const c=new AbortController();load(false,c.signal);return ()=>c.abort();},[]);
  const rows=useMemo(()=>availableServices(catalog.apps),[catalog.apps]);
  const cats=useMemo(()=>[...new Set(rows.flatMap(r=>r.categories))].sort((a,b)=>a.localeCompare(b,"zh-CN")),[rows]);
  const category=["全部","常用",...cats].includes(cat)?cat:"全部";
  const visible=filterServices(rows,q,category);
  function go(tab) {
    const navigate=publicNavigate||((key)=>app.tree.switchTab(key));
    if(["records","resume","overview","affairs"].includes(tab)){
      state.affairsPage=tab==="affairs"?"overview":tab;
      navigate("affairs");
    } else navigate(tab);
  }
  async function copy(value,label) {say(await copyText(value)?label+"已复制":"复制未成功，请手动选择文本。");}
  async function toggleProfile(){
    if(profile){setProfile(null);return;}
    setProfile({loading:true});
    try {
      const d=await apiGet("/api/form-profile");
      setProfile({fields:d.fields||[]});
    } catch {setProfile({error:true});}
  }
  return <section className="eh-view hub-view" aria-label="一站式服务应用目录">
    <div className="hub-heading"><div><h2>一站式服务</h2>
      <p>{catalog.loading?"正在读取学校目录，常用服务可先用":catalog.stale?catalog.apps?.length?"目录未刷新，正在显示缓存":"学校目录暂时不可用，已保留常用服务":"学校目录 · "+catalog.apps.length+" 项服务"}　·　校方页面可能需要单独登录</p></div>
      <div className="hub-actions">
        <a href={portalUrl} target="_blank" rel="noopener noreferrer">学校大厅 <ExternalLink size={14}/></a>
        <button disabled={catalog.loading} onClick={()=>load(true)}><RefreshCw size={14}/>刷新目录</button>
      </div>
    </div>
    <div className="service-search">
      <label><Search size={17}/><input placeholder="搜索服务、部门或用途" aria-label="搜索应用" value={q} onChange={e=>{search(e.target.value);limit(12);}}/>
        {q&&<button aria-label="清空搜索" onClick={()=>{search("");limit(12);}}><X size={15}/></button>}</label>
      <select value={category} aria-label="服务分类" onChange={e=>{setCat(e.target.value);limit(12);}}>
        <option value="全部">全部部门</option><option>常用</option>{cats.map(c=><option key={c}>{c}</option>)}
      </select>
      {!publicNavigate&&<button onClick={toggleProfile} aria-expanded={!!profile} disabled={profile?.loading}><ClipboardList size={15}/>{profile?"收起资料":"查看填表资料"}</button>}
    </div>
    {profile&&<div className="eh-fields">
      {profile.loading?"正在读取当前教务资料…":profile.fields?.length?profile.fields.map(f=>
        <button className="eh-field" key={f.label} onClick={()=>copy(f.value,f.label)}>{f.label}　{f.value}<Copy size={12}/></button>):"暂未读取到资料，请确认教务登录状态。"}
      {profile.fields?.length>0&&<button className="eh-field" onClick={()=>copy(profile.fields.map(f=>f.label+"　"+f.value).join("\n"),"填表资料")}>复制全部</button>}
    </div>}
    <div className="service-summary"><b>{q||category!=="全部"?"匹配 "+visible.length+" 项":"常用服务优先"}</b>
      <span role="status">{notice||"点「官网办理」直接进入校方应用"}</span></div>
    <div className="eh-grid">
      {visible.slice(0,page).map(a=>{
        const Icon = glyphs[rows.indexOf(a)] || (a.native?Award:Layers3);
        const unavailable=a.maintaining||a.closed;
        const href=appLink(a);
        return <article className="eh-card lift-card" key={a.id}>
          <div className="eh-card-top"><span className="hub-icon"><Icon size={19}/></span><h3>{a.name}</h3></div>
          <p>{unavailable?(a.maintaining?"学校标记维护中":"学校标记暂未开放"):a.description || a.categories.join(" · ") || "进入学校大厅查看办理说明"}</p>
          <div className="eh-actions">
            {a.native && (!publicNavigate||!["term","grades"].includes(a.native.tab)) && <button onClick={()=>go(a.native.tab)}>{a.native.label}<ArrowRight size={12}/></button>}
            <a href={unavailable?portalUrl:href} target="_blank" rel="noopener noreferrer">{unavailable?"查看大厅":"官网办理"}<ExternalLink size={12}/></a>
            <button className="eh-copy" aria-label={"复制"+a.name+"链接"} title="复制官网链接" onClick={()=>copy(href,"官网链接")}><Copy size={14}/></button>
          </div>
        </article>;
      })}
    </div>
    {visible.length===0&&<div className="hub-empty">没有匹配的服务。<button onClick={()=>{setCat("全部");search("");}}>重置筛选</button></div>}
    {visible.length>page&&<button className="hub-more" onClick={()=>limit(page+24)}>再显示 {Math.min(24,visible.length-page)} 项 · 还有 {visible.length-page} 项</button>}
  </section>;
}

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Award, Grid2X2, NotebookTabs } from "lucide-react";
import { AffairsView } from "../features/academic/AffairsView.jsx";
import { AwardsView } from "../features/academic/AwardsView.jsx";
import { EhallView } from "../features/academic/EhallView.jsx";
import { attachMotion } from "../shared/cardMotion.js";

const sections=[["affairs","信息中心",NotebookTabs],["awards","评优评先",Award],["ehall","一站式",Grid2X2]];

// Only show public pages and locally entered records. No academic/profile or
// account-linked request is available in this workspace.
export function PublicServices(){
  const [section,choose]=useState("affairs");
  const root=useRef(null);
  useEffect(()=>attachMotion(root.current),[section]);
  return <main ref={root} className="public-services portal-tabs" aria-label="免登录服务">
    <header className="public-bar">
      <a href="#"><ArrowLeft size={15}/>返回登录</a>
      <nav aria-label="免登录功能">{sections.map(([key,label,Icon])=>
        <button key={key} aria-pressed={section===key} onClick={()=>choose(key)}><Icon size={16}/>{label}</button>)}</nav>
      <span>免登录模式 · 仅公开信息与手填资料</span>
    </header>
    {section==="affairs"&&<AffairsView publicNavigate={choose}/>}
    {section==="awards"&&<AwardsView publicNavigate={choose}/>}
    {section==="ehall"&&<EhallView publicNavigate={choose}/>}
  </main>;
}

import { exclusionKey } from "./planner.js";
import { useState } from "react";
import { ChevronDown, CheckCircle2, X } from "lucide-react";
import { completion, directoryStatus } from "./completion.js";
import { explainEmpty } from "./diagnostics.js";
import { artMode } from "./engine.js";

function Directory({source:s, expanded, focus, stale}) {
  const [open, setOpen] = useState(expanded);
  const [count, setCount] = useState(20);
  const complete = s.state === "complete";
  const state = complete ? "已查完" : s.state === "pending" ? "未查询" :
    s.state === "stopped" ? "已停止" : s.directoryComplete ? "班级未查完" : s.pages ? "目录未查完" : "未能读取";
  return <div className="sm-directory">
    <div className="sm-directory-head">
      <button type="button" className="sm-directory-label" disabled={!s.rows.length}
        aria-expanded={s.rows.length ? open : undefined} onClick={()=>setOpen(!open)}>
        <span><strong>{s.name}</strong>
          <small className={complete ? "sm-good" : "sm-warn"}>{state}</small>
          {!!s.rows.length && <ChevronDown/>}
        </span>
        {s.pages > 0 && <small>已读 {s.courses} 门 · 匹配 {s.matched} 门
          {s.matched > 0 && <> · 已核对 {s.checked} 门</>}
          {s.available > 0 && <> · {stale ? "上次" : "可选"} {s.available} 个班</>}
        </small>}
      </button>
      {focus && <button type="button" className="sm-link" aria-label={"仅查此类 " + s.name}
        onClick={()=>focus(s.id)}>仅查此类</button>}
    </div>
    {open && !!s.rows.length && <div className="sm-directory-rows">
      {s.rows.slice(0,count).map(row => <div key={row.course.kchId}>
        <div><strong>{row.course.courseName}</strong> <small>{row.course.kchId}
          {row.course.creditValue != null && " · " + row.course.creditValue + " 学分"}</small></div>
        <span className={row.ready.length ? "sm-good" : row.state === "failed" ? "sm-warn" : ""}>{directoryStatus(row)}</span>
      </div>)}
      {s.rows.length > count && <button className="sm-link" onClick={()=>setCount(count+20)}>查看更多（剩余 {s.rows.length-count} 门）</button>}
    </div>}
  </div>;
}

export function PartialResults({sm,stale,Row}) {
  const [limit,setLimit] = useState(8);
  const { scan,plan,removed,form } = sm;
  const {sources,ready,courses,chosen,completed} = completion(scan,plan);
  const byCategory = [...sources].sort((a,b)=>Number(b.state==="complete")-Number(a.state==="complete") || b.available-a.available || b.courses-a.courses);
  const focus = sources.length > 1 && !artMode(form.mode) ? id => sm.run("scan", true, id) : null;
  return <section className="sm-partial" aria-label="已查询结果">
    {stale && <p className="sm-warn">课表已变化，以下为上次核对结果，请重新筛选。</p>}
    {!stale && !!ready.length && plan.unknownTimeCount > 0 &&
      <p className="sm-warn">已有 {plan.unknownTimeCount} 门课时间不全，仅检查了已公布的时段。</p>}
    {ready.length > 0 ? <>
      <div className="sm-ready-heading">
        <h3><CheckCircle2/>{stale ? "上次符合条件" : "已核对可选"} · {courses} 门 / {ready.length} 个班</h3>
        <strong>暂拟 {chosen.size} 门 · {plan.credits} 学分</strong>
      </div>
      <p>暂拟的班可按已知时段组合。备选班单独符合条件，可能与暂拟班冲突。余量以教务系统为准。</p>
      {ready.slice(0,limit).map((c,i)=><Row key={i} item={c} badge={chosen.has(c) ? "暂拟" : "备选"}
        action={<button className="sm-link" aria-label={"排除"+c.courseName+c.classNo}
          onClick={()=>sm.discard(exclusionKey(c))}><X/>排除</button>}/>)}
      {ready.length > limit && <button className="sm-outline" onClick={()=>setLimit(limit+12)}>查看更多可选班（剩余 {ready.length-limit} 个）</button>}
    </> : <div className="sm-none">{explainEmpty(scan,plan,removed)}</div>}
    <div className="sm-line"><h3>各大类查询结果</h3><small>查完 {completed} / {sources.length} 类 · 已读 {scan.offered} 门</small></div>
    {focus && <p>点大类查看课名和筛选原因。「仅查此类」会保留其他条件，重新核对所选大类，查完后可单独确认补选。</p>}
    {byCategory.map(s=><Directory key={s.id} source={s} focus={focus} stale={stale}
      expanded={!ready.length && (scan.offered <= 24 || s.courses <= 6)}/>)}
  </section>;
}

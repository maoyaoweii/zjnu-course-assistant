import { useEffect, useState } from "react";
import { Check, CircleAlert, Clock3, RefreshCw, Square } from "lucide-react";
import { rankedReasons } from "./diagnostics.js";

const seconds = ms => ms < 100 ? Math.max(0, ms) + " 毫秒" : (ms / 1000).toFixed(1) + " 秒";
const states = { complete:"完成", pending:"未查", reading:"查询中", checking:"核对中", stopped:"已停止", failed:"未完成" };

function Sources({sources,live=false}) {
  if (!sources?.length) return null;
  return <ul className="sm-source-list" aria-label="各大类读取情况">
    {sources.map(source => <li key={source.id} data-state={source.state}>
      <span>{source.name}</span>
      <small>{source.pages} 页 · {source.courses} 门 · 匹配 {source.matched}{live && source.verified > 0 && " · 可选 " + source.verified + " 个班"}</small>
      <strong>{states[source.state]}</strong>
    </li>)}
  </ul>;
}

function Code({issue}) {
  const label = [issue.status ? "HTTP " + issue.status : "", issue.code].filter(Boolean).join(" · ");
  return label ? <code>{label}</code> : null;
}

function Issues({issues, halted}) {
  return <div className="sm-issues">
    {issues.map((issue,i) => <div key={i}>
      <strong>{issue.where}</strong> <Code issue={issue}/>
      <p>{issue.message}</p>
    </div>)}
    {halted && <p>连续两次读取失败，已停止剩余查询。</p>}
  </div>;
}

export function Feedback({sm}) {
  const {phase, error, diagnostic, busy, note, scan} = sm;
  if (scan?.partial && !busy && !error) return <div role="alert" className="sm-panel sm-interrupted">
    <div className="sm-line">
      <h2><CircleAlert/>{scan.stopped ? "已停止" : "部分结果"} · 已查完 {scan.stats.sources.filter(s=>s.state==="complete").length} / {scan.stats.sources.length} 个大类</h2>
      <button className="sm-outline" onClick={() => sm.run("scan")}><RefreshCw/>重试筛选</button>
    </div>
    {!!scan.stats.issues.length && <Issues issues={scan.stats.issues} halted={scan.stats.halted}/>}
    <p>已查到的结果保留在下方。当前范围未查全，不能提交或开启自动补选。</p>
  </div>;
  if (!error && !note && !busy) return null;
  return <div role={error ? "alert" : "status"} className={"sm-panel sm-message" + (error ? " sm-interrupted" : "")}>
    <div className="sm-line sm-feedback">
      <div>{error ? <CircleAlert/> : busy ? <RefreshCw className="animate-spin"/> : <Check/>}
        <span>{phase === "watch" && <b>正在自动补选　</b>}{error ? diagnostic?.where || "未能完成操作" : note || "正在准备…"}</span></div>
      {busy && <button className="sm-outline" onClick={sm.stop}><Square/>停止{phase === "scan" ? "筛选" : "补选"}</button>}
      {!busy && diagnostic?.preview && <button className="sm-outline" onClick={() => sm.run("scan")}><RefreshCw/>重试筛选</button>}
    </div>
    {error && <p>{error} {diagnostic && <><Code issue={diagnostic}/> · 用时 {seconds(diagnostic.elapsed)}</>}</p>}
  </div>;
}

export function ScanProgress({progress:p}) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    const ticker = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(ticker);
  }, []);
  if (!p) return null;
  const stage = p.stage || "profile";
  const step = ["profile","catalogue","classes","planning"].indexOf(stage);
  const waiting = Math.max(0, now - (p.step?.since || now));
  return <div className="sm-progress">
    <div className="sm-phases" aria-label="筛选步骤">{["核对学业","读取目录","核对教学班","生成方案"].map((s,i) =>
      <span key={s} data-status={i < step ? "done" : i === step ? "active" : "next"}>{i < step && <Check/>}{s}</span>)}</div>
    <div className="sm-scan-time">
      <span><Clock3/>已用 {seconds(now - p.started)}</span>
      {p.step && stage !== "planning" && <span>本次请求 {Math.floor(waiting/1000)} / {p.step.limit/1000} 秒</span>}
    </div>
    {waiting >= 4500 && stage !== "planning" && <p className="sm-warn">
      正在等教务系统响应，超过时限会提示原因。可随时停止筛选。
    </p>}
    {stage === "profile" ? <p>正在依次核对培养方案、成绩、在修课表与本轮已选。首次加载培养方案可能需要较长时间。</p> :
      <>
        <div className="sm-stats">
          <div><small>已读课程</small><strong>{p.offered} <i>门</i></strong></div>
          <div><small>匹配课程</small><strong>{p.matched} <i>门</i></strong></div>
          <div><small>已核对课程</small><strong>{p.checked} <i>/ {p.matched}</i></strong></div>
          <div><small>已读教学班</small><strong>{p.classes} <i>个</i></strong></div>
        </div>
        {!!p.availableCount && <div className="sm-live">
          <strong className="sm-good">已核对可选 {p.availableCount} 个班 · 最近核对</strong>
          {p.recent.map((c,i)=><div key={i}>
            <strong>{c.courseName} · {c.classNo} 班</strong> <small>{c.teacherName} · 余 {Number(c.capacity)-Number(c.selectedCount)} 位</small>
            <p>{[c.categoryName,c.sksj,c.location].filter(Boolean).join(" · ")}</p>
          </div>)}
          <p>停止筛选也会保留已核对的结果。</p>
        </div>}
        <Sources sources={p.sources} live/>
        {!!p.issues?.length && <Issues issues={p.issues}/>}
      </>}
    <p>仅查询，不会提交选课。{p.reused > 0 && "已复用 " + p.reused + " 次近期查询。"}</p>
  </div>;
}

export function ScanReport({scan,plan,refresh}) {
  const stats = scan.stats;
  const reasons = rankedReasons(scan,plan);
  if (!stats) return null;
  return <div className="sm-audit">
    <div className="sm-line">
      <span>{stats.pages} 页 · 已读 {scan.offered} 门 · {stats.classes} 个教学班 · 用时 {seconds(scan.elapsed)}</span>
      <button className="sm-link" onClick={refresh}><RefreshCw/>重新实时查询</button>
    </div>
    {stats.reused > 0 && <p>复用 {stats.reused} 次近期查询。课程目录最多缓存 45 秒，教学班 15 秒。以提交前校验为准。</p>}
    <details open={!scan.partial && !plan.chosen.length || undefined}>
      <summary>查看筛选过程{plan.solver === "rust" ? " · Rust 组合计算" : ""}</summary>
      {!scan.partial && <Sources sources={stats.sources}/>}
      {reasons.length > 0 && <>
        <h3>未入选原因统计</h3>
        {reasons.map(([reason,n])=><div className="sm-reason-line" key={reason}><span>{reason}</span><strong>{n} 条</strong></div>)}
      </>}
      {stats.pages > 0 && <p>目录只查有余量的课程，助手按教学班的周次和节次核对冲突。课程和教学班分别计数，统计不含教务系统未返回的满班。</p>}
    </details>
  </div>;
}

import { useEffect } from "react";
import { useSnapshot } from "valtio";
import { ArrowUpRight, CalendarDays, BookOpenCheck, RefreshCw, Palette, ListChecks, ChartNoAxesColumn, CircleAlert, LibraryBig } from "lucide-react";
import { state } from "../../app/state.js";
import { useAppContext } from "../../app/app-context.jsx";
import { academicCreditSummary, asCredit } from "./credits.js";
import { actualTerm, currentTerm, planLeaves } from "./projection.js";
import { readMonday, weekOf } from "../term/week.js";
import { ArtAvailability } from "./ArtAvailability.jsx";

function ArtProgress({ node, rows, now }) {
  const app = useAppContext();
  const active = Array.isArray(rows) ? rows.filter(c => c.statusType === "studying") : [];
  const timed = active.map(c => ({ ...c, semester: actualTerm(c) }));
  const earned = asCredit(node?.earnedCredit);
  const required = asCredit(node?.requiredCredit);
  const missing = required != null && earned != null ? Math.max(0, required - earned) : null;
  const hasCurrent = timed.some(c => c.semester === now);
  return <article className="overview-panel overview-art">
    <h2><Palette />艺术素养{node && <span className={missing ? "needs-check" : ""}>{earned ?? "—"} / {required ?? "—"} 学分</span>}</h2>
    {!node ? <p>暂未匹配到艺术素养分项，请查阅培养方案。</p> :
      rows?.__error ? <button onClick={() => app.academic.loadAcademicNodeCourses(node.id, true)}>重试读取分项</button> :
      !Array.isArray(rows) ? <p>正在核对修读学期…</p> :
      <>
        <p>{hasCurrent ? "本学期有艺术素养课在修" : timed.some(c => !c.semester) ? "部分课程的实际修读学期待确认" : "本学期没有艺术素养课在修"}
        {missing > 0 && "，已认定学分还差 " + Number(missing.toFixed(3)) + " 分"}。</p>
        {timed.map((c, i) => <div className="art-course" key={c.kchId || i}>
          <div>{c.name} <span>{asCredit(c.creditValue ?? c.creditText) ?? "—"} 学分</span></div>
          {c.semester ? <small className={c.semester < now ? "needs-check" : ""}>{c.academicYear} 第{c.semester % 10}学期 · {c.semester < now ? "往期仍标在修，需核对成绩" : c.semester === now ? "本学期在修" : "后续学期在修"}</small> : <small>在修 · 实际学期待确认</small>}
        </div>)}
      </>}
    <ArtAvailability />
    <button className="overview-link" onClick={() => app.tree.switchTab("smart")}>进入智能补选 <ArrowUpRight /></button>
  </article>;
}

export function HomeView() {
  const snap = useSnapshot(state);
  const app = useAppContext();
  const status = snap.academicStatus;
  const loading = snap.academicLoading;
  const error = snap.academicError;
  const plan = academicCreditSummary(status?.nodes || []);
  const root = plan && status.nodes.find(n => asCredit(n.requiredCredit) > 0);
  const art = root && planLeaves(status.nodes).find(n => /艺术素养/.test(n.name) && !/非艺术素养/.test(n.name));
  const rows = art && snap.academicNodeCourses[art.id];
  const now = currentTerm();
  const year = Math.floor(now / 10);
  const week = weekOf(readMonday(year + "-" + now % 10));
  const summary = status?.summary;
  const selected = snap.timetable.entries.filter(c => String(c.sxbj) === "1");
  const go = (id) => app.tree.switchTab(id);
  const refresh = () => app.academic.refreshAcademicStatus(true).catch(app.showError);
  useEffect(() => {
    if (!status && !loading && !error && !state.academicLoading && !state.auth.loginVisible)
      app.academic.refreshAcademicStatus(false).catch(app.showError);
  }, [status, loading, error, app, snap.auth.loginVisible]);
  useEffect(() => {
    if (art && !rows && !loading && !state.academicLoading && !state.academicNodeCourses[art.id])
      app.academic.loadAcademicNodeCourses(art.id).catch(app.showError);
  }, [art, rows, loading, app]);
  return <div className="overview-wrap">
    <div className="overview-title"><div><small>{year}–{year+1} 学年　·　第{now % 10 === 1 ? "一" : "二"}学期</small>
      <h1>{plan?.plan || "学业总览"}</h1></div>
      <button type="button" disabled={loading} onClick={refresh}><RefreshCw className={loading ? "animate-spin" : ""} />{loading ? "读取中…" : "刷新学业"}</button>
    </div>
    {error && <div role="alert" className="overview-warning"><CircleAlert />{error}</div>}
    {!error && !loading && status && !plan && <div className="overview-warning">未找到唯一的学分要求，请在学业情况中核对各培养方案。</div>}
    <div className="overview-cards">
      <section className="overview-hero">
        <div className="degree-ring" style={{ "--pct": Math.min(100, plan?.percent || 0) + "%" }}><b>{plan ? plan.percent + "%" : "—"}</b></div>
        <div><small>已获学分 / 培养方案要求</small><div className="overview-value">{plan?.earned ?? "—"} <span>/ {plan?.required ?? "—"}</span></div>
          <p>{plan ? plan.remaining ? "距总学分要求还差 " + plan.remaining + " 学分" : plan.passed ? "培养方案已通过" : "总分已够，请核对分项" : "等待教务数据"}</p></div>
      </section>
      <button className="overview-stat" onClick={() => go("grades")}><span><BookOpenCheck />教务绩点</span><b>{summary?.serverGpa ?? "—"}</b><small>查看成绩明细 <ArrowUpRight /></small></button>
      <button className="overview-stat" onClick={() => go("academic")}><span><LibraryBig />系统在修</span><b>{summary?.planStudyingCourses ?? "—"} <i>门</i></b><small>含往期与后续学期 <ArrowUpRight /></small></button>
      <button className="overview-stat" onClick={() => go("term")}><span><CalendarDays />{week ? "本周课表" : "学期日程"}</span><b>{week ? "第 " + week + " 周" : "第" + (now % 10 === 1 ? "一" : "二") + "学期"}</b><small>查看课表与考试 <ArrowUpRight /></small></button>
    </div>
    <div className="overview-grid">
      <article className="overview-panel overview-study">
        <h2><ChartNoAxesColumn />培养方案进度<button onClick={() => go("academic")}>学分测算 <ArrowUpRight /></button></h2>
        {root?.children?.filter(n => asCredit(n.requiredCredit) > 0).map(n => {
          const have = asCredit(n.earnedCredit), need = asCredit(n.requiredCredit);
          const review = have !== null && have >= need && n.passed === false;
          return <div className="overview-progress" key={n.id}>
            <div>{n.name}{review && <em>分项未过</em>}<span>{have ?? "—"} / {need}</span></div>
            <div className="degree-track"><i className={review ? "check" : n.passed ? "done" : ""} style={{ width: Math.min(100, (have || 0) * 100 / need) + "%" }} /></div>
          </div>;
        })}
        {(plan?.warnings || []).map((warning,i) => <div className="overview-warning" key={i}><CircleAlert /><span>{warning.name}总分已够，{warning.gaps.length ? warning.gaps.join("、") + " 仍未达标。" : "请核对分项要求。"}</span></div>)}
        {!root && <p>{loading ? "正在读取培养方案…" : "暂无可用学分进度"}</p>}
        <p>仅统计教务已认定的学分。在修、已选及后续实习等可在学分测算中单独核对。</p>
      </article>
      <div className="overview-stack">
        <ArtProgress node={art} rows={rows} now={now} />
        <article className="overview-panel">
          <h2><ListChecks />本轮已选<button onClick={() => go("timetable")}>{snap.timetableNeedsRefresh ? "待刷新" : selected.length + " 门"} <ArrowUpRight /></button></h2>
          {snap.timetableNeedsRefresh ? <p>已选数据可能过期，请刷新选课课表。</p> :
            selected.length ? selected.map((c,i) => <div className="overview-chosen" key={c.jxbId || i}>{c.name}<small>{c.sksj && c.sksj !== "--" ? c.sksj : "时间待定"}</small></div>) : <p>当前未读到确认选中的课程。</p>}
          <button className="overview-link" onClick={() => go("tree")}>进入选课中心 <ArrowUpRight /></button>
        </article>
      </div>
    </div>
  </div>;
}

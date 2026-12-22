import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { state } from "../../app/state.js";
import { useAppContext } from "../../app/app-context.jsx";
import { Button } from "../../components/ui/button";
import { apiGet } from "../../api/client.js";
import { currentTerm, planLeaves, projectCredits, withFuture } from "./projection.js";

function toggle(setter, key) {
  setter(previous => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
}

export function Projection() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const [open, setOpen] = useState(false);
  const [skipped, setSkipped] = useState(new Set());
  const [excluded, setExcluded] = useState(new Set());
  const [progress, setProgress] = useState("");
  const job = useRef(null);
  const [calendar, setCalendar] = useState(null);
  const current = currentTerm();
  const activeCalendar = calendar?.id === current && calendar.epoch === snap.academicEpoch ? calendar : null;
  useEffect(() => () => { job.current = null; }, []);
  const p = projectCredits(snap.academicStatus, snap.academicNodeCourses,
    snap.timetableNeedsRefresh ? [] : snap.timetable.entries, { excluded, lessons: activeCalendar?.items });
  if (!p) return null;
  const planned = new Set(p.future.filter(c => !skipped.has(c.key)).map(c => c.key));
  const result = withFuture(p, planned);
  const incomplete = p.missing > 0 || p.warnings.length > 0 || snap.timetableNeedsRefresh;
  function stop() {
    job.current = null;
    setProgress("");
  }
  async function load() {
    setOpen(true);
    if (job.current || state.academicLoading) return;
    const epoch = state.academicEpoch;
    const id = Symbol();
    job.current = id;
    const remaining = planLeaves(state.academicStatus.nodes).filter(n => !Array.isArray(state.academicNodeCourses[n.id]));
    let failures = 0;
    try {
      if (!activeCalendar || activeCalendar.error) {
        setProgress("正在核对本学期课表…");
        const year = String(Math.floor(current / 10));
        const term = String(current % 10);
        try {
          const reply = await apiGet("/api/term-timetable?" + new URLSearchParams({ year, term }));
          if (job.current !== id || epoch !== state.academicEpoch) return;
          if (reply.year !== year || reply.term !== term || !Array.isArray(reply.items)) throw new Error("学期不明");
          setCalendar({ id: current, epoch, items: reply.items });
        } catch (error) {
          if (job.current !== id || epoch !== state.academicEpoch) return;
          setCalendar({ id: current, epoch, error: true });
          if (error?.status === 401 || error?.code === "session_expired") {
            app.showError(error);
            return;
          }
        }
      }
      for (const [i, n] of remaining.entries()) {
        if (epoch !== state.academicEpoch || job.current !== id || state.academicLoading) break;
        setProgress("正在读取 " + (i + 1) + "/" + remaining.length + " · " + n.name);
        await app.academic.loadAcademicNodeCourses(n.id);
        failures = state.academicNodeCourses[n.id]?.__error ? failures + 1 : 0;
        if (failures >= 2) break;
        if (i + 1 < remaining.length) await new Promise(resolve => setTimeout(resolve, 350));
      }
    } finally {
      if (job.current === id) stop();
    }
  }
  return <div className="credit-projection">
    <div className="credit-actions">
      <Button size="sm" variant="outline" aria-expanded={open} disabled={snap.academicLoading}
        onClick={() => { if (open) { stop(); setOpen(false); } else load().catch(app.showError); }}>
        {open ? "收起预估" : "预估毕业学分"}
      </Button>
      {progress ? <><span role="status">{progress}</span><Button size="sm" variant="link" onClick={stop}>停止读取</Button></>
        : !open ? <span>按学期核对在修、本轮已选和后续必修</span>
        : p.missing > 0 && <Button size="sm" variant="link" onClick={() => load().catch(app.showError)}>补读剩余 {p.missing} 项</Button>}
    </div>
    {open && <div className="credit-breakdown">
      <strong aria-live="polite">{incomplete ? "已核对部分合计" : "预计合计"} {result.total} 学分</strong>
      <span>已获 {p.earned} ＋ 在修 {p.studyCredits} ＋ 仅本轮已选 {p.newCredits} ＋ 后续必修 {result.planned}</span>
      <span>已匹配 {p.studying.length} 门在修，其中 {p.overlap} 门也在已选课表，已去重。</span>
      {activeCalendar?.error && <span className="credit-alert">未能核对本学期课表，学期不明的课程请手动确认。</span>}
      {!incomplete && !progress && p.reviewCredits > 0 && <span className="credit-alert">若不计往期和学期不明的在修课（{p.reviewCredits} 分），预计 {Number((result.total - p.reviewCredits).toFixed(6))} 学分。本轮已选已保留。</span>}
      {snap.timetableNeedsRefresh && <span className="credit-alert">课表待刷新，暂未核对本轮已选。</span>}
      {!!p.missing && !progress && <span className="credit-alert">尚缺 {p.missing} 项明细，可稍后补读。暂不能据此判断是否达标。</span>}
      {!progress && p.warnings.map(w => <span className="credit-alert" key={w}>{w}</span>)}
      {p.studyTerms.length > 0 && <section className="credit-terms" aria-label="分学期在修学分">
        <p>按修读记录及本学期课表分组，选课系统已确认但学期不明的课另列。取消勾选即可排除该课，即使本轮已选也不再计入。</p>
        {p.studyTerms.map(group => <fieldset key={group.id ?? "unknown"} className="credit-term">
          <legend>
            <span className="credit-period" data-period={group.period}>{group.period}</span>
            {group.label}
            <span className="credit-term-sum">计入 {group.included}/{group.courses.length} 门 · 预计 {group.credits} 学分</span>
          </legend>
          {group.period === "往期" && <p>往期课程仍显示在修，请核对成绩后决定是否计入。</p>}
          {group.id === null && <p>实际学期缺失或无法识别，未按建议学期归类。</p>}
          {group.courses.map(c => <label key={c.key}>
            <input type="checkbox" checked={!excluded.has(c.key)} onChange={() => toggle(setExcluded, c.key)} />
            <span>{c.name} · {c.amount} 分 · {c.group}{c.fromTimetable && " · 课表核对"}{c.alsoSelected && " · 本轮已选"}</span>
          </label>)}
        </fieldset>)}
      </section>}
      {p.future.length > 0 && <fieldset>
        <legend>拟完成的未修必修课（可勾选试算）</legend>
        {p.future.map(c => <label key={c.key}>
          <input type="checkbox" checked={!skipped.has(c.key)} onChange={() => toggle(setSkipped, c.key)} />{c.name} · {c.amount} 分
        </label>)}
      </fieldset>}
      {p.additional.length > 0 && <details>
        <summary>仅本轮已选 · {p.additional.length} 门 · 预计 {p.newCredits} 学分</summary>
        {p.additional.map(c => <div key={c.key}>{c.name} · {c.amount} 分 · {c.group}</div>)}
      </details>}
      <small>假设计入的课程都能通过。试算未应用分类学分上限、课程替代或认定规则，毕业仍须满足各分项。勾选不会提交选课。</small>
    </div>}
  </div>;
}

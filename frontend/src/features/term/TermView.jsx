import { useEffect, useState } from "react";
import { CalendarDays, CalendarX2, ChevronDown, ClipboardList, RefreshCw } from "lucide-react";
import { apiGet } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { weekdayNames } from "../../shared/constants.js";
import { defaultTerm } from "./week.js";
import { WeekView } from "./WeekView.jsx";
import "./term.css";
import "./week.css";

function Empty({ children }) {
  return <div className="term-empty" role="status"><CalendarX2 aria-hidden="true" size={24} />{children}</div>;
}

function Course({ item }) {
  const meta = [item.code, item.teacher, item.method].filter(Boolean);
  return (
    <td>
      <strong>{item.name}</strong>
      {meta.length > 0 && <small>{meta.join(" · ")}</small>}
      {item.batch && item.batch !== item.name && <small>{item.batch}</small>}
      {item.note && <small className="term-notice">{item.note}</small>}
    </td>
  );
}

function Location({ item }) {
  return <td>{item.location || "地点待定"}{item.campus && <small>{item.campus}</small>}</td>;
}

function Exams({ items }) {
  return (
    <table className="term-table term-exams" aria-label="考试安排">
      <thead><tr><th>考试时间</th><th>课程与考试方式</th><th>考试地点</th><th>座位号</th></tr></thead>
      <tbody>
        {items.map((item, i) => (
          <tr key={i}>
            <td className="term-time">{item.time || "时间待定"}</td>
            <Course item={item} />
            <Location item={item} />
            <td><span className="term-seat">{item.seat || "待定"}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function periodText(text) {
  if (!text) return "节次待定";
  return /^[\d\s,、，~–-]+$/.test(text) ? text + " 节" : text;
}

function Lessons({ items, label }) {
  const start = item => Number(item.periods.match(/\d+/)?.[0] || 99);
  const ordered = [...items].sort((a, b) => (a.weekday || 8) - (b.weekday || 8) || start(a) - start(b));
  return (
    <table className="term-table term-lessons" aria-label={label}>
      <thead><tr><th>上课时间</th><th>课程与教师</th><th>上课地点</th><th>周次</th></tr></thead>
      <tbody>
        {ordered.map((item, i) => (
          <tr key={i}>
            <td><span className="term-time">{weekdayNames[item.weekday - 1] || "日期待定"}</span>
              <small>{periodText(item.periods)}</small>
            </td>
            <Course item={item} />
            <Location item={item} />
            <td>{item.weeksText || "周次待定"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TermView() {
  const app = useAppContext();
  const [initial] = useState(defaultTerm);
  const [expanded, toggle] = useState(false);
  const [request, setRequest] = useState({ ...initial, exams: false, refresh: false });
  const [{ data, busy, error }, setResult] = useState({ busy: true });
  const { year, term, exams } = request;
  const title = exams ? "考试安排" : "学期课表";
  function select(changes, refresh = false) {
    setRequest({ ...request, ...changes, refresh });
    setResult({ busy: true, data: refresh ? data : null });
  }

  useEffect(() => {
    const account = app.state.bootstrap;
    if (!account?.authenticated) return;
    let active = true;
    const current = () => active && account === app.state.bootstrap;
    // A quick change of both selectors should only query the final semester.
    const timer = setTimeout(async () => {
      if (!current()) return;
      const params = new URLSearchParams({ year, term, refresh: request.refresh ? "1" : "0" });
      try {
        const reply = await apiGet((exams ? "/api/exams?" : "/api/term-timetable?") + params);
        if (!current()) return;
        if (!Array.isArray(reply?.items) || reply.year !== year || reply.term !== term ||
            !reply.items.every(item => item?.name && (exams || (Array.isArray(item.weeks) && typeof item.periods === "string")))) {
          setResult(previous => ({ ...previous, busy: false, error: title + "数据格式异常，请重试。" }));
          return;
        }
        setResult({ data: reply, busy: false });
      } catch (err) {
        if (!current()) return;
        if (err.status === 401 || ["unauthorized", "session_expired"].includes(err.code)) {
          setResult({ busy: false });
          app.showError(err);
          return;
        }
        const message = err.code === "jwxt_error" ? err.message : "暂时无法读取" + title + "，请检查网络后重试。";
        setResult(previous => ({ ...previous, busy: false, error: message }));
      }
    }, request.refresh ? 0 : 200);
    return () => { active = false; clearTimeout(timer); };
  }, [app, request]);

  return (
    <section className="term-view" aria-label="学期日程" aria-busy={busy}>
      <div className="term-toolbar">
        <div className="term-group" role="group" aria-label="日程类型">
          <button type="button" aria-pressed={!exams} onClick={() => exams && select({ exams: false })}>
            <CalendarDays size={15} aria-hidden="true" />学期课表
          </button>
          <button type="button" aria-pressed={exams} onClick={() => !exams && select({ exams: true })}>
            <ClipboardList size={15} aria-hidden="true" />考试安排
          </button>
        </div>
        <button type="button" className="term-selector" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {year}–{String(+year+1).slice(-2)} · 第{term === "1" ? "一" : "二"}学期 <ChevronDown size={14} />
        </button>
        <div className="term-pickers" data-expanded={expanded || !!error}>
          <select aria-label="学年" value={year} onChange={e => select({ year: e.target.value })}>
            {Array.from({ length: 11 }, (_, i) => {
              const y = Number(initial.year) + 1 - i;
              return <option key={y} value={y}>{y}–{y + 1} 学年</option>;
            })}
          </select>
          <select aria-label="学期" value={term} onChange={e => select({ term: e.target.value })}>
            <option value="1">第一学期</option>
            <option value="2">第二学期</option>
          </select>
          <button type="button" className="term-refresh" disabled={busy} onClick={() => select({}, true)}>
            <RefreshCw aria-hidden="true" size={14} className={busy ? "motion-safe:animate-spin" : ""} />{error ? "重试" : "刷新"}
          </button>
        </div>
      </div>
      <div className={"term-summary" + (exams ? "" : " term-published")}>
        <span>{exams ? "考试时间、地点和座位请以教务系统最新通知为准。" : "教务系统已发布的课表 · 选课结果请看「本轮已选」"}</span>
        {data && <span>{data.fromCache ? "缓存于" : "更新于"} {new Date(data.updatedAt * 1000).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}</span>}
      </div>
      {error && <p role="alert" className="term-notice">{error}{data && " 仍显示上次查询结果。"}</p>}
      {busy && !data && <p role="status" className="term-empty">正在读取{title}…</p>}
      {data?.partial && <p className="term-notice" role="alert">仅收到部分考试安排，请到教务系统查看完整列表。</p>}
      {exams && data?.items.length > 0 && <div role="status" className="term-count">
        已读取 {data.items.length} 场考试
      </div>}
      {data && !exams && <WeekView key={year + term} year={year} term={term} items={data.items} Lessons={Lessons} />}
      {data && exams && (data.items.length ? <Exams items={data.items} />
        : !data.partial && <Empty><p>该学期暂无考试安排</p>可切换学期或稍后刷新。</Empty>)}
    </section>
  );
}

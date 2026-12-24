import { useEffect, useRef, useState } from "react";
import { BookOpen, CalendarCheck2, CalendarRange, ChevronLeft, ChevronRight, MapPin, SlidersHorizontal, X } from "lucide-react";
import { maxWeek, weekdayNames } from "../../shared/constants.js";
import { requestSlot } from "../smart/slotSearch.js";
import { state } from "../../app/state.js";
import { Plus } from "lucide-react";
import { addDays, arrangeWeek, calendarNote, dateKey, monthDay, readMonday, schoolCalendar, schoolDate, validMonday, weekOf } from "./week.js";

function useToday() {
  const [today, change] = useState(() => schoolDate());
  useEffect(() => {
    const update = () => change(schoolDate());
    const timer = setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, []);
  return today;
}

function CalendarSettings({ id, monday, onSave, onClose }) {
  const [date, edit] = useState(monday);
  const valid = validMonday(date, id);
  const [year, term] = id.split("-");
  const spring = Number(year) + 1;
  return <form className="twk-settings" onSubmit={e => { e.preventDefault(); if (valid) onSave(date); }}>
    <label>第一教学周的周一
      <input type="date" value={date} required onChange={e => edit(e.target.value)}
        min={term === "1" ? year + "-08-01" : spring + "-01-01"}
        max={term === "1" ? year + "-10-31" : spring + "-04-30"} />
    </label>
    <button disabled={!valid} type="submit">保存</button>
    {schoolCalendar[id] && <button type="button" onClick={() => onSave(schoolCalendar[id])}>恢复校历</button>}
    <button type="button" onClick={onClose}>取消</button>
    <small role="status">{date && !valid ? "请选择对应学期开学时的周一。" : "按北京时间计算。隐私窗口关闭后，需重新校准。"}</small>
  </form>;
}

function slotText({ start, end }) {
  return (start === end ? start : start + "–" + end) + " 节";
}

function CourseDetail({ slot, date, close }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const { item } = slot;
  return <dialog className="twk-dialog" ref={ref} onCancel={close} aria-labelledby="twk-detail-title"
    onClick={e => { if (e.target === ref.current) close(); }}>
    <div>
      <button type="button" aria-label="关闭详情" onClick={close}><X size={18} /></button>
      <p>{date ? monthDay(date) + " · " : ""}{weekdayNames[item.weekday - 1]} · {slotText(slot)}</p>
      <h2 id="twk-detail-title">{item.name}</h2>
      <dl>
        {[["地点", [item.campus, item.location].filter(Boolean).join(" · ") || "待定"],
          ["教师", item.teacher], ["周次", item.weeksText || item.weeks.join("、")], ["节次", item.periods],
          ["课程号", item.code], ["备注", item.note]].map(([key, value]) =>
          value ? <div key={key}><dt>{key}</dt><dd>{value}</dd></div> : null)}
      </dl>
    </div>
  </dialog>;
}

function DayRibbon({ days, dates, today, day, select }) {
  return <div className="twk-ribbon" role="group" aria-label="按天查看课程">
    <span>节次</span>
    {weekdayNames.map((name, i) => {
      const isToday = dates[i] === today;
      return <button type="button" key={name} aria-pressed={day === i + 1}
        aria-current={isToday ? "date" : undefined}
        aria-label={[name, dates[i] && monthDay(dates[i]), isToday && "今天", days[i].length + " 堂"].filter(Boolean).join("，")}
        onClick={() => select(day === i + 1 ? 0 : i + 1)}>
        <span>{isToday ? "今天" : name}</span>
        {dates[i] && <b>{Number(dates[i].slice(-2))}</b>}
        <i data-count={Math.min(3, days[i].length)} />
      </button>;
    })}
  </div>;
}

function WeekCourses({ groups, dates, today, day, open, colors }) {
  const lastPeriod = Math.max(13, ...groups.flat().map(g => g.end));
  return <div className={"twk-schedule" + (day ? " twk-single" : "")}>
    {day === 0 && Array.from({ length: lastPeriod }, (_, i) =>
      <div key={i} className="twk-row" style={{ gridRow: i + 1 }}><span>{i + 1}</span></div>)}
    {groups.map((list, i) => {
      if (day && i + 1 !== day) return null;
      return <section key={i} aria-label={weekdayNames[i]} data-current={dates[i] === today} className="twk-column"
        style={{ gridColumn: i + 2, gridRow: "1 / span " + lastPeriod }}>
        {list.length > 0 && <h3>{weekdayNames[i]} {dates[i] === today && <b>今天</b>}<span>{dates[i] && monthDay(dates[i])}</span></h3>}
        {!day && Array.from({length:lastPeriod},(_,p)=>p+1).filter(p=>p<=13&&!list.some(g=>g.start<=p&&p<=g.end)).map(p=>
          <button type="button" className="twk-empty-slot" key={"empty"+p} style={{gridRow:p}}
            aria-label={"在本轮选课中查"+weekdayNames[i]+"第"+p+"节"} title="查找本轮该节可选课程"
            onClick={()=>requestSlot(state,[[i+1,p]])}><Plus size={13}/></button>)}
        {list.map(({ start, end, slots }) => <div className="twk-block" key={start}
          style={{ gridRow: start + " / " + (end + 1) }}>
          {slots.length > 1 && <span className="twk-overlap">节次重叠 · 请核对</span>}
          {slots.map((slot, k) => {
            const { item } = slot;
            return <button key={k} type="button" className="twk-course" data-palette={colors.get(item.code || item.name)}
              onClick={() => open(slot)}>
              <span className="twk-period">{slotText(slot)}</span>
              <strong>{item.name}</strong>
              <span className="twk-room"><MapPin size={12} aria-hidden="true" />{item.location || "地点待定"}</span>
              {item.teacher && <span className="twk-teacher">{item.teacher}</span>}
            </button>;
          })}
        </div>)}
      </section>;
    })}
  </div>;
}

export function WeekView({ items, year, term, Lessons }) {
  const id = year + "-" + term;
  const today = useToday();
  const [monday, setMonday] = useState(() => readMonday(id));
  const [settings, edit] = useState(!monday);
  const [saveError, warn] = useState(false);
  const [choice, choose] = useState(null);
  const [day, setDay] = useState(0);
  const [detail, open] = useState(null);
  const [findOpen, setFindOpen] = useState(false);
  const touch = useRef(null);
  const view = useRef(null);
  function resetScroll() {
    const scroller = view.current?.closest(".term-view");
    if (scroller) scroller.scrollTop = 0;
  }
  const lastWeek = Math.max(maxWeek, ...items.flatMap(item => item.weeks).filter(n => Number.isInteger(n) && n <= 53));
  const current = weekOf(monday, today, lastWeek);
  const week = choice === null || choice > lastWeek ? (current || 1) : choice;
  const dates = monday && week ? weekdayNames.map((_, i) => addDays(monday, 7 * (week - 1) + i)) : [];
  const { scheduled, pending, days, groups } = arrangeWeek(items, week);
  const count = day ? days[day - 1].length : days.flat().length;
  const todayIndex = dates.indexOf(today);
  const note = calendarNote(id, monday, week);
  const colors = new Map();
  for (const c of items) if (!colors.has(c.code || c.name)) colors.set(c.code || c.name, colors.size % 6);

  function pick(n) {
    if (n !== null && (n < 0 || n > lastWeek)) return;
    resetScroll();
    choose(n === current && current ? null : n);
    setDay(0);
  }
  function save(value) {
    setMonday(value);
    pick(null);
    edit(false);
    try {
      if (value === schoolCalendar[id]) localStorage.removeItem(dateKey(id));
      else localStorage.setItem(dateKey(id), value);
      warn(false);
    } catch { warn(true); }
  }
  function endSwipe(event) {
    const start = touch.current;
    touch.current = null;
    if (!start || !week) return;
    const dx = event.changedTouches[0].clientX - start.clientX;
    const dy = event.changedTouches[0].clientY - start.clientY;
    if (Math.abs(dx) > 64 && Math.abs(dx) > 2 * Math.abs(dy) && (dx < 0 || week > 1)) pick(week + (dx < 0 ? 1 : -1));
  }

  return <div className="twk-view" ref={view}>
    <div className="twk-head">
      <div className="week-heading">
        <span className="week-mark" aria-hidden="true"><span>{week ? "周次" : "学期"}</span><b>{week || term}</b></span>
        <div><h2>{dates.length ? monthDay(dates[0])+" – "+monthDay(dates[6]) : week ? "第 "+week+" 周" : "整学期课程"}</h2>
          <div className="week-facts" role="status">
            <span>{week ? "全周 "+days.flat().length+" 堂" : scheduled.length+" 条上课记录"}</span>
            {week>0 && <span>{days.filter(d=>d.length).length} 天有课</span>}
            {day>0 ? <button type="button" onClick={()=>setDay(0)}>查看全周 <X size={12}/></button> :
              todayIndex>=0 && <button type="button" onClick={()=>setDay(todayIndex+1)}>今天 {days[todayIndex].length} 堂 <ChevronRight size={13}/></button>}
          </div>
        </div>
      </div>
      <div className="twk-picker">
        <button type="button" aria-label="上一周" disabled={week <= 1} onClick={() => pick(week - 1)}><ChevronLeft size={18} /></button>
        <select aria-label="周次" value={week} onChange={e => pick(Number(e.target.value))}>
          <option value="0">整学期</option>
          {Array.from({ length: lastWeek }, (_, n) =>
            <option key={n} value={n + 1}>第{n + 1}周 · {n % 2 ? "双" : "单"}</option>)}
        </select>
        <button type="button" aria-label="下一周" disabled={!week || week === lastWeek} onClick={() => pick(week + 1)}><ChevronRight size={18} /></button>
      </div>
      <div className="twk-actions">
        <button type="button" aria-expanded={findOpen} onClick={()=>setFindOpen(!findOpen)}><BookOpen size={14}/>找课</button>
        <button type="button" aria-pressed={!!current && week === current && !day} disabled={!current} onClick={() => pick(null)}>
          <CalendarCheck2 size={15} />本周</button>
        <button type="button" aria-pressed={!week} onClick={() => pick(week ? 0 : null)}>
          <CalendarRange size={15} />{week ? "整学期" : "周课表"}</button>
        <button type="button" aria-label="校准周次" title="校准周次" aria-expanded={settings} onClick={() => edit(!settings)}><SlidersHorizontal size={16} /></button>
      </div>
    </div>
    {settings && <CalendarSettings id={id} monday={monday} onSave={save} onClose={() => edit(false)} />}
    {saveError && <p className="term-notice" role="alert">设备无法保存设置，本次查看仍使用新日期。</p>}
    {!current && <p className="twk-note">{!monday ? "未设置校历，校准周次后可自动定位本周。" :
      today < monday ? "该学期尚未开始，首周始于 " + monday + "。" : "该学期已结束，可按周回看。"}</p>}
    {note && <p className="twk-note">{note} 下方保留教务课表原排节次。</p>}
    {findOpen && <div className="twk-find">
      <button type="button" onClick={()=>requestSlot(state,[])}>课表找课</button>
      <button type="button" onClick={()=>requestSlot(state,[[6,0],[7,0]],true)}>周末网课</button>
      <button type="button" onClick={()=>requestSlot(state,[[7,0]],true)}>周日网课</button>
      <span>查本轮选课目录，冲突按本轮已选核对</span>
    </div>}
    {week > 0 ? <>
      <div className="twk-body" onTouchStart={e => { touch.current = e.touches.length === 1 ? e.touches[0] : null; }}
        onTouchCancel={() => { touch.current = null; }} onTouchEnd={endSwipe}>
        <DayRibbon days={days} dates={dates} today={today} day={day} select={n => { setDay(n); resetScroll(); }} />
        {count > 0 ? <WeekCourses groups={groups} day={day} dates={dates} today={today} open={open} colors={colors} />
          : <div className="term-empty" role="status"><CalendarCheck2 size={24} /><p>{!items.length ? "该学期暂无已发布的课程" : (day ? weekdayNames[day - 1] : "第 " + week + " 周") + "没有已排定的课程"}</p>
            {items.length > 0 && <button type="button" onClick={() => day ? setDay(0) : pick(0)}>{day ? "返回全周" : "查看整学期"}</button>}</div>}
      </div>
    </> : <>
      <div className="term-group term-days" role="group" aria-label="按星期筛选">
        {["全部", ...weekdayNames].map((name, i) =>
          <button type="button" key={name} aria-pressed={day === i} onClick={() => setDay(i)}>{name}</button>)}
      </div>
      {scheduled.some(c => !day || c.weekday === day) ? <Lessons label="整学期课表" items={scheduled.filter(c => !day || c.weekday === day)} />
        : <div className="term-empty">没有已排定的课程</div>}
    </>}
    {pending.length > 0 && <details className="twk-pending" open={!count}>
      <summary>时间待确认 · {pending.length} 条</summary>
      <p>以下课程缺少明确周次、星期或节次，未计入课表。请以学院通知为准。</p>
      <Lessons label="时间待确认的课程" items={pending} />
    </details>}
    <p className="twk-foot">{monday ? (monday === schoolCalendar[id] ? "浙师大校历" : "手动校准") + " · 首周周一 " + monday + "　" : ""}临时调课以教务通知为准。</p>
    {detail && <CourseDetail slot={detail} date={dates[detail.item.weekday - 1]} close={() => open(null)} />}
  </div>;
}

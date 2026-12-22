import { useState } from "react";
import { useSnapshot } from "valtio";
import {
  CalendarDays,
  CalendarX2,
  Check,
  ChevronLeft,
  ChevronRight,
  List,
  SlidersHorizontal,
  Wand2,
} from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { cx } from "../../shared/utils.js";
import { entryStatus } from "./ExistingCourses.jsx";
import { PreferenceComparison } from "./PreferenceComparison.jsx";
import { goTo } from "./schedule.js";
import { CourseDetails, PlanCourses, PlanNotes } from "./PlanCourses.jsx";
import { SlotGrid } from "./SlotGrid.jsx";
import { meetingTimes, timeSummary } from "./time.js";

function EmptyPlans({ schedule, busy }) {
  const app = useAppContext();
  const { planMeta: meta, candidates, rules, solving } = schedule;
  const unloaded = candidates.filter((course) => !course.classesLoaded).length;
  const active = rules.rules.filter((rule) => rule.enabled).length;
  return (
    <div className="schedule-empty">
      {solving ? <Spinner /> : meta ? <CalendarX2 /> : <CalendarDays />}
      <h3>{solving ? "正在生成方案" : meta ? "没有找到可行方案" : candidates.length ? "准备生成课表" : "先选择要排的课程"}</h3>
      {meta ? (
        <>
          <p>{meta.infeasibleReason || "请检查时间冲突、教学班范围和硬规则。"}</p>
          {meta.analysis?.blockedCourses.map((item) => <p key={item.courseKey}>{item.courseName} · {item.detail}</p>)}
          {!!meta.analysis?.removableCourses.length && <p>移除其中任意一门即可排课 · {meta.analysis.removableCourses.map((c) => c.courseName).join("、")}</p>}
        </>
      ) : candidates.length > 0 && (
        <p>{candidates.length} 门候选课程 · 启用 {active} 条规则{unloaded > 0 && ` · 将先加载 ${unloaded} 门课的教学班`}</p>
      )}
      <div className="schedule-actions">
        {(!candidates.length || meta) && <Button variant="outline" onClick={() => goTo("candidates")}>选择候选课程</Button>}
        {candidates.length > 0 && <Button variant="outline" onClick={() => goTo("rules")}><SlidersHorizontal />调整规则</Button>}
        {candidates.length > 0 && !meta && <Button disabled={busy} onClick={() => app.schedule.solve().catch(app.showError)}><Wand2 />生成方案</Button>}
      </div>
    </div>
  );
}

function preferenceMeta(plan, first, rules, catalogs) {
  const preferences = plan.preferences || [];
  if (plan.index === 0) return "软规则综合最优";
  if (!preferences.length || !first.preferences?.length) return "与首选课程安排不同";
  const index = preferences.findIndex((item, i) => item.score !== first.preferences[i]?.score);
  if (index < 0) return "偏好相同，课程安排不同";
  const preference = preferences[index];
  const rule = rules.find((item) => item.id === preference.id);
  const spec = catalogs.rules.find((item) => item.type === rule?.type);
  return `${spec?.label || "偏好"} · ${preference.text}`;
}

function PlanStrip({ plans, selected, meta, occupied, busy, rules, catalogs }) {
  const app = useAppContext();
  const more = plans.length < meta.totalFamilies;
  const first = plans[0];
  return (
    <aside className="plan-strip" aria-label="可选方案">
      <div className="plan-strip-overview">
        <span>候选方案</span>
        <strong>{meta.totalFamilies}</strong>
        <small title={`${meta.totalSolutions} 个可行选班组合 · ${meta.solveMs} ms`}>
          {meta.truncated ? "已达到搜索上限" : `${meta.totalSolutions} 个选班组合`}
        </small>
      </div>
      <div className="plan-strip-scroll">
        {plans.map((plan) => {
          const { early, late, free } = timeSummary([...plan.items, ...occupied]);
          return (
            <Button key={plan.index} variant="ghost" className="plan-option" disabled={busy} aria-pressed={selected === plan.index}
              onClick={() => { state.schedule.selectedPlanIndex = plan.index; }}>
              <span className="plan-option-top">
                <strong>方案 {plan.index + 1}</strong>
                {selected === plan.index ? <Check /> : plan.index === 0 ? <span className="plan-first">首选</span> : null}
              </span>
              <span className="plan-option-stats">{plan.metrics.credits} 学分 · 早八 {early} · 晚课 {late} · 空 {free.length} 天</span>
              <small>{preferenceMeta(plan, first, rules, catalogs)}</small>
            </Button>
          );
        })}
        {more && (
          <Button size="sm" variant="outline" className="plan-more" disabled={busy}
            onClick={() => app.schedule.loadMorePlans().catch(app.showError)}>
            更多 · {plans.length}/{meta.totalFamilies}
          </Button>
        )}
      </div>
    </aside>
  );
}

function WeekSelect({ week, max, onChange }) {
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon-xs" aria-label="上一周" disabled={!week} onClick={() => onChange(week - 1)}><ChevronLeft /></Button>
      <Select value={week} onValueChange={onChange}>
        <SelectTrigger size="sm" className="w-auto min-w-24" aria-label="查看周次">
          <SelectValue>{(value) => value ? `第 ${value} 周` : "全学期"}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={0}>全学期</SelectItem>
          {Array.from({ length: max }, (_, i) => <SelectItem key={i} value={i + 1}>第 {i + 1} 周</SelectItem>)}
        </SelectPopup>
      </Select>
      <Button variant="ghost" size="icon-xs" aria-label="下一周" disabled={week >= max} onClick={() => onChange(week + 1)}><ChevronRight /></Button>
    </div>
  );
}

function Difference({ item, old, onInspect }) {
  const changes = [];
  if (old) {
    const before = meetingTimes(old);
    const after = meetingTimes(item);
    if (before !== after) changes.push(before + " → " + after);
    if (old.teacherName !== item.teacherName) {
      changes.push((old.teacherName || "教师待定") + " → " + (item.teacherName || "教师待定"));
    }
    if (!changes.length) {
      changes.push(old.sksj !== item.sksj ? old.sksj + " → " + item.sksj : old.classLabel + " → " + item.classLabel);
    }
  } else {
    changes.push("新增 " + meetingTimes(item));
  }
  return (
    <Button variant="ghost" className="changed-course" onClick={() => onInspect(item)}>
      <span className="course-dot" data-color={item.color} />
      <span>{item.courseName}</span>
      <span>{changes.join(" · ")}</span>
      <ChevronRight className="size-3.5" />
    </Button>
  );
}

function PlanFacts({ plan, occupied, week }) {
  const all = [...plan.items, ...occupied];
  const { early, late, free } = timeSummary(all, week);
  return (
    <div className="plan-facts">
      <div><span>排入课程</span><strong>{plan.metrics.courseCount}<small> 门</small></strong></div>
      <div><span>总学分</span><strong>{plan.metrics.credits}<small> 学分</small></strong></div>
      <div><span>早八</span><strong>{early}<small> 门</small></strong></div>
      <div><span>晚课</span><strong>{late}<small> 门</small></strong></div>
      <div><span>整天空闲</span><strong>{free.length}<small> 天</small></strong></div>
    </div>
  );
}

function PreferenceTrail({ plan, rules, catalogs }) {
  if (!plan.preferences?.length) return null;
  return (
    <div className="plan-preference-trail" aria-label="软规则比较结果">
      <span className="plan-preference-title">排序依据</span>
      {plan.preferences.slice(0, 6).map((preference, index) => {
        const rule = rules.find((item) => item.id === preference.id);
        const spec = catalogs.rules.find((item) => item.type === rule?.type);
        return (
          <span className="plan-preference-chip" key={preference.id}>
            <b>{index + 1}</b>
            {spec?.label || "偏好"}
            <small>{preference.text}</small>
          </span>
        );
      })}
    </div>
  );
}

function PlanPreview({ plan, first, courses, occupied, week, rules, catalogs }) {
  const [inspected, setInspected] = useState(null);
  const [compare, setCompare] = useState(false);
  const changed = new Set();
  const removed = [];
  if (plan.index !== first.index) {
    for (const item of first.items) {
      const next = plan.items.find((other) => item.courseKey === other.courseKey);
      if (!next) removed.push(item.courseName);
      else if (item.classNo !== next.classNo || item.jxbId !== next.jxbId) changed.add(item.courseKey);
    }
    for (const item of plan.items) {
      if (!first.items.some((other) => other.courseKey === item.courseKey)) changed.add(item.courseKey);
    }
  }
  const all = [...courses, ...occupied];
  const flexible = all.filter((item) => !item.slots.length);
  const changeCount = changed.size + removed.length;
  return (
    <div className="plan-preview">
      <div className="plan-cockpit">
        <PlanFacts plan={plan} occupied={occupied} week={week} />
        <PreferenceTrail plan={plan} rules={rules} catalogs={catalogs} />
      </div>
      <div className="plan-quality">
        <PlanNotes plan={plan} />
        {plan.index !== first.index && (
          <Button variant="outline" size="xs" aria-expanded={compare} onClick={() => setCompare(!compare)}>
            与首选相比 · {changeCount ? `${changeCount} 门不同` : "课程相同"}
            <ChevronRight className={compare ? "rotate-90" : ""} />
          </Button>
        )}
      </div>
      {compare && (
        <div className="plan-changes">
          {courses.filter((item) => changed.has(item.courseKey)).map((item) => (
            <Difference key={item.courseKey} item={item} old={first.items.find((other) => other.courseKey === item.courseKey)}
              onInspect={setInspected} />
          ))}
          {removed.length > 0 && <span>未排入 {removed.join("、")}</span>}
        </div>
      )}
      <div className={cx("plan-stage", week === null && "is-list")}>
        {week === null ? <PlanCourses plan={plan} items={all} changed={changed} /> : (
          <>
            <div className="plan-calendar-panel">
              <div className="plan-panel-heading">
                <div><strong>周课表</strong><small>{week ? `第 ${week} 周` : "全学期"}</small></div>
                <span>{all.length} 门课中 {all.length - flexible.length} 门有时段</span>
              </div>
              <div className="plan-calendar"><SlotGrid items={all} week={week} onInspect={setInspected} changed={changed} /></div>
              {flexible.length > 0 && (
                <div className="plan-difference"><span>无固定时段</span>
                  {flexible.map((item) => <Button key={item.courseKey} variant="secondary" size="xs" onClick={() => setInspected(item)}>{item.courseName}</Button>)}
                </div>
              )}
            </div>
            <aside className="plan-course-rail" aria-label="方案课程">
              <div className="plan-panel-heading">
                <div><strong>课程清单</strong><small>{courses.length} 门待排{courses.length < all.length ? `，${occupied.length} 门已占用` : ""}</small></div>
              </div>
              <PlanCourses plan={plan} items={all} changed={changed} compact />
            </aside>
          </>
        )}
      </div>
      {inspected && <CourseDetails plan={plan} item={inspected} onClose={() => setInspected(null)} />}
    </div>
  );
}

export function PlansTab({ busy }) {
  const snap = useSnapshot(state);
  const { schedule } = snap;
  const { plans, planMeta: meta, selectedPlanIndex, candidates, catalogs } = schedule;
  const [week, setWeek] = useState(0);
  const [list, setList] = useState(false);
  if (!plans.length) return <EmptyPlans schedule={schedule} busy={busy} />;

  const plan = plans[selectedPlanIndex];
  const colors = new Map(candidates.map((course, index) => [course.key, index % 8]));
  const courses = plan.items.map((item) => ({ ...item, color: colors.get(item.courseKey) }));
  const fixed = new Set(meta.rules.rules
    .filter((rule) => rule.type === "include_selected" && rule.enabled)
    .flatMap((rule) => rule.params.statuses));
  const occupied = snap.timetable.entries
    .filter((entry) => fixed.has(entryStatus(entry)) && !candidates.some((course) => course.kchId === entry.kchId))
    .map((entry) => ({ ...entry, color: "fixed", fixed: true, isCurrent: true, credits: entry.creditValue,
      currentStatus: entryStatus(entry), courseKey: "fixed-" + (entry.jxbId || entry.kchId),
      courseName: entry.name, classLabel: entry.classNo }));

  return (
    <div className="plans-tab">
      <PlanStrip plans={plans} selected={plan.index} meta={meta} occupied={occupied} busy={busy}
        rules={meta.rules.rules} catalogs={catalogs} />
      <section className="plan-view">
        <header className="plan-heading">
          <div className="plan-title">
            <span>{plan.index === 0 ? "推荐方案" : "备选方案"} · {plan.index + 1} / {meta.totalFamilies}</span>
            <h2>方案 {plan.index + 1}</h2>
            <p>{preferenceMeta(plan, plans[0], meta.rules.rules, catalogs)}</p>
          </div>
          <div className="schedule-actions">
            {plan.preferences?.length > 0 && <PreferenceComparison plan={plan} plans={plans} catalogs={catalogs} rules={meta.rules.rules} />}
            {!list && <WeekSelect week={week} max={catalogs.maxWeek} onChange={setWeek} />}
            <Button size="sm" variant="outline" onClick={() => setList(!list)}>
              {list ? <><CalendarDays />周课表</> : <><List />课程清单</>}
            </Button>
          </div>
        </header>
        <PlanPreview key={meta.planId + ":" + plan.index + ":" + list} plan={plan} first={plans[0]} courses={courses}
          occupied={occupied} week={list ? null : week} rules={meta.rules.rules} catalogs={catalogs} />
      </section>
    </div>
  );
}

import { useState } from "react";
import { useSnapshot } from "valtio";
import { Check, ChevronDown, ChevronRight, FolderTree, ListPlus, Pin, RefreshCw, Trash2 } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";
import { cx } from "../../shared/utils.js";
import { CurrentMark, entryStatus, ImportTimetable, statusLabels } from "./ExistingCourses.jsx";

function labelFor(item) {
  const no = String(item.classNo ?? "");
  return item.classLabel || (no.length > 12 ? "…" + no.slice(-6) : no || "班号未定");
}

function matchesEntry(item, entry) {
  return (entry.jxbId && (entry.jxbId === item.jxbId || entry.jxbId === item.classNo))
    || (entry.doJxbId && entry.doJxbId === item.doJxbId) || (entry.classNo && entry.classNo === item.classNo);
}

function ClassList({ course, current, busy }) {
  const app = useAppContext();
  const pinned = course.pinnedClassNos;
  const currentByClass = new Map();
  for (const item of course.classes) {
    const entry = current.find((row) => matchesEntry(item, row));
    if (entry) currentByClass.set(item, entry);
  }
  const ordered = [...currentByClass.keys(), ...course.classes.filter((item) => !currentByClass.has(item))];
  function pin(no, checked) {
    const next = checked ? [...pinned, no] : pinned.filter((id) => id !== no);
    app.schedule.updateCandidate({ key: course.key, pinnedClassNos: next }).catch(app.showError);
  }
  const missing = pinned.filter((no) => !course.classes.some((item) => item.classNo === no));
  return (
    <div className="candidate-classes">
      {course.classes.length > 0 && (
        <div className="class-pin-tip"><Pin />{pinned.length ? "仅从勾选的教学班中排课" : "勾选可限定教学班，留空时全部参与排课"}</div>
      )}
      {current.filter((entry) => !course.classes.some((item) => matchesEntry(item, entry))).map((entry) => (
        <div key={entry.jxbId || entry.classNo} className="class-pin-tip"><CurrentMark status={entryStatus(entry)} />{labelFor(entry)} {entry.teacherName} · {entry.sksj || "时间待定"}</div>
      ))}
      {ordered.map((item) => {
        const no = String(item.classNo ?? "");
        const chosen = currentByClass.get(item);
        const full = item.capacity != null && item.selectedCount != null && Number(item.capacity) <= Number(item.selectedCount);
        return (
          <label key={item.jxbId || item.doJxbId || no} className={cx("candidate-class", chosen && "is-current", chosen && entryStatus(chosen) === "pending" && "is-pending")}>
            <Checkbox aria-label={`限定教学班 ${labelFor(item)} ${item.teacherName}`} checked={pinned.includes(no)}
              disabled={busy || !no} onCheckedChange={(checked) => pin(no, checked)} />
            <span className="grid min-w-0 gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <span title={no}>{labelFor(item)}</span>
                {item.teacherName || "教师待定"}{chosen && <CurrentMark status={entryStatus(chosen)} />}
              </span>
              <span className="text-xs text-muted-foreground">{item.sksj || "无固定时段"}{item.location && " · " + item.location}</span>
            </span>
            <span title="已选人数 / 容量" className={full && !chosen ? "text-warning-foreground" : "text-muted-foreground"}>
              {item.selectedCount ?? "?"} / {item.capacity ?? "?"}
            </span>
          </label>
        );
      })}
      {!!course.classes.length && missing.map((no) => (
        <div key={no} className="class-pin-tip text-warning-foreground">已限定的班号 {no} 暂无数据
          <Button size="xs" variant="outline" disabled={busy} onClick={() => pin(no, false)}>解除限定</Button>
        </div>
      ))}
      {!course.classesLoaded && <Button variant="outline" size="xs" disabled={busy}
        onClick={() => app.schedule.loadClasses().catch(app.showError)}>加载待排课程的教学班</Button>}
    </div>
  );
}

function CandidateRow({ course, current, busy, enforceRequired }) {
  const app = useAppContext();
  const [open, setOpen] = useState(false);
  const pinned = course.pinnedClassNos.length;
  const statuses = [...new Set(current.map(entryStatus))];
  const Chevron = open ? ChevronDown : ChevronRight;
  const required = enforceRequired && course.required;
  return (
    <div>
      <div className={cx("candidate-line", statuses.includes("selected") && "is-current", statuses.includes("pending") && "is-pending", open && "is-open")}>
        <Button variant="ghost" className="candidate-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Chevron className="size-4 text-muted-foreground" />
          <span className="grid min-w-0 gap-1 text-left">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate" title={course.courseName}>{course.courseName}</span>
              {statuses.map((status) => <CurrentMark key={status} status={status} />)}
            </span>
            <span className="candidate-subline">
              <span>{course.kchId}</span>
              {current.map((entry) => <span key={entry.jxbId || entry.classNo} title={entry.classNo}>{labelFor(entry)} {entry.teacherName}</span>)}
            </span>
          </span>
        </Button>
        <span>{course.credits}<span className="candidate-unit"> 学分</span></span>
        <Button size="xs" variant="ghost" className="candidate-scope" onClick={() => setOpen(!open)} aria-expanded={open}>
          {pinned > 0 ? <><Pin className="size-3" />限定 {pinned} 班</> : course.classesLoaded ? `全部 ${course.classCount} 班` : course.classesLoadedAt ? "暂无班级" : "待加载"}
        </Button>
        <label className="candidate-required" title={enforceRequired ? "关闭后，该课程可以跳过" : "硬规则中已允许跳过所有课程"}>
          <Switch aria-label={course.courseName + " 必须排入"} disabled={busy || !enforceRequired} checked={required}
            onCheckedChange={(checked) => app.schedule.updateCandidate({ key: course.key, required: checked }).catch(app.showError)} />
          <span>{required ? "必选" : "可选"}</span>
        </label>
        <Button variant="ghost" size="icon-xs" className="schedule-remove" disabled={busy} aria-label={"移除 " + course.courseName}
          onClick={() => app.schedule.removeCandidate(course.key).catch(app.showError)}><Trash2 /></Button>
      </div>
      {open && <ClassList course={course} current={current} busy={busy} />}
    </div>
  );
}

export function CandidateTab({ busy }) {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const { schedule, timetable } = snap;
  const { candidates, rules } = schedule;
  const [statusFilter, setStatusFilter] = useState(null);
  const unloaded = candidates.filter((course) => !course.classesLoaded).length;
  const stale = candidates.filter((course) => course.stale).length;
  const inPool = new Set(candidates.map((course) => course.kchId));
  const current = timetable.entries;
  const byStatus = Object.keys(statusLabels).map((status) => {
    const ids = new Set(current.filter((entry) => entryStatus(entry) === status).map((entry) => entry.kchId));
    return { status, courses: candidates.filter((course) => ids.has(course.kchId)) };
  });
  const filtered = byStatus.find(({ status, courses }) => status === statusFilter && courses.length);
  const enforceRequired = rules.rules.some((rule) => rule.type === "one_class_per_course" && rule.enabled);
  const visible = filtered?.courses || candidates;
  const credits = candidates.reduce((total, course) => total + course.credits, 0);
  const includes = app.tree.buildSelectionRule().includes;
  const checked = new Set(includes.map((item) => item.kchId));
  const remaining = current.filter((item) => !inPool.has(item.kchId));
  const treeAction = checked.size ? () => app.schedule.addFromSelection().catch(app.showError) : () => app.tree.switchTab("tree");

  return (
    <div className="candidate-tab">
      <div className="schedule-actions candidate-tools">
        <ImportTimetable busy={busy} disabled={!current.length} />
        <Button size="sm" variant="outline" disabled={busy} onClick={treeAction}>
          {checked.size ? <><ListPlus />加入勾选的 {checked.size} 门课</> : <><FolderTree />去课程树勾选</>}
        </Button>
        {!!candidates.length && <>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => app.schedule.loadClasses(!unloaded).catch(app.showError)}>
            <RefreshCw />{unloaded ? `加载教学班 (${unloaded})` : "刷新教学班"}
          </Button>
          <Button size="sm" variant="ghost" className="ms-auto text-muted-foreground" disabled={busy}
            onClick={() => app.schedule.clearCandidates().catch(app.showError)}><Trash2 />清空</Button>
        </>}
      </div>
      <div className="candidate-body">
        <div className="candidate-stats">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{candidates.length} 门候选</strong>
            <span>{Math.round(credits * 100) / 100} 学分</span>
            {!!stale && <span className="text-warning-foreground">{stale} 门数据超过 10 分钟</span>}
            {byStatus.map(({ status, courses }) => courses.length > 0 && (
              <Button key={status} size="xs" variant="ghost" aria-pressed={statusFilter === status}
                className={cx("current-filter", status === "pending" && "is-pending")}
                onClick={() => setStatusFilter(statusFilter === status ? null : status)}>
                {statusFilter === status && <Check />}{statusLabels[status]} {courses.length} 门
              </Button>
            ))}
          </div>
          <span>当前课表 {timetable.currentCredit} / {timetable.maxCredit} 学分</span>
        </div>
        {schedule.status && <div className="candidate-feedback" role="status">{schedule.loading && <Spinner />}{schedule.status}</div>}
        {!!candidates.length && (
          <div className="candidate-table">
            <div className="candidate-line candidate-heading">
              <span>课程 / 当前教学班</span><span>学分</span><span>教学班范围</span><span>排课要求</span>
            </div>
            {visible.map((course) => <CandidateRow key={course.key} course={course} busy={busy} enforceRequired={enforceRequired}
              current={current.filter((entry) => entry.kchId === course.kchId)} />)}
          </div>
        )}
        {!candidates.length && !remaining.length && (
          <div className="schedule-empty">
            <FolderTree /><h3>还没有候选课程</h3>
            <p>可从课程树勾选整门课，也可以只选其中几个教学班。</p>
          </div>
        )}
        {remaining.length > 0 && !filtered && (
          <section className="candidate-preview">
            <h3>当前课表 · 待加入候选</h3>
            <div className="candidate-table">
              {remaining.map((entry) => (
                <div className="current-preview-row" key={entry.jxbId || entry.kchId}>
                  <CurrentMark status={entryStatus(entry)} /><strong>{entry.name}</strong><span>{labelFor(entry)} {entry.teacherName}</span>
                  <span className="ms-auto">{entry.creditValue} 学分</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

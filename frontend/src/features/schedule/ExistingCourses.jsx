import { useState } from "react";
import { useSnapshot } from "valtio";
import { CalendarPlus, ChevronDown, CircleCheck, Clock3 } from "lucide-react";
import { state } from "../../app/state.js";
import { useAppContext } from "../../app/app-context.jsx";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "../../components/ui/dialog";
import { cx } from "../../shared/utils.js";

export const statusLabels = { selected: "已选", pending: "初选" };
const statuses = Object.keys(statusLabels);

export function entryStatus(entry) {
  return String(entry.sxbj ?? "1") === "1" ? "selected" : "pending";
}

export function CurrentMark({ status, fixed = false }) {
  const pending = status === "pending";
  const Icon = pending ? Clock3 : CircleCheck;
  return (
    <span className={cx("schedule-current", pending && "is-pending")} title={pending ? "初选，等待筛选" : "已选上"}>
      <Icon />{statusLabels[status] || "课表中"}{fixed && "占用"}
    </span>
  );
}

export function StatusPicker({ value, onChange, mode }) {
  const snap = useSnapshot(state);
  const inPool = new Set(snap.schedule.candidates.map((course) => course.kchId));
  const [expanded, setExpanded] = useState({});
  const timetable = snap.timetable.entries;
  const entries = timetable.filter((entry) => {
    if (mode === "import") return true;
    return inPool.has(entry.kchId) === (mode === "keep_current");
  });
  return (
    <div className="status-picker">
      {statuses.map((status) => {
        const courses = entries.filter((entry) => entryStatus(entry) === status);
        const count = new Set(courses.map((entry) => entry.kchId || entry.name)).size;
        const total = new Set(timetable.filter((entry) => entryStatus(entry) === status).map((entry) => entry.kchId || entry.name)).size;
        const checked = value.includes(status);
        const label = status === "pending" ? "初选课程（待筛选）" : "已选课程";
        return (
          <div className="status-range" key={status}>
            <div className="flex items-center justify-between gap-2">
              <label className="flex flex-1 cursor-pointer items-center gap-2 py-1">
                <Checkbox checked={checked} aria-label={label} onCheckedChange={(next) => {
                  onChange(next ? [...value, status] : value.filter((item) => item !== status));
                }} />
                {label}
              </label>
              <Button size="xs" variant="ghost" disabled={!count} aria-expanded={!!expanded[status]}
                aria-label={`查看${label} ${count} 门`} onClick={() => setExpanded({ ...expanded, [status]: !expanded[status] })}>
                {count} 门<ChevronDown className={expanded[status] ? "rotate-180" : ""} />
              </Button>
            </div>
            {mode !== "import" && count !== total && (
              <p className="ps-6 text-xs text-muted-foreground">
                {mode === "keep_current" ? `共 ${total} 门，${count} 门参与重排` : `共 ${total} 门，已扣除候选中的 ${total - count} 门`}
              </p>
            )}
            {expanded[status] && courses.map((item, index) => (
              <div className="status-course" key={item.doJxbId || item.jxbId || index}>
                <span>{item.name}{mode === "import" && inPool.has(item.kchId) && " · 已在候选"}</span>
                <small>{[item.teacherName, item.sksj || "无固定时段"].filter(Boolean).join(" · ")}</small>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

export function ImportTimetable({ busy, disabled }) {
  const app = useAppContext();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(statuses);
  const { entries } = useSnapshot(state.timetable);
  const canImport = entries.some((entry) => selected.includes(entryStatus(entry)));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={disabled || busy} />}>
        <CalendarPlus />导入当前课表
      </DialogTrigger>
      <DialogPopup closeProps={{ "aria-label": "关闭" }}>
        <DialogHeader>
          <DialogTitle className="text-base">导入当前课表</DialogTitle>
          <DialogDescription>勾选要参与排课的课程，点击门数查看明细。</DialogDescription>
        </DialogHeader>
        <DialogPanel plain className="overflow-y-auto">
          <StatusPicker value={selected} onChange={setSelected} mode="import" />
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>取消</DialogClose>
          <Button disabled={!canImport || busy} onClick={() => {
            app.schedule.addFromTimetable(selected).then(() => setOpen(false)).catch(app.showError);
          }}>导入候选</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

import { useState } from "react";
import { CurrentMark } from "./ExistingCourses.jsx";
import { ChevronRight, MapPin, Users } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { cx } from "../../shared/utils.js";

export function CourseDetails({ item, plan, onClose }) {
  const reasons = plan.explanations?.[item.courseKey] || [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPopup closeProps={{ "aria-label": "关闭" }}>
        <DialogHeader>
          <DialogTitle className="pe-5 text-base">{item.courseName}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="grid gap-4 text-sm">
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span title={item.classNo}>{item.classLabel}</span>
              <span>{item.teacherName || "教师待定"}</span>
              <span>{item.credits} 学分</span>
              {item.isCurrent && <CurrentMark status={item.currentStatus} fixed={item.fixed} />}
            </div>
            <p>{item.sksj || "无固定时段"}</p>
            <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <MapPin className="size-4" />{item.location || "地点待定"}
              {!item.fixed && <><Users className="ms-3 size-4" />{item.selectedCount ?? "?"} / {item.capacity ?? "?"}</>}
            </p>
          </div>
          {!!item.alternates?.length && (
            <div className="grid gap-2">
              <h3 className="font-medium">备选教学班</h3>
              {item.alternates.map((alt) => (
                <p key={alt.classNo} className="text-xs text-muted-foreground">
                  <span title={alt.classNo}>{alt.classLabel}</span> · {alt.teacherName} · {alt.sksj || "无固定时段"}
                </p>
              ))}
            </div>
          )}
          {reasons.length > 1 && (
            <div className="grid gap-2 border-t pt-4">
              <h3 className="font-medium">教学班选择依据</h3>
              {reasons.map(({ classNo, classLabel, reason, selected }, index) => (
                <div className="flex items-start gap-3 text-xs" key={index}>
                  <span title={classNo} className="w-16 shrink-0 truncate">{classLabel || classNo || "无班号"}</span>
                  <span className={selected ? "text-success-foreground" : "text-muted-foreground"}>{reason}</span>
                </div>
              ))}
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function PlanCourses({ plan, items, changed, compact = false }) {
  const [inspected, setInspected] = useState(null);
  return (
    <div className={cx("plan-courses", compact && "is-compact")}>
      {items.map((item) => (
        <Button variant="ghost" className={cx("plan-course", compact && "is-compact")} key={item.courseKey} onClick={() => setInspected(item)}>
          <span className="course-dot" data-color={item.color} />
          <span className="grid min-w-0 gap-1 text-left">
            <span className="flex flex-wrap items-center gap-2">
              {item.courseName}
              {item.isCurrent && <CurrentMark status={item.currentStatus} fixed={item.fixed} />}
              {changed?.has(item.courseKey) && <small className="text-info-foreground">与方案 1 不同</small>}
            </span>
            <small>{item.sksj || "无固定时段"}</small>
          </span>
          <span className="min-w-0 text-right">
            <span className="block truncate" title={item.classNo}>{item.classLabel} · {item.teacherName || "教师待定"}</span>
            <small className="block truncate">{item.location || "地点待定"}</small>
          </span>
          {!compact && (
            <span className="text-right">
              {item.credits} 学分
              {!item.fixed && <small className="block">{item.alternateCount ? `备选 ${item.alternateCount} 班` : "无备选"}</small>}
            </span>
          )}
          <ChevronRight className="text-muted-foreground" />
        </Button>
      ))}
      {inspected && <CourseDetails plan={plan} item={inspected} onClose={() => setInspected(null)} />}
    </div>
  );
}

export function PlanNotes({ plan }) {
  if (!plan.warnings.length && !plan.skipped.length) return null;
  return (
    <div className="plan-notes">
      {plan.skipped.length > 0 && <p>未排入 · {plan.skipped.map((course) => course.courseName).join("、")}</p>}
      {plan.warnings.map((warning) => <p key={warning} className="text-warning-foreground">{warning}</p>)}
    </div>
  );
}

import { useMemo } from "react";
import { Button } from "../../components/ui/button";
import { cx } from "../../shared/utils.js";
import { statusLabels } from "./ExistingCourses.jsx";
import { periods, weekdays } from "./time.js";

function weekBlocks(items, week) {
  const cells = weekdays.map(() => periods.map(() => []));
  for (const item of items) {
    for (const [w, d, p] of item.slots || []) {
      if (week && week !== w) continue;
      const cell = cells[d - 1]?.[p - 1];
      if (cell && !cell.includes(item)) cell.push(item);
    }
  }
  // 只合并相邻且课程集合相同的格子，分段周与重叠课程都可分别查看。
  const blocks = [];
  for (const [day, column] of cells.entries()) {
    let last;
    for (const [period, courses] of column.entries()) {
      if (!courses.length) {
        last = null;
        continue;
      }
      if (last && courses.length === last.courses.length && courses.every((item, i) => item === last.courses[i])) {
        last.span += 1;
      } else {
        last = { day, period, span: 1, courses };
        blocks.push(last);
      }
    }
  }
  return blocks;
}

export function SlotGrid({ items, week, onInspect, changed }) {
  const blocks = useMemo(() => weekBlocks(items, week), [items, week]);
  return (
    <div className="plan-week" aria-label={week ? `第 ${week} 周课表` : "全学期课表"}>
      <div className="week-axis week-label">节</div>
      {weekdays.map((day) => <div key={day} className="week-label">{day}</div>)}
      {periods.map((period) => (
        <div key={period} className="week-period" style={{ gridRow: period + 1 }}>
          <span className="week-axis">{period}</span>
          {weekdays.map((day) => <span key={day} />)}
        </div>
      ))}
      {blocks.map(({ day, period, courses, span }) => (
        <div key={`${day}-${period}`} className="week-block" style={{ gridRow: `${period + 2} / span ${span}`, gridColumn: day + 2 }}>
          {courses.map((item) => (
            <Button variant="ghost" key={item.courseKey} data-color={item.color}
              className={cx("week-course", changed.has(item.courseKey) && "is-different")}
              onClick={() => onInspect(item)} title={[item.courseName, item.teacherName, item.sksj, item.location].filter(Boolean).join(" · ")}>
              <span>{item.courseName}</span>
              {span >= 2 && courses.length === 1 && <small>{item.fixed ? statusLabels[item.currentStatus] + "占用" : item.teacherName || item.classLabel}</small>}
              {span >= 3 && courses.length === 1 && item.location && <small>{item.location}</small>}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}

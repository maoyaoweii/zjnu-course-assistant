import { describeTime, weekdays } from "./time.js";
import { statusLabels } from "./ExistingCourses.jsx";

export function ruleSummary(rule, spec, catalogs) {
  const params = rule.params;
  switch (rule.type) {
    case "prefer_free_slots":
    case "avoid_slots":
      return describeTime(params, catalogs.weeks);
    case "include_selected":
    case "avoid_selected":
    case "keep_current":
      return params.statuses.map((value) => statusLabels[value] + "课程").join("、");
    case "credit_cap":
    case "credits": {
      const { min, max, target } = params;
      if (target != null) return (spec.kind === "hard" ? "恰好 " : "接近 ") + target + " 学分";
      if (min != null && max != null) return `${min}–${max} 学分`;
      if (max != null) return `最多 ${max} 学分`;
      if (min != null) return `至少 ${min} 学分`;
      return spec.kind === "hard" ? "不限学分" : "学分越多越好";
    }
    case "capacity_min":
    case "capacity":
      return params.minimum == null ? "平均余量越多越好" : `至少剩余 ${params.minimum} 人`;
    case "free_days":
      return params.days.length ? params.days.map((day) => weekdays[day - 1]).join("、") : "整周内任意一天";
    default:
      if (params.prefer) {
        const hard = spec.kind === "hard";
        const preferred = params.prefer.length && (hard ? "只选 " : "优先 ") + params.prefer.join("、");
        const avoided = params.avoid.length && (hard ? "排除 " : "回避 ") + params.avoid.join("、");
        return [preferred, avoided].filter(Boolean).join(" · ");
      }
      return spec.hint;
  }
}

export function validationError(rule, spec, catalogs) {
  const params = rule.params;
  if (params.statuses && !params.statuses.length) return "请至少选择一种课程状态";
  if (rule.type === "capacity_min" && (params.minimum == null || params.minimum === "")) return "请填写最低余量";
  if (params.cells) {
    if (!params.cells.length) return "请选择至少一个时段";
    if (!catalogs.weeks.some((week) => week.value === params.weeks)) {
      for (const part of params.weeks.split(",")) {
        const [start, end = start] = part.trim().split("-").map(Number);
        if (!/^\d+(-\d+)?$/.test(part.trim()) || start < 1 || start > end || end > catalogs.maxWeek) {
          return `请填写 1 到 ${catalogs.maxWeek} 周内的周次，例如 1-6,9,11`;
        }
      }
    }
  }
  const lists = spec.params.filter((field) => field.kind === "textList");
  if (lists.length && !lists.some(({ key }) => /[^\s,，]/.test(String(params[key])))) return "请至少填写一项";
  return "";
}

import { allowPartial, failure } from "./transport.js";

export function scanStats(categories) {
  return {
    pages: 0, classes: 0, checked: 0, reused: 0, reasons: {}, issues: [],
    sources: categories.map(c => ({id:c.id, name:c.name, pages:0, courses:0, matched:0, checked:0, classes:0, directoryComplete:false, state:"pending"})),
  };
}
export function countReason(stats, message) {
  stats.reasons[message] = (stats.reasons[message] || 0) + 1;
}

export function reportPreviewIssue(io, stats, error, where) {
  if (!io.allowPartial || !allowPartial(error)) throw error;
  stats.issues.push(failure(error, where));
}

export function explainEmpty(scan, plan, removed) {
  if (scan.partial) {
    if (!scan.offered) return "部分大类未能读取，已查到的目录中没有课程。可单独重查未完成的大类。";
    if (!scan.matched) return "已读 " + scan.offered + " 门，暂未匹配当前条件。下方列出课名和原因，未查完的大类仍可能有课。";
    return "已核对的班级暂未通过当前条件。未查完的课程仍可能有余量。";
  }
  if (scan.table.currentCredit >= scan.table.maxCredit) return "已达到本轮学分上限。";
  if (plan.done) return "所选范围没有可自动补选的缺口，请核对上方分项。";
  if (!scan.offered) return scan.includeFull
    ? "本次查询包含满班，教务系统未返回课程。请确认选课大类和开放时间。"
    : "教务系统未返回有余量的课程。请确认选课大类和开放时间，或去选课中心取消余量限制后核对。";
  const reasons = rankedReasons(scan, plan);
  if (!scan.matched) {
    const top = reasons[0]?.[0];
    if (top === "未命中限定课名或课号") return "没有匹配的课名或课号。可缩短关键词，多个词用逗号分隔。";
    if (top === "命中排除词") return "课程被排除词过滤。请减少排除词后重试。";
    return "已读 " + scan.offered + " 门课程，均未通过课号、修读记录或分项检查。请核对下方原因与所选类别。";
  }
  if (removed.length && plan.skipped.some(s => s.reason === "已手动排除")) return "排除后暂无组合，可在下方恢复手动排除的班。";
  if (!scan.stats?.classes) return "匹配到了课程，但教务系统没有返回可选教学班。请在选课中心核对余量和开放时间。";
  const main = rankedReasons(scan, plan, true)[0]?.[0];
  return main ? "没有符合条件的教学班。主要原因是" + main + "。" : "本次未找到符合全部条件的教学班。";
}

export function rankedReasons(scan, plan, onlyClasses = false) {
  const counts = new Map(onlyClasses ? [] : Object.entries(scan.stats?.reasons || {}));
  for (const row of [...scan.ignored, ...plan.skipped]) {
    if (row.level === "course") continue; // already counted at catalogue level
    counts.set(row.reason, (counts.get(row.reason) || 0) + 1);
  }
  return [...counts].sort((a,b) => b[1] - a[1]);
}

// The directory, independently feasible classes and the proposed combination
// are three different sets. Keep source identity even when course IDs repeat.
const key = c => JSON.stringify([String(c.categoryId), String(c.kchId)]);
export function completion(scan, plan) {
  const rows = new Map();
  const sources = scan.stats.sources.map(source => ({
    ...source, rows:[], available:0, proposed:0,
  }));
  const byId = new Map(sources.map(source=>[String(source.id),source]));
  for (const record of scan.directory || []) {
    const item = {...record, ready:[], candidates:[], exclusions:new Set()};
    byId.get(String(record.course.categoryId))?.rows.push(item);
    rows.set(key(record.course),item);
  }
  const chosen = new Set(plan.chosen);
  const ready = [...plan.chosen, ...plan.available.filter(item=>!chosen.has(item))];
  for (const section of ready) {
    const source = byId.get(String(section.categoryId));
    if (!source) continue;
    source.available++;
    if (chosen.has(section)) source.proposed++;
    rows.get(key(section))?.ready.push(section);
  }
  for (const section of scan.sections) rows.get(key(section))?.candidates.push(section);
  for (const {section,reason,level} of [...scan.ignored,...plan.skipped]) {
    if (level !== "course") rows.get(key(section))?.exclusions.add(reason);
  }
  return {
    sources, ready, chosen,
    completed:sources.filter(s=>s.state==="complete").length,
    pending:sources.filter(s=>s.state==="pending").length,
    courses:new Set(ready.map(s=>String(s.kchId))).size,
  };
}

export function directoryStatus(record) {
  if (record.state === "filtered") return record.reason;
  if (record.state === "failed") return "班级核对失败 · " + record.reason;
  if (record.state !== "checked") return "已匹配，尚未核对教学班";
  if (record.ready.length) return "符合当前条件 " + record.ready.length + " 个班";
  return [...record.exclusions].join("、") || (record.count ? "未通过当前筛选条件" : "当前无可选教学班");
}

// Only mark a requirement as affected if its corresponding source failed.
// A failed major catalogue doesn't make a completed general elective unknown.
export function groupCoverage(group,scan) {
  const applicable = scan.stats.sources.filter(source => {
    if (group.kind === "art") return source.name === "通识选修课";
    if (group.kind === "core") return /通识选修课|通识核心|核心通识/.test(source.name);
    if (group.kind === "sports") return /体育分项|大学体育|公共体育|^体育课?$/.test(source.name);
    return true;
  });
  if (!applicable.length) return "outside";
  if (applicable.some(s=>!s.directoryComplete)) return "partial";
  if (scan.directory.some(r=>r.course.groupId === group.id && ["pending","failed"].includes(r.state))) return "partial";
  return "complete";
}

export function stoppedPreview(scan, issue = null) {
  if (!scan || !(scan.offered || scan.stats.sources.some(s=>s.state==="complete"))) return null;
  const sources = scan.stats.sources.map(s => ["reading","checking"].includes(s.state) ? {...s,state:"stopped"} : s);
  const issues = issue ? [...scan.stats.issues, issue] : scan.stats.issues;
  return {...scan, partial:true, stopped:!issue, stats:{...scan.stats,sources,issues}};
}

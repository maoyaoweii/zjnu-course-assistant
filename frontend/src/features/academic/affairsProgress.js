// Local-only, aggregate-only import. Never keep event names, remarks or the clipboard text.
const psychology = /^(?:心理测试|心理团体|心理班会|心理讲座[、,，]培训|院心理健康教育活动|心理类竞赛|学院特色心理立项活动|心理服务体验)$/;
export function recognizedHours(text) {
  const rows = String(text || "").replace(/\r/g, "").split("\n").map(r => r.split("\t").map(c => c.trim()));
  const header = rows.find(r => r.includes("活动类型") && r.includes("学时认定"));
  const type = header ? header.indexOf("活动类型") : 2;
  const hours = header ? header.indexOf("学时认定") : 7;
  const status = header ? header.indexOf("审核状态") : 5;
  const time = header ? header.indexOf("申请时间") : 3;
  const name = header ? header.indexOf("活动主题") : 1;
  if (Math.min(name, time, status) < 0) return null;
  let total = 0, count = 0, skipped = 0;
  const seen = new Set();
  for (const row of rows) {
    if (row.length === 1 || row.includes("学时认定")) continue;
    if (row.length !== (header?.length || 8) || !row[name] || !/^20\d\d[-/]\d{1,2}[-/]\d{1,2}/.test(row[time])
        || !psychology.test(row[type]) || !/^(无需审核|已通过|审核通过|通过)$/.test(row[status])
        || !/^\d{1,3}(?:\.\d{1,2})?$/.test(row[hours])) {
      skipped++;
      continue;
    }
    const id = JSON.stringify([row[name], row[time], row[type]]);
    if (seen.has(id)) { skipped++; continue; }
    seen.add(id);
    count++;
    total += Number(row[hours]);
  }
  return count ? { count, total: Number(total.toFixed(2)), skipped } : null;
}

export function gap(value, target, integer = false) {
  const valid = s => (integer ? /^\d{1,5}$/ : /^\d{1,5}(?:\.\d{1,2})?$/).test(String(s));
  if (!valid(value) || !valid(target) || Number(target) === 0) return null;
  return Math.max(0, Number((Number(target) - Number(value)).toFixed(2)));
}

export function goalProgress(value, target, integer = false) {
  const left = gap(value, target, integer);
  if (left === null) return { left, percent: null };
  const percent = Math.min(100, Number(value) * 100 / Number(target));
  return { left, percent };
}

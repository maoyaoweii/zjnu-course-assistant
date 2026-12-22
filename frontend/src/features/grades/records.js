export const statuses = {
  passed: "已通过", failed: "未通过", recorded: "已记分", unknown: "待核对",
};

export const scoreBands = ["90–100", "80 分段", "70 分段", "60 分段", "低于 60", "非百分制", "未提供成绩"];

function scoreBand(row) {
  const value = row.scoreValue;
  if (value == null) return row.score ? scoreBands[5] : scoreBands[6];
  return scoreBands[value >= 90 ? 0 : value >= 80 ? 1 : value >= 70 ? 2 : value >= 60 ? 3 : 4];
}

export function termLabel(row) {
  const term = /^\d+$/.test(row.term) ? `第${row.term}学期` : row.term;
  return [row.academicYear, term].filter(Boolean).join(" ") || "学期未知";
}

export const fields = {
  semester: row => termLabel(row) + (row.termUncertain ? "（待核对）" : ""),
  nature: row => row.courseNature || "性质未知",
  credits: row => row.creditValue == null ? "学分未知" : row.creditValue + " 学分",
  score: scoreBand,
};

export function filterRows(rows, filters) {
  const words = (filters.query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (Object.entries(fields).some(([key, get]) => filters[key] && filters[key] !== get(row))) return false;
    if (!words.length) return true;
    const search = [row.name, row.kch, row.kchId, row.courseNature, row.examType, row.score,
      fields.credits(row), termLabel(row), statuses[row.statusType]].join(" ").toLowerCase();
    return words.every(word => search.includes(word));
  });
}

function preferred(row, previous) {
  for (const key of ["scoreValue", "gradePoint", "creditValue"]) {
    const diff = (row[key] ?? -1) - (previous[key] ?? -1);
    if (diff) return diff > 0;
  }
  return false;
}

function weighted(rows, key) {
  let sum = 0, credits = 0, count = 0;
  for (const row of rows) {
    if (!(row.creditValue > 0) || !Number.isFinite(row[key])) continue;
    sum += row.creditValue * row[key];
    credits += row.creditValue;
    count++;
  }
  return { count, credits: Number(credits.toFixed(6)), value: credits > 0 ? sum / credits : null };
}

// Preserve every attempt for inspection. Only aggregate the best result per course
// in the current selection, so narrowing to one semester shows that semester's attempt.
export function summarize(rows) {
  const best = new Map();
  const omitted = new Map();
  const codes = new Map(rows.filter(row => row.kchId && row.kch && row.kchId !== row.kch)
    .map(row => [row.kchId, row.kch]));
  let repeats = 0;
  for (const row of rows) {
    const key = codes.get(row.kchId) || row.kch || row.kchId;
    if (!key || !["passed", "failed", "recorded"].includes(row.statusType)) {
      omitted.set(row, !key ? "缺课程号" : "状态待核对");
      continue;
    }
    const old = best.get(key);
    if (!old) {
      best.set(key, row);
      continue;
    }
    repeats++;
    const replace = preferred(row, old);
    omitted.set(replace ? old : row, "重复修读");
    if (replace) best.set(key, row);
  }
  const selected = [...best.values()];
  return {
    count: selected.length, repeats, omitted,
    gpa: weighted(selected, "gradePoint"), average: weighted(selected, "scoreValue"),
  };
}

function quote(value) {
  const raw = String(value ?? "").replace(/[\r\n\t]+/g, " ");
  const safe = /^\s*[=+@\-＝＋＠－]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function gradesCsv(rows, omitted, source) {
  const lines = [["数据来源", "课程号", "课程名称", "学年学期", "课程性质", "学分", "成绩", "绩点", "状态", "备注", "排除原因"]];
  for (const row of rows) {
    lines.push([source, row.kch || row.kchId, row.name,
      fields.semester(row), row.courseNature,
      row.creditValue, row.score, row.gradePoint, statuses[row.statusType], row.examType,
      omitted.get(row) || (!(row.creditValue > 0) ? "无有效学分" : "")]);
  }
  return "\uFEFF" + lines.map(line => line.map(quote).join(",")).join("\r\n");
}

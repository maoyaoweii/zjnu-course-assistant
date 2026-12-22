import { defaultTerm } from "../term/week.js";
import { asCredit, academicCreditSummary } from "./credits.js";

export function planLeaves(nodes) {
  if (!academicCreditSummary(nodes)) return [];
  const root = nodes.find(n => asCredit(n.requiredCredit) > 0);
  const leaves = [];
  function collect(node) {
    if (node.name?.trim() === "待删除") return;
    if (node.isLeaf) leaves.push(node);
    else (node.children || []).forEach(collect);
  }
  collect(root);
  // Read unmet groups first, so partial results still identify the important gaps.
  return leaves.sort((a, b) => Number(a.passed) - Number(b.passed) ||
    ((asCredit(b.requiredCredit) || 0) - (asCredit(b.earnedCredit) || 0)) -
    ((asCredit(a.requiredCredit) || 0) - (asCredit(a.earnedCredit) || 0)));
}

const number = value => Number(value.toFixed(6));
const sum = items => number(items.reduce((a, b) => a + b.amount, 0));
const nameOf = course => (course.name || "").normalize("NFKC").trim().replace(/\s+/g, "");

// The live UI follows school time. Explicit dates are local calendar dates.
export function currentTerm(now) {
  if (!now) {
    const { year, term } = defaultTerm();
    return +year * 10 + +term;
  }
  const month = now.getMonth() + 1;
  const year = now.getFullYear() - (month < 9 ? 1 : 0);
  return year * 10 + (month >= 2 && month < 9 ? 2 : 1);
}

export function actualTerm(course) {
  // The service can put a suggested year or semester into these same fields.
  if (course.termUncertain) return null;
  const clean = value => String(value ?? "").normalize("NFKC").replace(/\s+/g, "");
  const year = clean(course.academicYear).match(/^(\d{4})(?:[-–—~/至](\d{4}))?(?:学年)?$/);
  const term = clean(course.term).match(/^第?([12一二上下])(?:学期)?$/);
  if (!year || !term || (year[2] && Number(year[2]) !== Number(year[1]) + 1)) return null;
  return Number(year[1]) * 10 + ("1一上".includes(term[1]) ? 1 : 2);
}

function termGroups(studying, current, excluded) {
  const groups = new Map();
  for (const course of studying) {
    const id = course.termId ?? (course.alsoSelected ? "selected" : null);
    if (!groups.has(id)) {
      const year = Math.floor(id / 10);
      const label = id === "selected" ? "实际学期待确认" : id === null ? "实际学期待确认" :
        year + "–" + (year + 1) + " 学年 · 第" + (id % 10 === 1 ? "一" : "二") + "学期";
      const period = id === "selected" ? "本轮已选" : id === null ? "未知" : id < current ? "往期" : id > current ? "后续学期" : "本学期";
      groups.set(id, { id, label, period, courses: [] });
    }
    groups.get(id).courses.push(course);
  }
  const order = group => group.id === "selected" ? current + 0.5 : (group.id ?? 0);
  return [...groups.values()].sort((a, b) => order(b) - order(a)).map(group => {
    const counted = group.courses.filter(c => !excluded.has(c.key));
    return { ...group, credits: sum(counted), included: counted.length };
  });
}

export function projectCredits(status, loaded, entries = [], { now, excluded = new Set(), lessons = [] } = {}) {
  const summary = academicCreditSummary(status.nodes);
  if (!summary) return null;
  const leaves = planLeaves(status.nodes);
  const records = new Map();
  const byName = new Map();
  const warnings = new Set();
  let missing = 0;
  const level = { passed: 5, substituted: 4, studying: 3, not_started: 2 };
  for (const leaf of leaves) {
    const courses = loaded[leaf.id];
    if (!Array.isArray(courses)) {
      missing++;
      continue;
    }
    for (const c of courses) {
      // Passed requirement groups often list every alternative language or track.
      if (c.statusType === "not_started" && (leaf.passed === true || asCredit(leaf.requiredCredit) === 0)) continue;
      const key = String(c.kchId || c.kch || nameOf(c));
      const amount = asCredit(c.creditValue ?? c.creditText);
      if (!key || amount === null) {
        warnings.add((c.name || leaf.name) + " 的课程信息不完整");
        continue;
      }
      const past = records.get(key);
      if (past && past.amount !== amount) warnings.add(c.name + " 在不同分项的学分不一致");
      const termId = c.statusType === "studying" ? actualTerm(c) : null;
      const newer = past?.statusType === "studying" && termId !== null && termId > (past.termId ?? 0);
      if (!past || newer || (level[c.statusType] || 0) > (level[past.statusType] || 0)) {
        records.set(key, { key, name: c.name, group: leaf.name, amount, statusType: c.statusType, nature: c.courseNature, termId });
      }
      if (nameOf(c)) {
        if (!byName.has(nameOf(c))) byName.set(nameOf(c), new Set());
        byName.get(nameOf(c)).add(key);
      }
    }
  }
  // An actual timetable is stronger evidence than the plan's recommended term.
  for (const lesson of lessons) {
    const keys = byName.get(nameOf(lesson));
    const code = String(lesson.code || "").trim();
    const key = code || (keys?.size === 1 ? [...keys][0] : null);
    const record = records.get(key);
    if (record?.statusType === "studying" && record.termId === null && nameOf(record) === nameOf(lesson)) {
      record.termId = currentTerm(now);
      record.fromTimetable = true;
    }
  }
  const selected = new Set();
  let overlap = 0;
  for (const entry of entries) {
    if (String(entry.sxbj) !== "1") continue;
    const names = byName.get(nameOf(entry));
    const key = records.has(String(entry.kchId)) ? String(entry.kchId) : names?.size === 1 ? [...names][0] : null;
    const match = records.get(key);
    if (!match || (asCredit(entry.creditValue) !== null && match.amount !== asCredit(entry.creditValue))) {
      warnings.add(entry.name + " 尚未匹配培养方案，未额外计分");
      continue;
    }
    if (selected.has(key)) continue;
    selected.add(key);
    if (match.statusType === "studying") {
      match.alsoSelected = true;
      overlap++;
    } else if (match.statusType === "not_started") match.statusType = "selected";
    else if (["passed", "substituted"].includes(match.statusType)) warnings.add(entry.name + " 已修或替代，不重复计分");
    else warnings.add(entry.name + " 的修读状态需核实，未额外计分");
  }
  const unique = [...records.values()];
  const studying = unique.filter(c => c.statusType === "studying");
  const studyTerms = termGroups(studying, currentTerm(now), excluded);
  const studyCredits = sum(studying.filter(c => !excluded.has(c.key)));
  const additional = unique.filter(c => c.statusType === "selected");
  const future = unique.filter(c => c.statusType === "not_started" && /必修/.test(c.nature || ""));
  const uncertain = studying.filter(c => !c.alsoSelected && (c.termId == null || c.termId < currentTerm(now)));
  const reviewCredits = sum(uncertain.filter(c => !excluded.has(c.key)));
  const count = status.summary?.planStudyingCourses;
  if (count != null && studying.length !== count) warnings.add("教务汇总在修 " + count + " 门，当前明细匹配 " + studying.length + " 门");
  return { earned: summary.earned, required: summary.required, studying, additional, future, overlap, missing,
    warnings: [...warnings], studyTerms, studyCredits, reviewCredits, newCredits: sum(additional),
    subtotal: number(summary.earned + studyCredits + sum(additional)) };
}

export function withFuture(projection, chosen) {
  const planned = sum(projection.future.filter(c => chosen.has(c.key)));
  const total = number(projection.subtotal + planned);
  return { planned, total, gap: number(Math.max(0, projection.required - total)) };
}

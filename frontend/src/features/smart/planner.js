import { maxJieci, maxWeek } from "../../shared/constants.js";
import { rustSearch } from "./plannerKernel.js";
import { isOnlineClass, matchesTimeSlots, validateSlots } from "./slots.js";
import { selectionRestriction } from "./needs.js";

const trim = value => String(value ?? "").trim();
// Operations rotate across reads. Manual exclusions follow the same course
// and teaching section, never another class in the same course.
export const exclusionKey = s => trim(s?.jxbId)
  ? JSON.stringify([trim(s.kchId), trim(s.jxbId)]) : trim(s?.doJxbId);
const normalized = value => trim(value).normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
const numeric = value => typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))
  ? Number(value) : NaN;

// Use the same six-decimal precision as the server's timetable.
function units(value) {
  const amount = numeric(value);
  const scaled = Math.round(amount * 1e6);
  return Number.isSafeInteger(scaled) && amount >= 0 && Math.abs(scaled / 1e6 - amount) < 1e-9 ? scaled : NaN;
}

export function timeFilterIssue(filters) {
  const { allowedDays = [], blockedDays = [], blockedPeriods = [], preferredDay = 0 } = filters;
  const valid = (items, max) => Array.isArray(items) &&
    items.every(n => Number.isInteger(n) && n >= 1 && n <= max);
  if (!valid(allowedDays, 7) || !valid(blockedDays, 7)) return "星期请从周一到周日中选择。";
  if (!valid(blockedPeriods, maxJieci)) return "避开节次请在第 1 至 " + maxJieci + " 节中选择。";
  if (!Number.isInteger(preferredDay) || preferredDay < 0 || preferredDay > 7)
    return "优先星期请选周一到周日，或不指定。";
  if (preferredDay && ((allowedDays.length && !allowedDays.includes(preferredDay)) || blockedDays.includes(preferredDay)))
    return "优先星期必须在允许范围内，且不能是已避开的星期。";
  if (allowedDays.length && allowedDays.every(day => blockedDays.includes(day)))
    return "允许的星期已全部避开，请调整上课日。";
  return validateSlots(filters);
}

function timeOf(row) {
  const times = new Set(), days = new Set(), periods = new Set();
  let complete = (row?.timeComplete === undefined || row.timeComplete === true) && Array.isArray(row?.slots) && row.slots.length > 0 &&
    !/(待定|未排|暂未|待通知|^--$)/.test(trim(row?.sksj));
  for (const slot of Array.isArray(row?.slots) ? row.slots : []) {
    if (!Array.isArray(slot) || slot.length !== 3 || !slot.every(Number.isInteger)) {
      complete = false;
      continue;
    }
    const [w, d, p] = slot;
    if (w < 1 || w > maxWeek || d < 1 || d > 7 || p < 1 || p > maxJieci) {
      complete = false;
      continue;
    }
    times.add((w * 8 + d) * (maxJieci + 1) + p);
    days.add(d);
    periods.add(p);
  }
  // The school can send multiple meetings. A partial parse must not look like a free day.
  for (const [, day] of normalized(row?.sksj).matchAll(/(?:星期|周)([一二两三四五六日天七1-7])/g)) {
    const number = Number(day) || "一二三四五六日".indexOf(day.replace("两", "二").replace(/[天七]/, "日")) + 1;
    if (!days.has(number)) complete = false;
  }
  return { times, days, periods, complete };
}

function identities(row) {
  const codes = new Set([row?.kchId, row?.courseNo, row?.code, row?.kch].map(normalized).filter(Boolean));
  const name = normalized(row?.courseName || row?.name);
  return [
    ...Array.from(codes, code => "course/" + code),
    ...(name ? ["name/" + name] : []),
    ...[row?.jxbId, row?.doJxbId].map(trim).filter(Boolean).map(id => "class/" + id),
  ];
}

function occupied(table) {
  const ids = new Set(), times = new Set();
  let unknownTimeCount = 0, knownCredits = 0;
  for (const field of ["selectedCourseIds", "selectedClassIds", "selectedDoJxbIds"]) {
    const prefix = field === "selectedCourseIds" ? "course/" : "class/";
    for (const value of table?.[field] || []) if (trim(value))
      ids.add(prefix + (field === "selectedCourseIds" ? normalized(value) : trim(value)));
  }
  for (const row of table?.entries || []) {
    // Pending selections occupy the same resources as confirmed ones.
    for (const id of identities(row)) ids.add(id);
    const time = timeOf(row);
    if (!time.complete) unknownTimeCount++;
    for (const key of time.times) times.add(key);
    knownCredits += units(row?.creditValue ?? row?.creditText) || 0;
  }
  return { ids, times, unknownTimeCount, knownCredits };
}

function intersects(keys, used) {
  for (const key of keys) if (used.has(key)) return true;
  return false;
}

// Every member must still be needed. For a 1-credit gap a single 2-credit
// section is fine, but a 2-credit section plus any extra section is not.
function nextGroup(item, groups) {
  if (!item.limit) return null;
  const before = groups.get(item.group);
  const sum = (before?.sum ?? 0) + item.cost;
  const min = Math.min(before?.min ?? Infinity, item.cost);
  if (item.cost === 0 || sum - min >= item.limit) return false;
  return { sum, min, gain: Math.min(sum, item.limit) - (before?.sum ?? 0) };
}

const priorityOrder = (a, b) => b.priority - a.priority || b.preferred - a.preferred ||
  b.seats - a.seats || a.cost - b.cost || a.index - b.index;
const better = (a, b) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

function optimize(items, maxCount, budget) {
  const byCourse = new Map();
  for (const item of items) {
    if (!byCourse.has(item.course)) byCourse.set(item.course, []);
    byCourse.get(item.course).push(item);
  }
  const bundles = Array.from(byCourse.values(), choices => ({
    choices: choices.sort(priorityOrder), cost: choices.reduce((min, row) => Math.min(min, row.cost), Infinity),
  })).sort((a, b) => a.cost - b.cost || a.choices.length - b.choices.length || priorityOrder(a.choices[0], b.choices[0]));

  let best = [], high = [0, 0, 0, 0, 0], approximate = false;
  const used = new Set(), groups = new Map(), picked = [];
  function consider(score) {
    if (!better(score, high)) return;
    high = score;
    best = picked.slice();
  }
  function add(item, score, group) {
    for (const key of item.keys) used.add(key);
    if (group) groups.set(item.group, group);
    picked.push(item);
    return [score[0] + 1, score[1] + (group?.gain || 0), score[2] + item.priority,
      score[3] + item.preferred, score[4] + item.seats];
  }

  // Seed the bounded search with several complete, valid arrangements.
  const constrained = bundles.flatMap(b => b.choices);
  for (const list of [constrained, [...items].sort(priorityOrder), [...items].sort((a, b) => a.cost - b.cost || priorityOrder(a, b))]) {
    let score = [0, 0, 0, 0, 0], remaining = budget;
    for (const item of list) {
      if (picked.length >= maxCount) break;
      if (item.cost > remaining || intersects(item.keys, used)) continue;
      const group = nextGroup(item, groups);
      if (group === false) continue;
      score = add(item, score, group);
      remaining -= item.cost;
    }
    consider(score);
    used.clear();
    groups.clear();
    picked.length = 0;
  }

  // The kernel explores the same bounded search tree using dense keys. Recheck
  // any strictly better result with the original JS constraints before using it.
  const native = rustSearch(bundles, maxCount, budget, high);
  if (native) {
    let score = [0, 0, 0, 0, 0], remaining = budget;
    for (const index of native.indices) {
      const item = constrained[index];
      if (!item || item.cost > remaining || intersects(item.keys, used)) break;
      const group = nextGroup(item, groups);
      if (group === false) break;
      score = add(item, score, group);
      remaining -= item.cost;
    }
    if (!native.indices.length || (picked.length === native.indices.length && better(score, high))) {
      consider(score);
      return { best: best.sort(priorityOrder), approximate: native.approximate, solver: "rust" };
    }
    used.clear();
    groups.clear();
    picked.length = 0;
  }

  // Each course contributes at most one section. Bound both recursive depth
  // and work per call so a large catalog cannot freeze the UI.
  let work = 80000;
  function search(index, remaining, score) {
    if (--work < 0) { approximate = true; return; }
    consider(score);
    if (picked.length >= maxCount || index >= bundles.length ||
      picked.length + bundles.length - index < best.length || remaining < bundles[index].cost) return;
    for (const item of bundles[index].choices) {
      if (--work < 0) { approximate = true; return; }
      if (item.cost > remaining || intersects(item.keys, used)) continue;
      const previous = groups.get(item.group);
      const group = nextGroup(item, groups);
      if (group === false) continue;
      search(index + 1, remaining - item.cost, add(item, score, group));
      picked.pop();
      for (const key of item.keys) used.delete(key);
      if (group) {
        if (previous) groups.set(item.group, previous);
        else groups.delete(item.group);
      }
      if (approximate) return;
    }
    search(index + 1, remaining, score);
  }
  if (bundles.length > 200) approximate = true;
  else search(0, budget, [0, 0, 0, 0, 0]);
  return { best: best.sort(priorityOrder), approximate, solver: "js" };
}

function evaluate(sections, timetable, options) {
  const input = Array.isArray(sections) ? sections : [];
  const reasons = new Map(), eligible = [];
  const table = occupied(timetable);
  for (const row of options.previous || []) for (const id of identities(row)) table.ids.add(id);
  const excluded = new Set(Array.from(options.excluded || [], trim));
  const timeIssue = timeFilterIssue(options);
  const allowedDays = new Set(timeIssue ? [] : options.allowedDays);
  const blockDays = new Set(timeIssue ? [] : options.blockedDays), blockPeriods = new Set(timeIssue ? [] : options.blockedPeriods);
  const teachers = trim(options.preferredTeacher).split(/[，,、;；\s]+/u).map(normalized).filter(Boolean);
  const cap = units(timetable?.maxCredit);
  const current = Math.max(units(timetable?.currentCredit), table.knownCredits);
  const schoolBudget = cap - current;
  const count = numeric(options.maxCourses ?? 0);
  const personal = units(options.maxCredits ?? 0);
  const maxCount = count || Infinity;
  // Encode both preferences in the existing JS and Wasm score. One more
  // preferred-day course outweighs every possible preferred-teacher match.
  const dayWeight = Math.min(maxCount, input.length) + 1;
  const budget = Math.min(schoolBudget, personal || Infinity);
  const invalid = !Number.isFinite(schoolBudget) || !Array.isArray(timetable?.entries)
    ? "课表或学分上限待确认" :
    !Number.isSafeInteger(count) || count < 0 || !Number.isFinite(personal) ? "本次选课上限无效" : timeIssue;

  input.forEach((section, index) => {
    const skip = reason => reasons.set(index, reason);
    if (invalid) return skip(invalid);
    const course = trim(section?.kchId), submit = trim(section?.doJxbId);
    if (!course || !submit || !normalized(section?.courseName)) return skip("课程或教学班信息不完整");
    if (excluded.has(submit) || excluded.has(exclusionKey(section))) return skip("已手动排除");
    const ids = identities(section);
    if (intersects(ids, table.ids)) return skip("同课或同名课程已选或待筛选");
    const restriction = selectionRestriction(section);
    if (restriction) return skip(restriction);
    if (options.onlineOnly && !isOnlineClass(section)) return skip("未确认是网课");
    if (options.timeSlots?.length && !matchesTimeSlots(section, options)) return skip("未命中所选课表时段");
    const cost = units(section.creditValue ?? section.creditText);
    if (!Number.isFinite(cost)) return skip("学分待确认");
    const capacity = numeric(section.capacity), selected = numeric(section.selectedCount);
    if (![capacity, selected].every(x => Number.isSafeInteger(x) && x >= 0)) return skip("容量或已选人数待确认");
    if (capacity <= selected) return skip("教学班已满");
    const { times, days, periods, complete } = timeOf(section);
    if (!complete) return skip("时间或周次待确认");
    if (allowedDays.size && [...days].some(day => !allowedDays.has(day))) return skip("有上课时段不在允许的星期内");
    if (intersects(days, blockDays) || intersects(periods, blockPeriods)) return skip("不符合空闲日或节次要求");
    if (intersects(times, table.times)) return skip("与已选或待筛课程时间冲突");
    if (cost > schoolBudget) return skip("超出教务剩余学分");
    if (cost > budget) return skip("超出本次学分上限");
    const group = trim(section.groupId);
    const limit = group && Object.hasOwn(options.groupLimits || {}, group) ? units(options.groupLimits[group]) : 0;
    if (limit && cost === 0) return skip("不能补足该分组学分");
    const preferred = (days.has(options.preferredDay) ? dayWeight : 0) +
      Number(teachers.some(name => normalized(section.teacherName).includes(name)));
    const priority = Number.isFinite(section.priority) ? section.priority : 0;
    eligible.push({ index, section, course, ids, times, keys: [...ids, ...times], cost,
      group, limit, priority, preferred, seats: capacity - selected });
  });

  return { input, reasons, eligible, table, maxCount, budget, schoolBudget };
}

// Availability checks are independent of the combination search. A valid
// alternative can be shown without claiming it fits together with other rows.
export function individualChoices(sections, timetable, options = {}) {
  return evaluate(sections, timetable, options).eligible.map(item => item.section);
}

export function planSections(sections, timetable, options = {}) {
  const { input, reasons, eligible, table, maxCount, budget, schoolBudget } = evaluate(sections, timetable, options);
  const { best, approximate, solver } = optimize(eligible, maxCount, budget);
  const chosenIndices = new Set(best.map(item => item.index));
  const used = new Set(), groups = new Map();
  let spent = 0;
  for (const item of best) {
    for (const key of item.keys) used.add(key);
    spent += item.cost;
    if (item.limit) groups.set(item.group, nextGroup(item, groups));
  }
  for (const item of eligible) {
    if (chosenIndices.has(item.index)) continue;
    const reason = intersects(item.ids, used) ? "同课或同名课程已有入选班级" :
      intersects(item.times, used) ? "与本次组合中的其他课程时间冲突" :
      nextGroup(item, groups) === false ? "同组学分已覆盖或可由更少课程满足" :
      best.length >= maxCount ? "已达到本次门数上限" :
      spent + item.cost > schoolBudget ? "超出教务剩余学分" :
      spent + item.cost > budget ? "超出本次学分上限" : "当前组合未采用";
    reasons.set(item.index, reason);
  }
  const skipped = input.flatMap((section, index) => reasons.has(index) ? [{ section, reason: reasons.get(index) }] : []);
  return { chosen: best.map(item => item.section), available: eligible.map(item => item.section),
    skipped, approximate, solver, unknownTimeCount: table.unknownTimeCount };
}


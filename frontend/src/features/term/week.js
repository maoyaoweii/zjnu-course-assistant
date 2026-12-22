import { maxWeek, maxJieci } from "../../shared/constants.js";

// 校历以周一为一周的第一天，包括实践周。
// https://www.zjnu.edu.cn/2026/0528/c11111a555345/page.htm
export const schoolCalendar = {
  "2026-1": "2026-09-07",
  "2026-2": "2027-02-22",
};

const dayMs = 86400000;
export function schoolDate(time = Date.now()) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}

export function defaultTerm(date = schoolDate()) {
  const month = Number(date.slice(5, 7));
  const year = Number(date.slice(0, 4)) - (month < 9 ? 1 : 0);
  return { year: String(year), term: month >= 2 && month < 9 ? "2" : "1" };
}

export const addDays = (iso, days) => new Date(Date.parse(iso) + days * dayMs).toISOString().slice(0, 10);
export const monthDay = iso => Number(iso.slice(5, 7)) + "月" + Number(iso.slice(8)) + "日";
export const dateKey = termId => "jwxt.week.monday." + termId;

export function validMonday(value, termId) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value).getUTCDay() !== 1 || addDays(value, 0) !== value) return false;
  const [year, term] = termId.split("-");
  return term === "1"
    ? value >= year + "-08-01" && value <= year + "-10-31"
    : value >= (+year + 1) + "-01-01" && value <= (+year + 1) + "-04-30";
}

export function readMonday(termId) {
  try {
    const saved = localStorage.getItem(dateKey(termId));
    if (validMonday(saved, termId)) return saved;
  } catch { /* Preferences may be disabled by the browser. */ }
  return schoolCalendar[termId] || "";
}

export function weekOf(monday, date = schoolDate(), lastWeek = maxWeek) {
  const week = Math.floor((Date.parse(date) - Date.parse(monday)) / (7 * dayMs)) + 1;
  return week >= 1 && week <= lastWeek ? week : 0;
}

// Reject partial matches: unknown expressions stay visible for manual checking.
export function parsePeriods(label) {
  const periods = new Set();
  if (/\d\s+\d/.test(String(label).normalize("NFKC"))) return [];
  for (const part of String(label).normalize("NFKC").replace(/\s/g, "").split(/[,、;]/)) {
    const m = part.match(/^第?(\d{1,2})(?:节?[-~–—至]第?(\d{1,2}))?节?$/);
    if (!m) return [];
    const first = Number(m[1]), last = Number(m[2] || first);
    if (first < 1 || first > last || last > maxJieci) return [];
    for (let i = first; i <= last; i++) periods.add(i);
  }
  const blocks = [];
  for (const value of [...periods].sort((a, b) => a - b)) {
    const prev = blocks[blocks.length - 1];
    if (prev && prev.end + 1 === value) prev.end = value;
    else blocks.push({ start: value, end: value });
  }
  return blocks;
}

export function arrangeWeek(items, week) {
  const pending = [], scheduled = [];
  const days = Array.from({ length: 7 }, () => []);
  for (const item of items) {
    if (week && item.weeks.length && !item.weeks.includes(week)) continue;
    const times = parsePeriods(item.periods);
    if (!Number.isInteger(item.weekday) || item.weekday < 1 || item.weekday > 7 || !item.weeks.length || !times.length) {
      pending.push(item);
      continue;
    }
    scheduled.push(item);
    for (const slot of times) days[item.weekday - 1].push({ item, ...slot });
  }
  // Put collisions side by side in the data, then stack inside one grid area.
  // Transitive overlaps (1-2, 2-3, 3-4) must not paint over one another.
  const groups = days.map(entries => {
    entries.sort((a, b) => a.start - b.start || a.end - b.end);
    const list = [];
    for (const entry of entries) {
      const prev = list[list.length - 1];
      if (!prev || entry.start > prev.end) {
        list.push({ start: entry.start, end: entry.end, slots: [entry] });
      } else {
        prev.slots.push(entry);
        prev.end = Math.max(prev.end, entry.end);
      }
    }
    return list;
  });
  return { pending, scheduled, days, groups };
}

export function calendarNote(id, monday, week) {
  if (!monday || monday !== schoolCalendar[id]) return "";
  const notes = {
    "2026-1": {
      1: "本专科实践周，请留意学院安排。",
      2: "9 月 20 日按周五上课，请核对调课通知。",
      3: "9 月 25 日至 27 日中秋放假。",
      4: "10 月 1 日至 7 日国庆放假。",
      5: "10 月 1 日至 7 日国庆放假，10 月 10 日按周二上课。",
      18: "期末考试周，请同时查看考试安排。",
      19: "期末考试周，请同时查看考试安排。",
    },
    "2026-2": {
      17: "期末考试周，请同时查看考试安排。",
      18: "期末考试周，请同时查看考试安排。",
      19: "实践周，请留意学院安排。",
    },
  };
  return notes[id]?.[week] || "";
}

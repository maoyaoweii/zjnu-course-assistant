export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export const periods = Array.from({ length: 13 }, (_, i) => i + 1);

export function formatPeriods(values) {
  const ranges = [];
  for (const value of values) {
    const prev = ranges.at(-1);
    if (prev && value === prev.end + 1) prev.end = value;
    else ranges.push({ start: value, end: value });
  }
  return ranges.map(({ start, end }) => start === end ? start : `${start}–${end}`).join("、");
}

export function describeTime({ cells, weeks }, options) {
  if (!cells?.length) return "未选择时段";
  const groups = new Map();
  weekdays.forEach((day, i) => {
    const hours = cells.filter(([d]) => d === i + 1).map(([, p]) => p).sort((a, b) => a - b);
    if (!hours.length) return;
    const key = hours.length === periods.length ? "全天" : formatPeriods(hours) + " 节";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(day);
  });
  const lines = [...groups].map(([time, days]) => {
    const label = days.length === weekdays.length ? "每天" : days.join("、");
    return label + " " + time;
  });
  if (weeks && weeks !== "all") {
    lines.unshift(options.find((option) => option.value === weeks)?.label || weeks + " 周");
  }
  return lines.join(" · ");
}

export function meetingTimes(item) {
  const slots = weekdays.map(() => new Set());
  for (const [, day, period] of item.slots) slots[day - 1]?.add(period);
  const times = slots.flatMap((hours, index) => {
    if (!hours.size) return [];
    const ranges = formatPeriods([...hours].sort((a, b) => a - b));
    return weekdays[index] + " " + ranges + " 节";
  });
  return times.join("、") || item.sksj || "无固定时段";
}

export function timeSummary(items, week) {
  const used = new Set();
  let early = 0;
  let late = 0;
  for (const item of items) {
    const slots = week ? item.slots.filter(([w]) => w === week) : item.slots;
    if (slots.some(([, , p]) => p <= 2)) early += 1;
    if (slots.some(([, , p]) => p >= 11)) late += 1;
    for (const [, day] of slots) used.add(day);
  }
  return { early, late, free: weekdays.filter((_, i) => !used.has(i + 1)) };
}

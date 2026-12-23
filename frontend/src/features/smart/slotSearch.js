// A request originating from another timetable starts a new search, never a
// submission. Keep the student's previous watch or an in-flight write intact.
export function requestSlot(state, slots, onlineOnly = false) {
  if (state.smartRunning || state.timetableSubmitting || state.timetableLoading ||
      state.schedule.executing || state.grabSubmitting) return false;
  state.activeTab = "smart";
  state.slotRequest = { slots, onlineOnly, session: state.bootstrap?.smartSession };
  return true;
}

export function slotDefaults(defaults, timeSlots, onlineOnly) {
  return {...defaults, mode:"slot", timeSlots, onlineOnly, strategy:"all", manual:true, maxCourses:"1"};
}

export function canRefilter(scan, before, next, stale) {
  if (!scan?.includeFull || scan.partial || stale || !scan.profile || Date.now() - scan.when > 45000) return false;
  return ["mode","category","groupId","query","exclude","kinds","audience","strategy"].every(k=>before[k]===next[k]);
}

export function toggleSlot(slots, day, period, multi) {
  if (!multi) return [[day,period]];
  if (slots.some(([d,p])=>d===day && p===period)) return slots.filter(([d,p])=>d!==day || p!==period);
  return [...slots.filter(([d,p])=>d!==day || (period && p)),[day,period]]
    .sort(([d,p],[e,q])=>d-e || p-q);
}

export function calendarCells(entries, proposed = [], week = 0) {
  const cells = new Map();
  for (const [items, planned] of [[entries,false],[proposed,true]]) {
    for (const row of items || []) {
      const label = row.name || row.courseName || "课程";
      for (const [w,d,p] of row.slots || []) {
        if (week && week !== w) continue;
        const key = d + "/" + p;
        if (!cells.has(key)) cells.set(key, []);
        const list = cells.get(key);
        if (!list.some(item => item.row === row)) list.push({label,planned,row});
      }
    }
  }
  return cells;
}

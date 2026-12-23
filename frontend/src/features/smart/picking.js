import { assemble, textKey } from "./engine.js";

// The school rotates doJxbId. Never transfer a manual choice to another
// class, another meeting or another teacher, even if the course has one seat.
export function pickKey(c) {
  if (!c?.jxbId || !c.kchId || !c.classNo) return "";
  return JSON.stringify([String(c.categoryId), c.kchId, c.jxbId, c.classNo,
    c.courseName, c.teacherName || "", c.location || "", c.sksj, c.remark || "", Number(c.creditValue),
    (c.slots || []).map(x => JSON.stringify(x)).sort()]);
}

export function manualPool(scan, form) {
  if (!form.manual || !scan || scan.partial || !scan.includeFull) return [];
  const seen = new Set(), full = new Set();
  // Evaluate all non-seat constraints with the same planner. A hypothetical
  // opening can only populate the picker; never send these copies to submit.
  const candidates = scan.sections.filter(c => {
    const key = pickKey(c);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const probe = candidates.map((c,i) => {
    const n = Number(c.capacity);
    if (Number.isSafeInteger(n) && n > 0 && /^\d+$/.test(String(c.selectedCount)) && Number(c.selectedCount) >= n) {
      full.add(i);
      return {...c, selectedCount:n-1};
    }
    return c;
  });
  const allowed = new Set(assemble({...scan, sections:probe},form).available);
  return candidates.flatMap((c,i) => allowed.has(probe[i]) ? [{c, key:pickKey(c), full:full.has(i)}] : [])
    .sort((a,b) => Number(a.full) - Number(b.full) ||
      Number(b.c.slots.some(s => s[1] === form.preferredDay)) - Number(a.c.slots.some(s => s[1] === form.preferredDay)));
}

export function matchPicker(row, term) {
  const c = row.c;
  return textKey([c.courseName,c.kchId,c.classNo,c.teacherName,c.location,c.sksj].join(" ")).includes(textKey(term));
}

export function selectedPlan(scan, form, removed, selected, previous = []) {
  if (!form.manual || scan.partial) return assemble(scan, form, removed, previous);
  const allowed = new Set(selected.filter(Boolean));
  const sections = scan.sections.filter(c => allowed.has(pickKey(c)));
  return assemble({...scan, sections}, form, [], previous);
}

export function manualComplete(choices, taken) {
  const used = new Set(taken.map(c => c.kchId));
  return choices.every(({c}) => used.has(c.kchId));
}

export function canRetryRead(e) {
  if ([401,403,409,429].includes(e?.status)) return false;
  return ["smart_busy","smart_network","smart_timeout"].includes(e?.code);
}

export const weekday = n => "周" + "一二三四五六日"[n-1];
export function daySummary(f) {
  return [(f.allowedDays.length ? "仅" + f.allowedDays.map(weekday).join("、") : "星期不限"),
    f.preferredDay ? weekday(f.preferredDay) + "优先" : ""].filter(Boolean).join(" · ");
}

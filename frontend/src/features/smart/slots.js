import { maxJieci, maxWeek, weekdayNames } from "../../shared/constants.js";

const validPair = pair => Array.isArray(pair) && pair.length === 2 &&
  Number.isInteger(pair[0]) && pair[0] >= 1 && pair[0] <= weekdayNames.length &&
  Number.isInteger(pair[1]) && pair[1] >= 0 && pair[1] <= maxJieci;

export function validateSlots({ mode, timeSlots = [], onlineOnly = false, allowedDays = [],
  blockedDays = [], blockedPeriods = [] } = {}) {
  if (typeof onlineOnly !== "boolean") return "请选择是否只看网课。";
  if (!Array.isArray(timeSlots) || !timeSlots.every(validPair))
    return "课表时段请选择周一至周日的全天或第 1 至 " + maxJieci + " 节。";
  if (!timeSlots.length) return mode === "slot" ? "按课表选课请至少选择一个时段或全天。" : "";
  const anyPeriod = new Set(blockedPeriods).size < maxJieci;
  if (!timeSlots.some(([day, period]) => (!allowedDays.length || allowedDays.includes(day)) &&
      !blockedDays.includes(day) && (period ? !blockedPeriods.includes(period) : anyPeriod)))
    return "所选课表时段均不在允许的星期内或已被避开，请调整星期或节次。";
  return "";
}

// Each pair is one cell. Comparing independent day and period sets would
// incorrectly turn Monday 3 + Friday 5 into a match for Monday 5.
export function matchesTimeSlots(c, { mode, timeSlots = [] } = {}) {
  if (!Array.isArray(timeSlots)) return false;
  if (!timeSlots.length) return mode !== "slot";
  if (c?.timeComplete === false || !Array.isArray(c?.slots)) return false;
  return c.slots.some(slot => Array.isArray(slot) && slot.length === 3 && slot.every(Number.isInteger) &&
    slot[0] >= 1 && slot[0] <= maxWeek && slot[2] >= 1 && slot[2] <= maxJieci &&
    timeSlots.some(pair => validPair(pair) && pair[0] === slot[1] && (!pair[1] || pair[1] === slot[2])));
}

export function slotSummary({ timeSlots = [] } = {}) {
  if (!Array.isArray(timeSlots)) return "";
  return weekdayNames.flatMap((day, index) => {
    const periods = new Set(timeSlots.filter(p => validPair(p) && p[0] === index + 1).map(p => p[1]));
    if (!periods.size) return [];
    if (periods.has(0) || periods.size === maxJieci) return [day + "全天"];
    return [day + "第" + [...periods].sort((a, b) => a - b).join("、") + "节"];
  }).join("、");
}

// Only inspect teaching metadata. A conflicting delivery mode takes priority
// over any platform mentioned elsewhere, including the catalogue label.
const online = /慕课|(?:^|[^联])网课|线上|^在线$|在线(?:开放)?(?:课|教学|授课|学习|上课)|网络(?:课|教学|授课|学习)|学习通|智慧树|超星尔雅|腾讯会议/u;
const contrary = /线下|面授|混合|混授|现场授课|(?:非|不是|不属于|不采用|不使用|不支持|不安排|不用|无)(?:纯|全|通过)?(?:线上|在线|网络|网课|慕课|MOOC|SPOC|学习通|智慧树|超星尔雅|腾讯会议|ONLINE)/iu;
export function isOnlineClass(c) {
  let positive = false;
  for (const label of [c?.categoryName, c?.courseName, c?.courseProperty, c?.courseFormat, c?.courseCategory,
    c?.location, c?.remark, c?.remarks, c?.xkbz]) {
    if (typeof label !== "string" || !label) continue;
    const text = label.normalize("NFKC"), compact = text.replace(/\s+/gu, "");
    if (contrary.test(compact) || /\b(?:OFFLINE|BLENDED|HYBRID|NOT\s+ONLINE)\b/iu.test(text)) return false;
    if (online.test(compact) || /\b(?:MOOCS?|SPOC|ONLINE)\b/iu.test(text)) positive = true;
  }
  return positive;
}

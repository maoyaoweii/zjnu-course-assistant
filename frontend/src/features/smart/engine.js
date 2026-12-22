import { kindLabels, relevantGroups } from "./requirements.js";
import { sportsAudience } from "../academic/sportsClasses.js";
import { buildNeeds, matchNeed } from "./needs.js";
import { planSections } from "./planner.js";
import { currentTerm } from "../academic/projection.js";

export const modes = { plan: "按培养方案", art: "艺术鉴赏", arts: "全部艺术素养", custom: "指定课程" };
export const defaults = {
  mode: "art", kinds: [], audience: "", groupId: "", category: "", query: "", exclude: "", preferredTeacher: "",
  maxCourses: "", maxCredits: "", blockedDays: [], blockedPeriods: [], strategy: "needed", duration: 30,
};
export const sumCredits = list => Number(list.reduce((s, c) => s + Number(c.creditValue ?? c.creditText), 0).toFixed(6));
export const textKey = s => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").toUpperCase();
export const keywords = s => s.split(/[\n,，、;；]+/).map(textKey).filter(Boolean);
export const artMode = mode => mode === "art" || mode === "arts";
export const stamp = table => table.entries.map(e => [e.kchId, e.classNo, e.sksj].map(v => String(v || "")).join("|")).sort();
export const signature = t => JSON.stringify([t?.currentCredit, t?.maxCredit, t?.entries ? stamp(t) : null]);
export const checked = (row, e) => String(row.kchId) === String(e.kchId) &&
  ((row.classNo && e.classNo && String(e.classNo) === String(row.classNo)) ||
   (!e.classNo && ((e.jxbId && row.jxbId === e.jxbId) || (e.doJxbId && row.doJxbId === e.doJxbId))));

export function validateFilters(f) {
  if (f.mode === "plan" && f.kinds != null && (!Array.isArray(f.kinds) || f.kinds.some(k => !Object.hasOwn(kindLabels,k))))
    throw Error("请选择有效的培养方案类别。");
  if (!Object.hasOwn(modes, f.mode)) throw Error("请选择筛选范围。");
  if (f.mode === "custom" && !keywords(f.query).length) throw Error("请指定要选的课程名或课程号，可用逗号分隔。");
  if (f.maxCourses !== "" && !/^[1-9]\d*$/.test(String(f.maxCourses))) throw Error("门数上限请填正整数，或留空。");
  if (f.maxCredits !== "" && !(Number(f.maxCredits) > 0 && Number.isFinite(Number(f.maxCredits)))) throw Error("学分上限请填写正数，或留空。");
}

export function validateTable(table) {
  if (!Array.isArray(table?.entries) || !Number.isFinite(table.maxCredit) || !Number.isFinite(table.currentCredit)
    || table.maxCredit <= 0 || table.currentCredit < 0) throw Error("未能确认已选课表或学分上限，已停止。");
  return table;
}

export async function readProfile(io) {
  io.note("正在核对培养方案、成绩和本学期课表…");
  const status = await io.get("/api/academic-status?tree_only=0");
  if (!status?.complete || status.partial) throw Error("培养方案明细不完整，请先在学业情况中刷新后重试。");
  const grades = await io.get("/api/grades");
  if (!Array.isArray(grades?.items) || grades.partial) throw Error("成绩不完整，暂时无法可靠排除已修课程。");
  const t = currentTerm();
  const year = String(Math.floor(t / 10)), term = String(t % 10);
  const cal = await io.get("/api/term-timetable?year=" + year + "&term=" + term);
  if (!Array.isArray(cal?.items) || String(cal.year) !== year || String(cal.term) !== term || cal.partial)
    throw Error("未能核对本学期在修记录，请刷新课表后重试。");
  return { status, grades: grades.items, lessons: cal.items, fallback: grades.source !== "transcript" };
}

export function scopeFor(f, categories, needs) {
  if (artMode(f.mode)) return categories.filter(c => c.name === "通识选修课");
  if (f.category !== "") return categories.filter(c => String(c.id) === f.category);
  if (f.mode === "plan") {
    const groups = relevantGroups(needs.groups, f);
    if (groups.length && groups.every(g => g.catalog)) {
      return categories.filter(c => groups.some(g => g.kind === "sports"
        ? /体育分项|大学体育|公共体育|^体育课?$/.test(c.name)
        : c.name === "通识选修课" || (g.kind === "core" && /通识核心|核心通识/.test(c.name))));
    }
  }
  return categories;
}

export function constraints(f, needs, excluded = [], previous = []) {
  const limited = f.strategy === "needed" && f.mode !== "custom";
  const relevant = relevantGroups(needs.groups, f);
  const groupLimits = limited ? Object.fromEntries(relevant.map(g => [g.id, g.remaining])) : {};
  const maxCourses = f.maxCourses === "" ? 0 : Number(f.maxCourses) - previous.length;
  const maxCredits = f.maxCredits === "" ? 0 : Number(f.maxCredits) - sumCredits(previous);
  const done = (f.maxCourses !== "" && maxCourses <= 0) || (f.maxCredits !== "" && maxCredits <= 0) ||
    ((limited || f.mode === "plan") && !relevant.length);
  return { ...f, excluded, groupLimits, maxCourses, maxCredits, done };
}

export function assemble(scan, f, excluded = [], previous = []) {
  const options = constraints(f, scan.needs, excluded, previous);
  const sections = options.done ? [] : f.mode !== "plan" ? scan.sections : scan.sections.filter(row => {
    if (f.category && String(row.categoryId) !== f.category) return false;
    const match = matchNeed(row, scan.needs, "plan", f.groupId, f.kinds);
    if (!match.ok || match.groupId !== row.groupId) return false;
    if (row.kind !== "sports") return true;
    const audience = sportsAudience(textKey(row.kchId), row.classNo);
    return !!audience && (audience === "不限" || audience === f.audience);
  });
  const plan = planSections(sections, scan.table, options);
  return { ...plan, done: options.done, credits: sumCredits(plan.chosen) };
}

export async function discover(io, f, categories, profile, previous = []) {
  validateFilters(f);
  const table = validateTable(await io.get("/api/timetable?refresh=1"));
  io.table(table);
  const needs = buildNeeds(profile.status, table, profile.grades, profile.lessons);
  if (!needs.complete) throw Error("无法确认培养方案或成绩明细，已停止筛选。");
  const scan = { table, needs, sections: [], ignored: [], offered: 0, matched: 0, fallback: profile.fallback };
  if (constraints(f, needs, [], previous).done || table.currentCredit >= table.maxCredit) return scan;
  const categoriesToRead = scopeFor(f, categories, needs);
  if (!categoriesToRead.length) throw Error("未找到对应选课入口，请先在选课中心刷新课程大类。");
  const include = keywords(f.query), exclude = keywords(f.exclude);
  const seen = new Set(), matched = [];
  for (const category of categoriesToRead) {
    let page = 1;
    for (;;) {
      io.note("正在查询" + category.name + " · 第 " + page + " 页");
      const data = await io.post("/api/courses/search", {
        categoryId: category.id, page, filters: { hasCapacity: ["1"], timeConflict: ["0"] },
      });
      if (!Array.isArray(data?.courses) || typeof data.hasMore !== "boolean" ||
        (data.categoryId != null && String(data.categoryId) !== String(category.id)) ||
        (data.page != null && Number(data.page) !== page)) throw Error("课程列表不完整，已停止。");
      for (const row of data.courses) {
        const key = category.id + "/" + row.kchId;
        if (!row.kchId || !row.courseName || seen.has(key)) continue;
        seen.add(key);
        scan.offered++;
        const course = { ...row, categoryId: category.id, categoryName: category.name };
        const search = textKey(course.courseName + "|" + course.kchId);
        if ((include.length && !include.some(k => search.includes(k))) || exclude.some(k => search.includes(k))) continue;
        const match = matchNeed(course, needs, f.mode, f.groupId, f.kinds);
        if (!match.ok) {
          if (include.length || /多个缺口|初级课|学分与/.test(match.reason) || (/同课号|同名/.test(match.reason) && f.mode !== "plan")) scan.ignored.push({ section: course, reason: match.reason });
          continue;
        }
        const group = needs.groups.find(g => g.id === match.groupId);
        const kind = group?.codeKinds?.[textKey(course.kchId)] || group?.kind;
        matched.push({ ...course, groupId: match.groupId, groupName: match.reason, kind,
          priority: kind === "required" ? 1 : 0 });
      }
      if (!data.hasMore) break;
      const next = Number(data.nextPage);
      if (!Number.isSafeInteger(next) || next <= page || next > 120) throw Error("课程分页异常，已停止。");
      page = next;
    }
  }
  scan.matched = matched.length;
  for (const [i, course] of matched.entries()) {
    io.note("核对教学班 " + (i+1) + "/" + matched.length + " · " + course.courseName);
    const data = await io.get("/api/classes?" + new URLSearchParams({category_id: course.categoryId, kch_id: course.kchId, refresh: 1}));
    if (!Array.isArray(data?.classes) || (data.kchId && data.kchId !== course.kchId)) throw Error("教学班详情不完整，请重新筛选。");
    if (!data.classes.length) scan.ignored.push({section: course, reason:"当前无可选教学班"});
    for (const row of data.classes) {
      const credit = row.creditValue ?? (String(row.creditText || "").trim() || course.creditValue);
      const item = { ...course, ...row, groupId: course.groupId, groupName: course.groupName, kind: course.kind, priority: course.priority, categoryName: course.categoryName, creditValue: Number(credit), categoryId: course.categoryId, kchId: course.kchId, courseName: course.courseName };
      const ignore = reason => scan.ignored.push({section: item, reason});
      if ((row.kchId && row.kchId !== course.kchId) || (row.courseName && row.courseName !== course.courseName) ||
        !row.classNo || !Number.isFinite(item.creditValue) || item.creditValue <= 0 ||
        (course.creditValue != null && Number(course.creditValue) !== item.creditValue)) {
        ignore("教学班标识或学分待核对");
      } else if (exclude.some(k => textKey(row.teacherName + "|" + row.classNo + "|" + row.location).includes(k))) {
        ignore("已按排除词过滤");
      } else if (f.mode === "plan" && course.kind === "sports") {
        const target = sportsAudience(textKey(course.kchId), row.classNo);
        if (!target) ignore("手册中未确认该体育班面向对象，请手动核对");
        else if (target !== "不限" && target !== f.audience) ignore("该班限" + target + "生，请核对体育班面向对象");
        else if (item.creditValue !== 1) ignore("体育课学分与手册不符");
        else scan.sections.push({ ...item, audience: target });
      } else if (f.mode === "plan" && course.kind === "core" && item.creditValue !== 2) {
        ignore("核心通识学分与手册不符");
      } else scan.sections.push(item);
    }
  }
  return scan;
}

// The server checks this exact lesson and the pre-operation timetable while holding the account lock.
export function payloadFor(c, table, session) {
  if (!session) throw Error("请用新版服务重新登录，再提交补选。");
  return { categoryId: c.categoryId, kchId: c.kchId, doJxbId: c.doJxbId, courseName: c.courseName,
    smartSelection: { session, classNo: String(c.classNo), sksj: c.sksj, teacherName: c.teacherName || "",
      creditValue: c.creditValue, location: c.location || "", currentCredit: table.currentCredit, enrolled: stamp(table) } };
}

export async function submitPlan(io, chosen, table, session) {
  const taken = [];
  for (const section of chosen) {
    io.ensure();
    const check = planSections([section], table, {});
    if (check.chosen.length !== 1) throw Error("课表或学分已变化，请重新筛选。");
    io.note("正在补选 " + section.courseName + " · " + section.classNo);
    const payload = payloadFor(section, table, session);
    let reply;
    try {
      reply = await io.choose(payload);
    } catch (error) {
      io.record(section, "uncertain", "未收到可核对的结果，请刷新已选课表");
      io.uncertain();
      throw error;
    }
    if (reply?.uncertain || !reply?.timetable || typeof reply.ok !== "boolean") {
      io.uncertain();
      io.record(section, "uncertain", "结果待核对，已停止");
      throw Error("本次结果待核对。请先刷新本轮已选，勿重复提交。");
    }
    let after;
    try { after = validateTable(reply.timetable); }
    catch (error) {
      io.uncertain();
      io.record(section, "uncertain", "未取得完整课表");
      throw error;
    }
    io.table(after);
    const entry = after.entries.find(e => checked(section, e));
    if (!reply.ok && !entry) {
      io.record(section, "failed", reply.message || "教务系统未接受");
      throw Error("教务系统未接受「" + section.courseName + "」，后续提交已停止。");
    }
    if (!reply.ok || !entry || !["0", "1"].includes(String(entry.sxbj))) {
      io.uncertain();
      io.record(section, "uncertain", "课表与响应不一致，请核对");
      throw Error("课表与响应不一致，后续提交已停止。");
    }
    if (String(entry.sxbj) === "0") {
      io.record(section, "pending", "已提交，等待校方筛选");
      throw Error("已有课程等待校方筛选，先核对结果再继续。");
    }
    io.record(section, "success", "已在课表确认");
    taken.push(section);
    if (after.maxCredit !== table.maxCredit || (entry.sksj && section.sksj && entry.sksj !== section.sksj) ||
        (entry.creditValue != null && Number(entry.creditValue) !== section.creditValue) ||
        JSON.stringify(stamp(after)) !== JSON.stringify([...stamp(table), ...stamp({ entries: [entry] })].sort()) ||
        Math.abs(after.currentCredit - table.currentCredit - section.creditValue) > 1e-5) {
      io.uncertain();
      throw Error("课表或合计学分出现其他变化，已暂停后续提交。");
    }
    table = after;
  }
  return { taken, table };
}


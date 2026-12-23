import { countReason, reportPreviewIssue, scanStats } from "./diagnostics.js";
import { kindLabels, relevantGroups } from "./requirements.js";
import { sportsAudience } from "../academic/sportsClasses.js";
import { buildNeeds, matchNeed, selectionRestriction } from "./needs.js";
import { individualChoices, planSections, timeFilterIssue } from "./planner.js";
import { currentTerm } from "../academic/projection.js";

export const modes = { plan: "按培养方案", art: "艺术鉴赏", arts: "全部艺术素养", custom: "指定课程", slot: "按课表选课" };
export const defaults = {
  mode: "art", kinds: [], audience: "", groupId: "", category: "", query: "", exclude: "", preferredTeacher: "",
  maxCourses: "", maxCredits: "", allowedDays: [], preferredDay: 0, blockedDays: [], blockedPeriods: [],
  timeSlots: [], onlineOnly: false, manual: false, strategy: "needed", duration: 30,
};
export const sumCredits = list => Number(list.reduce((s, c) => s + Number(c.creditValue ?? c.creditText), 0).toFixed(6));
export const textKey = s => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").toUpperCase();
export const keywords = s => s.split(/[\n,，、;；]+/).map(textKey).filter(Boolean);
export const artMode = mode => mode === "art" || mode === "arts";
// Keep the server's preflight format separate from local comparisons.
export const stamp = table => table.entries.map(e => [e.kchId, e.classNo, e.sksj].map(v => String(v || "")).join("|")).sort();
// A refresh rotates operation IDs, but must preserve each class and screening state.
const stableRows = entries => entries.map(e => JSON.stringify([
  e.kchId, e.classNo, e.jxbId, e.sksj, e.creditValue, String(e.sxbj),
])).sort();
export const signature = t => JSON.stringify([t?.currentCredit, t?.maxCredit, t?.entries ? stableRows(t.entries) : null]);
export const checked = (row, e) => String(row.kchId) === String(e.kchId) &&
  (!row.jxbId || !e.jxbId || String(row.jxbId) === String(e.jxbId)) &&
  ((row.classNo && e.classNo && String(e.classNo) === String(row.classNo)) ||
   (!e.classNo && ((e.jxbId && row.jxbId === e.jxbId) || (e.doJxbId && row.doJxbId === e.doJxbId))));

export function validateFilters(f) {
  if (f.mode === "plan" && f.kinds != null && (!Array.isArray(f.kinds) || f.kinds.some(k => !Object.hasOwn(kindLabels,k))))
    throw Error("请选择有效的培养方案类别。");
  if (!Object.hasOwn(modes, f.mode)) throw Error("请选择筛选范围。");
  if (!["needed", "all"].includes(f.strategy)) throw Error("请选择按需补足或全部符合。");
  const issue = timeFilterIssue(f);
  if (issue) throw Error(issue);
  if (f.mode === "custom" && !keywords(f.query).length) throw Error("请指定要选的课程名或课程号，可用逗号分隔。");
  if (f.maxCourses !== "" && !/^[1-9]\d*$/.test(String(f.maxCourses))) throw Error("门数上限请填正整数，或留空。");
  if (f.maxCredits !== "" && !(Number(f.maxCredits) > 0 && Number.isFinite(Number(f.maxCredits)))) throw Error("学分上限请填写正数，或留空。");
}

export function validateTable(table) {
  if (!Array.isArray(table?.entries) || table.partial || table.entries.some(e => !e || typeof e !== "object" || Array.isArray(e))
    || !Number.isFinite(table.maxCredit) || !Number.isFinite(table.currentCredit)
    || table.maxCredit <= 0 || table.currentCredit < 0) throw Error("未能确认已选课表或学分上限，已停止。");
  return table;
}

export async function readProfile(io) {
  io.note("读取培养方案明细");
  const status = await io.get("/api/academic-status?tree_only=0");
  if (!status?.complete || status.partial) throw Error("培养方案明细不完整，请先在学业情况中刷新后重试。");
  io.note("核对已修成绩");
  const grades = await io.get("/api/grades");
  if (!Array.isArray(grades?.items) || grades.partial) throw Error("成绩不完整，暂时无法可靠排除已修课程。");
  const t = currentTerm();
  const year = String(Math.floor(t / 10)), term = String(t % 10);
  io.note("核对在修课表");
  const cal = await io.get("/api/term-timetable?year=" + year + "&term=" + term);
  if (!Array.isArray(cal?.items) || String(cal.year) !== year || String(cal.term) !== term || cal.partial)
    throw Error("未能核对本学期在修记录，请刷新课表后重试。");
  return { status, grades: grades.items, lessons: cal.items, fallback: grades.source !== "transcript" };
}

export function scopeFor(f, categories, needs) {
  if (artMode(f.mode)) return categories.filter(c => c.name === "通识选修课");
  if (f.category != null && f.category !== "") return categories.filter(c => String(c.id) === String(f.category));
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
  const limited = f.strategy !== "all" && (f.mode === "plan" || artMode(f.mode));
  const relevant = relevantGroups(needs.groups, f);
  const groupLimits = limited ? Object.fromEntries(relevant.map(g => [g.id, g.remaining])) : {};
  const maxCourses = f.maxCourses === "" ? 0 : Number(f.maxCourses) - previous.length;
  const maxCredits = f.maxCredits === "" ? 0 : Number(f.maxCredits) - sumCredits(previous);
  const done = (f.maxCourses !== "" && maxCourses <= 0) || (f.maxCredits !== "" && maxCredits <= 0) ||
    ((limited || f.mode === "plan") && !relevant.length);
  return { ...f, excluded, previous, groupLimits, maxCourses, maxCredits, done };
}

function keywordIssue(course, include, exclude) {
  const search = textKey(course.courseName + "|" + course.kchId);
  if (include.length && !include.some(k => search.includes(k))) return "未命中限定课名或课号";
  if (exclude.some(k => search.includes(k))) return "命中排除词";
  return "";
}

const excludedClass = (c, exclude) => exclude.length &&
  exclude.some(k => textKey([c.teacherName, c.classNo, c.location].join("|")).includes(k));

export function assemble(scan, f, excluded = [], previous = []) {
  const options = constraints(f, scan.needs, excluded, previous);
  const include = keywords(f.query || ""), exclude = keywords(f.exclude || "");
  const sections = options.done ? [] : scan.sections.filter(row => {
    if (artMode(f.mode)) return matchNeed(row, scan.needs, f.mode).ok;
    if (f.category != null && f.category !== "" && String(row.categoryId) !== String(f.category)) return false;
    if (f.mode === "slot") return !keywordIssue(row, include, exclude) && !excludedClass(row, exclude) &&
      matchNeed(row, scan.needs, f.mode).ok;
    if (f.mode !== "plan") return true;
    const match = matchNeed(row, scan.needs, "plan", f.groupId, f.kinds);
    if (!match.ok || match.groupId !== row.groupId) return false;
    if (row.kind !== "sports") return true;
    const audience = sportsAudience(textKey(row.kchId), row.classNo);
    return !!audience && (audience === "不限" || audience === f.audience);
  });
  const plan = planSections(sections, scan.table, options);
  return { ...plan, done: options.done, credits: sumCredits(plan.chosen) };
}

// A live manual watch still reads every page of each selected category.
// A course can span pages, and only a complete catalogue can be rechecked.
function watchedCourses(io, f, previous) {
  if (!f.manual || io.allowPartial || io.watchKeys === undefined) return null;
  if (!Array.isArray(io.watchKeys)) throw Error("请重新勾选教学班。");
  const taken = new Set(previous.map(c => textKey(c.kchId)));
  const byCategory = new Map();
  for (const c of io.watchKeys) {
    if (c?.categoryId == null || !c.kchId) throw Error("请重新勾选教学班。");
    if (taken.has(textKey(c.kchId))) continue;
    const id = String(c.categoryId);
    if (!byCategory.has(id)) byCategory.set(id, new Set());
    byCategory.get(id).add(String(c.kchId));
  }
  return byCategory;
}

export async function discover(io, f, categories, profile, previous = []) {
  validateFilters(f);
  io.note("刷新本轮已选与学分上限");
  const table = validateTable(await io.get("/api/timetable?refresh=1"));
  io.table(table);
  const needs = buildNeeds(profile.status, table, profile.grades, profile.lessons, previous);
  if (!needs.complete) throw Error("无法确认培养方案或成绩明细，已停止筛选。");
  io.groups?.(needs.groups);
  const scan = { table, needs, sections: [], ignored: [], directory: [], offered: 0, matched: 0,
    fallback: profile.fallback, stats:scanStats([]), partial:false, includeFull:!!((f.manual || f.mode === "slot") && io.allowPartial) };
  if (constraints(f, needs, [], previous).done || table.currentCredit >= table.maxCredit) return scan;
  const watching = watchedCourses(io, f, previous);
  if (watching && !watching.size) return scan;
  const categoriesToRead = scopeFor(f, categories, needs).filter(c => !watching || watching.has(String(c.id)));
  if (!categoriesToRead.length) throw Error("未找到对应选课入口，请先在选课中心刷新课程大类。");
  const include = keywords(f.query), exclude = keywords(f.exclude);
  const stats = scan.stats = scanStats(categoriesToRead);
  const seen = new Set(), recent = [];
  const options = constraints(f, needs, io.excluded || [], previous);
  let availableCount = 0;
  // The hook only consumes this on a deliberate stop, after the reader exits.
  if (io.allowPartial) io.trackPreview?.(scan);
  let consecutiveFailures = 0;
  const emit = stage => {
    io.progress?.({
      stage, pages:stats.pages, offered:scan.offered, matched:scan.matched,
      availableCount, recent:recent.slice(),
      checked:stats.checked, classes:stats.classes, reused:stats.reused, issues:stats.issues.slice(),
      sources:stats.sources.map(s => ({...s})),
    });
  };
  const issue = (error, where) => {
    reportPreviewIssue(io, stats, error, where);
    scan.partial = true;
    // An invalid cursor belongs to one source. It says nothing about the
    // availability of independent categories. Network failures still back off.
    consecutiveFailures = error.code === "smart_pagination" ? 0 : consecutiveFailures + 1;
  };
  for (const source of stats.sources) {
    if (consecutiveFailures >= 2) break;
    const matched = [];
    let page = 1;
    source.state = "reading";
    for (;;) {
      const where = source.name + " · 第 " + page + " 页";
      io.note("查询" + where);
      emit("catalogue");
      let data;
      try {
        data = await io.post("/api/courses/search", {
          // The school's conflict filter can omit eligible sections. The planner
          // and submit guard both check actual week/day/period slots locally.
          categoryId: source.id, page, filters: scan.includeFull ? {} : {hasCapacity:["1"]},
        });
        if (!Array.isArray(data?.courses) || typeof data.hasMore !== "boolean" ||
            (data.categoryId != null && String(data.categoryId) !== String(source.id)) ||
            (data.page != null && Number(data.page) !== page) ||
            data.courses.some(row => !row?.kchId || !row.courseName ||
              (row.categoryId != null && String(row.categoryId) !== String(source.id)))) {
          throw Error("课程列表不完整，请刷新该大类。");
        }
        if (data.hasMore && (!data.courses.length || Number(data.nextPage) !== page + 1 || page >= 120))
          throw Error("课程分页异常，请单独核对该大类。");
      } catch (error) {
        issue(error, where);
        source.state = "failed";
        break;
      }
      consecutiveFailures = 0;
      source.pages++;
      stats.pages++;
      if (data.cached) stats.reused++;
      for (const row of data.courses) {
        const key = source.id + "/" + row.kchId;
        if (seen.has(key)) continue;
        seen.add(key);
        scan.offered++;
        source.courses++;
        const course = { ...row, categoryId:source.id, categoryName:source.name };
        const record = {course, state:"filtered", reason:""};
        scan.directory.push(record);
        const filterOut = reason => { record.reason = reason; countReason(stats, reason); };
        if (watching && !watching.get(String(source.id)).has(String(course.kchId))) {
          filterOut("未勾选该课程");
          continue;
        }
        const keyword = keywordIssue(course, include, exclude);
        if (keyword) {
          filterOut(keyword);
          continue;
        }
        const match = matchNeed(course, needs, f.mode, f.groupId, f.kinds);
        if (!match.ok) {
          filterOut(match.reason);
          if (include.length || /多个缺口|初级课|学分与|禁限选/.test(match.reason) || (/同课号|同名/.test(match.reason) && f.mode !== "plan"))
            scan.ignored.push({ section:course, reason:match.reason, level:"course" });
          continue;
        }
        const group = needs.groups.find(g => g.id === match.groupId);
        // Explicit art searches can continue even after the credit gap closes.
        const kind = artMode(f.mode) ? "art" : group?.codeKinds?.[textKey(course.kchId)] || group?.kind;
        source.matched++;
        scan.matched++;
        record.state = "pending";
        record.course = {...course, groupId:match.groupId, groupName:match.reason, kind,
          priority:kind === "required" ? 1 : 0};
        matched.push(record);
      }
      if (!data.hasMore) {
        source.directoryComplete = true;
        source.state = matched.length ? "checking" : "complete";
        break;
      }
      page++;
    }
    // Finish one category before requesting the next. It stays useful if
    // another category fails, times out, or is cancelled.
    for (const [i,record] of matched.entries()) {
      if (consecutiveFailures >= 2) break;
      const course = record.course;
      const where = course.categoryName + " · " + course.courseName + " · 教学班";
      io.note(source.name + " · 核对教学班 " + (i+1) + "/" + matched.length + " · " + course.courseName);
      emit("classes");
      let data;
      try {
        data = await io.get("/api/classes?" + new URLSearchParams({category_id:course.categoryId, kch_id:course.kchId, refresh:io.cachedPreview ? 0 : 1}));
        if (!Array.isArray(data?.classes) || (data.kchId && data.kchId !== course.kchId) ||
            (data.categoryId != null && String(data.categoryId) !== String(course.categoryId)) ||
            data.classes.some(row => !row || typeof row !== "object")) throw Error("教学班详情不完整，请重新筛选。");
      } catch (error) {
        issue(error, where);
        record.state = "failed";
        record.reason = stats.issues.at(-1).message;
        continue;
      }
      record.state = "checked";
      record.count = data.classes.length;
      source.checked++;
      source.classes += record.count;
      const firstSection = scan.sections.length;
      consecutiveFailures = 0;
      if (data.cached) stats.reused++;
      stats.checked++;
      stats.classes += data.classes.length;
      if (!data.classes.length) scan.ignored.push({section:course, reason:"当前无可选教学班"});
      for (const row of data.classes) {
        const credit = row.creditValue ?? (String(row.creditText || "").trim() || course.creditValue);
        const item = { ...course, ...row, groupId: course.groupId, groupName: course.groupName, kind: course.kind, priority: course.priority, categoryName: course.categoryName, creditValue: Number(credit), categoryId: course.categoryId, kchId: course.kchId, courseName: course.courseName };
        const ignore = reason => scan.ignored.push({section: item, reason});
        const restriction = selectionRestriction(item);
        if ((row.categoryId != null && String(row.categoryId) !== String(course.categoryId)) ||
          (row.kchId && row.kchId !== course.kchId) || (row.courseName && row.courseName !== course.courseName) ||
          !row.classNo || !Number.isFinite(item.creditValue) || item.creditValue <= 0 ||
          (course.creditValue != null && Number(course.creditValue) !== item.creditValue)) {
          ignore("教学班标识或学分待核对");
        } else if (restriction) {
          ignore(restriction);
        } else if (excludedClass(item, exclude)) {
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
      if (io.allowPartial && io.progress && scan.sections.length > firstSection) {
        const eligible = individualChoices(scan.sections.slice(firstSection), table, options);
        availableCount += eligible.length;
        source.verified = (source.verified || 0) + eligible.length;
        if (eligible.length) recent.splice(0, recent.length, ...eligible.slice(0,5).concat(recent).slice(0,5));
      }
    }
    source.state = source.directoryComplete && source.checked === source.matched ? "complete" : "failed";
  }
  if (consecutiveFailures >= 2 && (stats.sources.some(s => s.state === "pending") ||
      scan.directory.some(r => r.state === "pending"))) stats.halted = true;
  emit("planning");
  return scan;
}

// The server checks this exact lesson and the pre-operation timetable while holding the account lock.
export function payloadFor(c, table, session) {
  if (!session) throw Error("请用新版服务重新登录，再提交补选。");
  return { categoryId: c.categoryId, kchId: c.kchId, doJxbId: c.doJxbId, courseName: c.courseName,
    smartSelection: { session, jxbId: String(c.jxbId || ""), classNo: String(c.classNo), sksj: c.sksj, teacherName: c.teacherName || "",
      creditValue: c.creditValue, location: c.location || "", remark: c.remark || "", currentCredit: table.currentCredit, enrolled: stamp(table) } };
}

export async function submitPlan(io, chosen, table, session) {
  const taken = [];
  for (const section of chosen) {
    io.ensure();
    const restriction = selectionRestriction(section);
    if (restriction) throw Error(restriction);
    const check = planSections([section], table, {});
    if (check.chosen.length !== 1) throw Error("课表或学分已变化，请重新筛选。");
    io.note("正在补选 " + section.courseName + " · " + section.classNo);
    const payload = payloadFor(section, table, session);
    let reply;
    try {
      reply = await io.choose(payload);
    } catch (error) {
      if (error?.code === "smart_preflight") {
        io.record(section, "failed", "未提交 · " + error.message);
        throw Error("「" + section.courseName + "」未提交。" + error.message);
      }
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
    if (!reply.ok && !entry && signature(after) === signature(table)) {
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
    if (after.maxCredit !== table.maxCredit || entry.sksj !== section.sksj || entry.timeComplete === false ||
        entry.creditValue == null || Number(entry.creditValue) !== section.creditValue ||
        JSON.stringify(stableRows(after.entries)) !== JSON.stringify(stableRows([...table.entries, entry])) ||
        Math.abs(after.currentCredit - table.currentCredit - section.creditValue) > 1e-5) {
      io.uncertain();
      io.record(section, "uncertain", "课表或学分与预期不一致，请核对");
      throw Error("课表或合计学分出现其他变化，已暂停后续提交。");
    }
    io.record(section, "success", "已在课表确认");
    taken.push(section);
    table = after;
  }
  return { taken, table };
}


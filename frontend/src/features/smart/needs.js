import { kindOf, catalogKind, acceptsKind, sportPrerequisite } from "./requirements.js";
import { artCourseKind } from "../academic/artGuide.js";
import { asCredit } from "../academic/credits.js";
import { actualTerm, currentTerm, planLeaves } from "../academic/projection.js";

const text = value => String(value ?? "").normalize("NFKC").trim();
const identity = value => text(value).replace(/\s+/g, "").toUpperCase();
const codesOf = item => [...new Set([item?.kchId, item?.kch, item?.code, item?.courseNo].map(identity).filter(Boolean))];
const nameOf = item => identity(item?.courseName || item?.name);
const amountOf = item => asCredit(item?.creditValue ?? item?.creditText);
const artKind = item => artCourseKind(codesOf(item).find(c => catalogKind([c]) === "art") || codesOf(item)[0], nameOf(item));
const isListedArt = item => ["appreciation", "other"].includes(artKind(item));
const list = value => Array.isArray(value) ? value : [];

// Leave logistics and supplies visible. An audience or prerequisite cannot be
// checked from the catalogue alone, so keep those sections out of automation.
const restricted = /禁选|限选|仅限|只限|仅面向|只面向|仅供|禁止|不得选|勿选|不允许|不可选|不能选|限制选课|选课限制|选课条件/;
const audience = /(?:限|面向|指定|招收|针对|仅对|只对).*(?:专业|学院|校区|年级|学生|本科生|师范生|[男女]生|[0-9]级)|(?:专业|学院|校区|年级|性别)(?:限制|要求|限定)/;
const prerequisite = /(?:必须|须|需)具备|要求有|(?:须|需|要求|必备).*基础|有.*基础者|先修课/;
export function selectionRestriction(item) {
  const notes = [item?.remark, item?.remarks, item?.xkbz, item?.targetAudience].filter(Boolean);
  if (!notes.length) return "";
  const clauses = notes.map(identity).join(";").split(/[;,。!]/);
  for (const clause of clauses) {
    const note = clause.replace(/不限制?|无(?:专业|学院|校区|年级|性别|选课)?限制|面向全校(?:本科)?(?:学生|师生)|无[须需]具备/g, "");
    if (restricted.test(note) || audience.test(note) || prerequisite.test(note))
      return (isListedArt(item) ? "艺术素养课" : "课程") + "有禁限选、面向对象或基础要求，请手动核对";
  }
  return "";
}

export const artRestriction = item => isListedArt(item) ? selectionRestriction(item) : "";

function identities() {
  const codes = new Set(), names = new Set();
  return {
    codes, names,
    add(item) {
      for (const code of codesOf(item)) codes.add(code);
      if (nameOf(item)) names.add(nameOf(item));
    },
    has(item) {
      return codesOf(item).some(key => codes.has(key)) || names.has(nameOf(item));
    },
  };
}

export function buildNeeds(status, timetable, grades = [], lessons = [], previous = []) {
  const nodes = list(status?.nodes);
  const leaves = planLeaves(nodes);
  const eligible = new Set(leaves);
  const blocked = identities(), completed = identities(), counted = identities();
  const active = currentTerm();
  const details = new Map(), byName = new Map();
  const calendar = new Map();
  for (const course of list(previous)) blocked.add(course);
  for (const lesson of list(lessons)) {
    blocked.add(lesson);
    if (!nameOf(lesson)) continue;
    const name = nameOf(lesson);
    if (!calendar.has(name)) calendar.set(name, new Set());
    calendar.get(name).add(identity(lesson.code));
  }
  function onCalendar(course) {
    if (!course.termUncertain) return false;
    const name = nameOf(course);
    const codes = calendar.get(name);
    if (!codes || !codesOf(course).length) return false;
    if (codesOf(course).some(code => codes.has(code))) return true;
    return codes.size === 1 && codes.has("") && byName.get(name)?.size === 1;
  }
  const candidates = [];
  let complete = status?.complete === true && !status?.partial && leaves.length > 0;

  for (const grade of list(grades)) {
    blocked.add(grade);
    if (["passed", "substituted"].includes(grade.statusType)) completed.add(grade);
  }
  for (const code of list(timetable?.selectedCourseIds)) blocked.add({ kchId: code });
  for (const entry of list(timetable?.entries)) blocked.add(entry);

  // Include non-plan records when checking repeats, but never create needs from them.
  function visit(node, parents = []) {
    if (identity(node.name) === "待删除") return;
    const cached = status.loadedCourses?.[node.id];
    const rows = cached ?? node.courses;
    if (node.loadFailed || (eligible.has(node) && !Array.isArray(rows))) complete = false;
    for (const course of list(rows)) {
      const name = nameOf(course);
      if (name) {
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name).add(codesOf(course)[0] || "");
      }
      if (course.statusType !== "not_started") blocked.add(course);
      if (["passed", "substituted"].includes(course.statusType)) completed.add(course);
    }
    // A parent may have met the credit total while a named child is still required.
    const path = [...parents, node.name];
    if (eligible.has(node) && !node.loadFailed) {
      details.set(node, { rows: list(rows), path: path.length > 1 ? path.slice(1) : path });
    }
    for (const child of list(node.children)) visit(child, path);
  }
  for (const node of nodes) visit(node);

  for (const [leaf, { rows, path }] of details) {
    const required = asCredit(leaf.requiredCredit), earned = asCredit(leaf.earnedCredit);
    if (required == null || earned == null || required <= 0 || !text(leaf.id)) continue;
    const kind = kindOf(path);
    const art = kind === "art";
    const catalog = ["core", "sports", "art"].includes(kind);
    const kinds = new Set(), codeKinds = new Map();
    const passed = leaf.passed === true || required <= earned;
    const offers = identities(), records = identities(), credits = new Map();
    for (const course of rows) {
      const courseKind = catalog ? kind : kindOf(path, course);
      kinds.add(courseKind);
      if (art && !isListedArt(course)) continue;
      for (const code of codesOf(course)) codeKinds.set(code, courseKind);
      records.add(course);
      if (amountOf(course) != null) {
        for (const key of codesOf(course)) credits.set(key, amountOf(course));
      }
      if (course.statusType === "not_started" && codesOf(course).length && !blocked.has(course)) offers.add(course);
    }
    if (!kinds.size) kinds.add(kind);
    const group = {
      id: text(leaf.id), name: text(leaf.name), remaining: passed ? 0 : Number((required-earned).toFixed(6)), required, earned,
      kind, catalog, kinds: [...kinds], codeKinds: Object.fromEntries(codeKinds), passed,
      studying: 0, selected: 0, requiresReview: leaf.passed === false && required <= earned,
      art, codes: [...offers.codes], names: [...offers.names], courseCredit: Object.fromEntries(credits),
    };
    candidates.push({ group, rows, records });
  }

  function credit(group, course, fallback, source = "studying") {
    if (group.passed || completed.has(course) || counted.has(course)) return;
    const value = amountOf(course) ?? amountOf(fallback);
    if (!value) return;
    if (fallback && amountOf(fallback) != null && amountOf(fallback) !== value) return;
    group[source] = Number((group[source] + value).toFixed(6));
    group.remaining = Math.max(0, Number((group.remaining - value).toFixed(6)));
    counted.add(course);
    if (fallback) counted.add(fallback);
  }

  // A suggested or historical term alone cannot close a requirement. Keep both blocked.
  for (const { group, rows } of candidates) {
    for (const course of rows) {
      if (course.statusType !== "studying" || (actualTerm(course) !== active && !onCalendar(course))) continue;
      if (group.art && !isListedArt(course)) continue;
      credit(group, course);
    }
  }
  for (const entry of list(timetable?.entries)) {
    if (String(entry.sxbj) !== "1" || !codesOf(entry).length) continue;
    const category = catalogKind(codesOf(entry));
    const matches = candidates.filter(({ group, records }) => !group.passed && (category
      ? group.kind === category : !group.art && codesOf(entry).some(code => records.codes.has(code))));
    if (matches.length !== 1) continue;
    const { group, rows } = matches[0];
    const matchingRow = rows.find(c => codesOf(c).some(k => codesOf(entry).includes(k)));
    credit(group, entry, matchingRow, "selected");
  }

  const requirements = candidates.map(c => c.group);
  const groups = requirements.filter(g => g.remaining > 0 && (g.catalog || g.codes.length));
  return { groups, requirements, complete, completedCodes: [...completed.codes], blockedCodes: [...blocked.codes], blockedNames: [...blocked.names] };
}

export function matchNeed(course, needs, mode, groupId = "", kinds = []) {
  const reject = reason => ({ ok: false, reason, groupId: "" });
  const accept = group => ({ ok: true, reason: group?.name || "", groupId: group?.id || "" });
  const codes = codesOf(course), name = nameOf(course);
  if (!codes.length || !name) return reject("缺少课号或课名");
  if (codes.some(code => needs?.blockedCodes?.includes(code)) || needs?.blockedNames?.includes(name)) {
    return reject("同课号或同名课程已有修读、成绩或选课记录");
  }
  const groups = list(needs?.groups);
  const general = identity(course.categoryName) === "通识选修课";
  const kind = artKind(course);
  const knownArt = kind === "appreciation" || kind === "other";
  if ((knownArt || mode === "art" || mode === "arts") && !general) return reject("仅匹配通识选修课中的艺术素养课");
  const restriction = selectionRestriction(course);
  if (restriction) return reject(restriction);
  if (mode === "custom" || mode === "slot") return accept();
  if (mode === "art" || mode === "arts") {
    if (!knownArt) return reject("选课手册未确认该课号属于艺术素养");
    if (mode === "art" && kind !== "appreciation") return reject("艺术素养课中仅包含鉴赏、欣赏和赏析");
    return accept(groups.find(group => group.art));
  }
  if (mode !== "plan") return reject("请先指定筛选方式");
  const category = catalogKind(codes);
  const sports = /体育分项|大学体育|公共体育|^体育课?$/.test(identity(course.categoryName));
  if (category === "core" && !general && !/通识核心|核心通识/.test(identity(course.categoryName)))
    return reject("核心通识需核对选课入口");
  if (category === "sports" && !sports) return reject("体育课需从体育分项入口核对");
  const matches = groups.filter(g => g.remaining > 0 &&
    (category ? g.kind === category :
      !g.art && (!sports || g.kind === "sports") && codes.some(k => g.codes.includes(k))));
  const group = matches.find(g => (!groupId || g.id === String(groupId)) && acceptsKind(g, codes, kinds));
  if (group && matches.length > 1 && !groupId) return reject("课号对应多个缺口，请先指定培养方案分项");
  if (group && category === "sports" &&
      !sportPrerequisite(codes.find(c => catalogKind([c]) === "sports"), needs.completedCodes || []))
    return reject("体育中级课未确认已通过对应初级课");
  if (!group) return reject("未匹配到仍缺学分的培养方案分项");
  const offered = amountOf(course);
  if (offered != null && ((category === "core" && offered !== 2) || (category === "sports" && offered !== 1)))
    return reject("课程学分与本轮手册不一致");
  if (offered != null && codes.some(code => group.courseCredit?.[code] != null && group.courseCredit[code] !== offered)) {
    return reject("该课号的学分与培养方案不一致");
  }
  return accept(group);
}


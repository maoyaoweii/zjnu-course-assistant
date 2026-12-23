import { coreCourseKind } from "../academic/coreGuide.js";
import { sportsCourseKind, sportsCourseTitle } from "../academic/sportsGuide.js";
import { artCourseKind } from "../academic/artGuide.js";

export const kindLabels = {
  elective: "专业选修", required: "必修", art: "艺术素养",
  sports: "体育课", core: "核心通识", other: "其他分项",
};
const clean = x => String(x ?? "").normalize("NFKC").replace(/\s+/g,"");
export const kindSummary = kinds => kinds?.length ? kinds.map(k => kindLabels[k]).join("、") : "全部缺口";

// A plan can carry a broad group and a mix of required / elective rows.
// Never classify a major from the name of the degree or from an offering's title.
export function kindOf(path, row = {}) {
  const branch = path.map(clean).reverse();
  const type = clean(row.courseNature);
  const labels = [branch[0], clean(row.courseCategory), clean(row.courseFormat), type, ...branch.slice(1)];
  for (const label of labels) {
    if (/非(?:艺术素养|通识核心|核心通识|专业.*选修|大学体育|体育课)|非必修/.test(label)) return "other";
    if (/艺术素养/.test(label)) return "art";
    if (/通识(?:教育)?核心|核心通识/.test(label)) return "core";
    if (/大学体育|公共体育|体育分项|^体育(课|课程|必修)?$/.test(label)) return "sports";
  }
  if (/必修/.test(type) && !/非必修/.test(type)) return "required";
  if (/专业.*(?:选修|任选|限选|选学)|专选/.test(type)) return "elective";
  for (const label of labels) {
    if (/非必修/.test(label)) continue;
    if (/必修/.test(label) && !/(?:选修|限选)/.test(type)) return "required";
    if (/(?:专业|专门化).*(?:选修|任选|限选|选学)|专选/.test(label)) return "elective";
  }
  if (labels.some(x => /专业/.test(x)) && labels.some(x => /选修|限选|任选/.test(x))) return "elective";
  return "other";
}

export function catalogKind(codes) {
  for (const code of codes) {
    if (coreCourseKind(code)) return "core";
    if (sportsCourseKind(code)) return "sports";
    if (["appreciation", "other"].includes(artCourseKind(code, ""))) return "art";
  }
  return "";
}

export function relevantGroups(groups, form) {
  if (form.mode === "custom" || form.mode === "slot") return [];
  if (form.mode !== "plan") return groups.filter(g => g.art);
  return groups.filter(g => (!form.groupId || g.id === form.groupId) &&
    (!form.kinds?.length || g.kinds?.some(k => form.kinds.includes(k))));
}

export function acceptsKind(group, codes, kinds) {
  if (!kinds?.length) return true;
  const explicit = codes.map(c => group.codeKinds?.[c]).filter(Boolean);
  if (explicit.length) return explicit.every(k => kinds.includes(k));
  return kinds.includes(group.kind);
}

export function sportPrerequisite(code, completed) {
  const title = sportsCourseTitle(code);
  if (!title.includes("中级")) return true;
  const base = title.split("（中级）")[0];
  return completed.some(k => {
    const t = sportsCourseTitle(k);
    return t === base || t === base + "（初级）";
  });
}


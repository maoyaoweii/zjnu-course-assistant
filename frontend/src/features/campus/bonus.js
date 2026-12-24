// ZJNU 创新创业成果奖励办法（2024-01-01 施行）二（二）、二（三）、三。
// Absent table entries remain null. An award amount is not a guaranteed score change.
export const competitions = {
  "A++": {n1:15,n2:12,n3:10,n4:5,p1:10,p2:8},
  "A+":  {n1:12,n2:10,n3:8,p1:8,p2:6},
  A:     {},
  B:     {n1:8,n2:8,n3:8,p1:5},
};

export const ranks = {
  n1:"国家级 · 特等 / 一等", n2:"国家级 · 二等", n3:"国家级 · 三等",
  n4:"国家级 · 优胜奖", success:"国家级 · 成功参赛奖",
  p1:"省级 · 特等 / 一等", p2:"省级 · 二等", p3:"省级 · 三等", p4:"省级 · 优胜奖",
  campus:"校级获奖", college:"院级获奖",
};

export const achievements = {
  "A++":"竞赛 · A++ 等级", "A+":"竞赛 · A+ 等级", A:"竞赛 · A 等级", B:"竞赛 · B 类",
  software:"软件著作权已登记", utility:"实用新型或外观设计已授权", invention:"发明专利已授权",
  plant:"植物新品种权已授权", paper:"论文已正式公开发表",
};

export const journals = {
  major:["权威 A / B", 12, 2], first:["一级期刊", 10, 2], second:["二级期刊", 8, 2],
  third:["三级期刊", 5, 2], other:["其他正式公开发表", null, 0.5],
};

export function evaluateAward({type, rank, unit, role, course, credited}) {
  const match = Object.hasOwn(competitions, type);
  const missing = {points:null,credits:null,reason:"请先确认成果类型、等级、第一署名单位和本人身份。"};
  if (!Object.hasOwn(achievements, type) || !unit || !role) return missing;
  if (unit === "exception") return {...missing, reason:"国际赛道或专项赛涉及特殊认定和降档，请按当期通知向承办学院核对。"};
  if (unit !== "yes") return {...missing,reason:"一般要求浙师大为第一署名单位，当前条件下不能直接套用。"};
  let points = null, credits = null, reason = "";
  if (match) {
    if (!Object.hasOwn(ranks,rank) || !["winner","athlete"].includes(role)) return missing;
    points = rank === "success" ? (type === "A++" ? 5 : null) : competitions[type][rank] ?? null;
    credits = rank === "success" ? null : rank === "college" ? 0.5 : rank === "campus" ? 1 : 2;
    if (role === "athlete") {
      points = null;
      reason = "高水平运动员的竞赛奖项不参加课程加分。";
    }
    if (rank === "success") reason += "成功参赛奖能否认定为获奖学分，请向学院确认。";
  } else if (type === "paper") {
    if (!Object.hasOwn(journals, rank)) return missing;
    if (role !== "first") return {...missing,reason:"论文申报课程加分和双创学分均要求第一作者。"};
    [,points,credits] = journals[rank];
  } else if (type === "invention" || type === "plant") {
    if (role === "first") points = 12;
    else if (role === "other") reason = "仅第一完成人可申请课程加分，其他完成人的学分认定请向学院核实。";
    else return missing;
    if (role === "first") credits = 2;
  } else {
    if (role !== "holder") return missing;
    credits = 1;
  }
  if (credited) {
    credits = null;
    reason += "已获其他学分的成果不能再认定双创学分。";
  }
  if (!points && !reason) reason = "该项未列入课程加分表。";
  if (points && !course) reason += "需选择成果当学期、符合条件的百分制课程才能试算。";
  return {points,credits,reason};
}

// 本科学生学籍管理实施细则第十八条。Use only integer scores as listed.
export function gradePoint(score) {
  if (!Number.isInteger(score) || score < 0 || score > 100) return null;
  return score < 60 ? 0 : 1 + Math.floor((score - 60) / 5) * 0.5;
}

const number = raw => /^(?:\d+\.?\d*|\.\d+)$/.test(String(raw)) ? Number(raw) : NaN;

export function estimateCourse({score, highest, credit, total, course}, points) {
  if (!course || !Number.isInteger(points) || points <= 0) return null;
  const from = number(score), cap = number(highest);
  if (gradePoint(from) === null || gradePoint(cap) === null || from > cap)
    return {error:"请填写 0 至 100 的整数，教学班最高分不能低于原成绩。"};
  const to = Math.min(from + points, cap);
  const before = gradePoint(from), after = gradePoint(to);
  const result = {from, to, before, after, used:to-from};
  if (!credit && !total) return result;
  const weight = number(credit), sum = number(total);
  if (!Number.isFinite(sum) || !(weight > 0 && weight <= sum))
    return {...result, warning:"请同时填写两个正数学分，计绩点总学分应包含这门课。"};
  result.delta = (after-before) * (weight/sum);
  return result;
}

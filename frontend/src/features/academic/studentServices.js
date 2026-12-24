export const portalUrl = "https://ehall.zjnu.edu.cn/new/indexzjnu.html";
export const studentUrl = key => "https://xsfw.zjnu.edu.cn/xsfw/sys/" + key + "/*default/index.do";
// A working minimum even with no response from the public directory or an older local API.
export const frequent = [
  ["7394603407121063","奖学金","jxjapp","在「我的申请」查审核结果，开放批次见「奖项申请」。","奖助","awards","评选条件"],
  ["7394602551460952","荣誉称号","rychapp","查看个人荣誉申请和审核状态，核对最终授予结果。","荣誉","records","我的成果"],
  ["7394619095598374","综合测评","zhcptybbapp","核对学年、综测成绩和专业排名。","综测","awards","排名测算"],
  ["4805589443814173","心理活动","xshdapp","从申请历史复制整张表，按已认定学时汇总。","学时","overview","学时统计"],
  ["7394607708922826","学生信息查询","xszhcxapp","查看学工档案，个人资料也可在助手内按需读取。","学籍","resume","简历文案"],
  ["5174812418388677","课表与考试","","按学年、学期查看教务课表和考试地点。","教务处","term","查看课表"],
  ["5178013568502682","成绩查询","","查课程成绩与学分，绩点不代替综测排名。","教务处","grades","查询成绩"],
  ["5623113257388044","本专科生成绩单办理","","普通全日制本专科学生中英文成绩单办理。","教务处"],
  ["6054880619767066","可信电子证明平台","","查询可开具的电子证明，按平台指引办理。","证明"],
  ["5634984210249558","大学生志愿服务活动、时间申报","","通过学校平台核对活动和申报时长。","团委"],
  ["7394586240450557","学生资助对象认定","","核对本学年资助申请条件及认定情况。","资助"],
  ["7394589019497414","勤工助学","","查询学校勤工助学服务。","资助"],
].map(([id,name,key,description,tag,tab,label])=>({
  id,name,description,key,categories:[key?"学工系统":tag],tag,native:tab?{tab,label}:null
}));
export const appLink = a => a.key ? studentUrl(a.key) :
  (/^\d{16}$/.test(a.id) ? "https://ehall.zjnu.edu.cn/appShow?appId="+a.id : portalUrl);
export function availableServices(rows) {
  const remote = new Map();
  for (const a of Array.isArray(rows) ? rows : []) {
    if (!a || !/^\d{16}$/.test(a.id) || typeof a.name !== "string" || !a.name.trim()) continue;
    remote.set(a.id, {id:a.id,name:a.name,maintaining:a.maintaining===true,closed:a.closed===true,categories:Array.isArray(a.categories)?a.categories.filter(c=>typeof c==="string"):[],
      description:typeof a.description === "string" && a.description !== a.name ? a.description : ""});
  }
  const picks = frequent.map(a=>{
    const other=remote.get(a.id);
    remote.delete(a.id);
    return {...other,...a,categories:other?.categories?.length?other.categories:a.categories,common:true};
  });
  return [...picks,...remote.values()];
}
export function filterServices(rows, query="", category="全部") {
  const words=query.trim().toLowerCase().split(/\s+/);
  return rows.filter(a=>{
    if (category==="常用" ? !a.common : category!=="全部"&&!a.categories.includes(category)) return false;
    const text=[a.name,a.description,a.tag,...a.categories,a.native?.label].join(" ").toLowerCase();
    return words.every(w=>text.includes(w));
  });
}
export async function copyText(text) {
  if (!text?.trim()) return false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* Clipboard permission may be denied in a WebView. */ }
  const el=document.createElement("textarea");
  const prev=document.activeElement;
  try {
    el.style.cssText="position:fixed;inset:0 auto auto 0;opacity:0";
    el.value=text;document.body.appendChild(el);el.select();
    return document.execCommand("copy") === true;
  } catch {return false;}
  finally { el.remove();prev?.focus?.({preventScroll:true}); }
}
export function noticesFor(data, group) {
  const items = group==="mental" ? data?.mental : ["honors","awards"].flatMap(k =>
    (data?.groups?.[k]?.items || []).map(i=>({...i,stale:!!data.groups[k].stale})));
  const seen=new Set();
  return (items || []).flatMap(i=>{
    const m=/^https:\/\/xsc\.zjnu\.edu\.cn\/(20\d{2})\/(\d{2})(\d{2})\/c\d+a\d+\/page\.htm$/.exec(i.url);
    if(!m || !i.title || seen.has(i.url))return [];
    seen.add(i.url);
    const result=/公示|结果|拟获|获奖名单|推荐名单|名单公布/.test(i.title);
    const label=result?"公示与结果":/申请|评定|评选|申报|遴选|报送/.test(i.title)?"申报通知":"通知";
    if(group==="apply"&&label!=="申报通知"||group==="result"&&!result)return [];
    return [{...i,date:m.slice(1).join("-"),label}];
  }).sort((a,b)=>b.date.localeCompare(a.date));
}

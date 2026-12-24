// Public notices are independent of the JWXT session and its request queue.
const hosts = new Set(["jwc","wdxy","info","my","sxxy","tiwei","hcxy"].map(key=>key+".zjnu.edu.cn"));
const policyLinks = new Set(["https://www.gqt.org.cn/xxgk/tngz_gfxwj/other_tngz/202308/t20230818_792869.htm",
  "https://www.12371.cn/2026/05/18/ARTI1779102179030620.shtml"]);
export function publicLink(raw) {
  if (policyLinks.has(raw)) return raw;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && hosts.has(url.hostname)
      ? url.href : "";
  } catch { return ""; }
}

export async function getCampus(refresh, signal) {
  const response = await fetch(refresh ? "/api/campus/refresh" : "/api/campus", {
    cache: "no-store", credentials: "same-origin", signal,
    ...(refresh ? {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"} : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.items) || !Array.isArray(data?.sources)) {
    throw Error(data?.error || "未能读取办事通，请检查本机助手版本并重试。");
  }
  return data;
}

// The app may open on a different loopback port next time. Keep bookmarks in
// the local service, including writes that were in flight when the dialog closed.
let bookmarkQueue = Promise.resolve();
export function bookmarks(change) {
  const run = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("/api/campus/saved", {
        cache: "no-store", credentials: "same-origin", signal: controller.signal,
        ...(change ? {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(change)} : {}),
      });
      const data = await response.json();
      if (!response.ok || !data || typeof data !== "object" || Array.isArray(data) ||
          Object.values(data).some(value => !Number.isSafeInteger(value) || value < 1)) {
        throw Error("收藏数据读取失败");
      }
      return data;
    } finally { clearTimeout(timeout); }
  };
  const result = bookmarkQueue.then(run);
  bookmarkQueue = result.catch(() => {});
  return result;
}

const clean = text => String(text || "").normalize("NFKC").toLowerCase()
  .replace(/[\s\-–—·，,、。！？?!:：\/_()《》]+/g, "")
  .replace(/艺术素颜/g, "艺术素养").replace(/饭卡|一卡通/g, "校园卡")
  .replace(/退选|撤课/g, "退课").replace(/毕设/g, "毕业设计")
  .replace(/第1学期/g, "第一学期").replace(/第2学期/g, "第二学期");

function terms(text) {
  return clean(text).replace(/请问|有没有|在哪里|什么时候|能不能|怎么样|怎么|如何|我想|可以|我要|帮我|哪天|在哪|下载|一下|找个|什么|时候|的|吗|呢|啊|了/g, "");
}

function score(key, item, file, event) {
  const name = clean(file?.name || event?.title || item.title);
  const scope = clean([item.who, item.title, item.titleOfSource, file?.name].join(" "));
  // Explicit year, class and term are constraints; fuzzy search must not jump cohorts.
  const constraints = key.match(/20\d\d[级届]|第[一二]学期|20\d\d(?:20\d\d)?学年/g) || [];
  if (constraints.some(value => !scope.includes(value))) return 0;
  const year = key.match(/(20\d\d)年/);
  if (year && !scope.includes(year[1]) && !item.events.some(row => row.start.startsWith(year[1]))
      && !item.history?.some(row=>row.day.startsWith(year[1])) && !item.watch?.includes(year[1])) return 0;
  if (/国二|全国计算机/.test(key) && !/全国计算机|国二/.test(scope)) return 0;
  const aliases = clean(item.kw);
  if (file) {
    const specific = key.match(/中文|英文|任务书|申请表|报名表|开题|汇总表|支教|手册|替代/g) || [];
    if (specific.some(term => !name.includes(term))) return 0;
    if (key.includes("模板") && !/模板|任务书|申请表|报名表/.test(name)) return 0;
    if (key.includes("开题") && key.includes("模板") && !name.includes("模板")) return 0;
  }
  const body = clean([item.title, item.cat, item.source, item.who, item.titleOfSource, item.summary, item.watch,
    ...(item.history||[]).map(h=>h.day+" "+h.label),
    item.where, ...item.steps, ...(file ? [file.type, file.note] : item.files.map(f => f.name)),
    ...(event ? [event.note, event.label] : item.events.map(e => e.title))].join(" "));
  if (name.includes(key)) return 200;
  if (key.includes("模板") && !/模板/.test(aliases + body)) return 0;
  if (key.includes("校园卡") && !/校园卡/.test(aliases + body)) return 0;
  if (/退课|网课.*退/.test(key) && !/退课/.test(aliases + body)) return 0;
  if (key.length < 2) return 0;
  if (/入团|入党|软著|专利|综测|光赛|电赛/.test(key)
      && !(aliases + body).includes(key.match(/入团|入党|软著|专利|综测|光赛|电赛/)[0])) return 0;
  const pairs = new Set(Array.from(key.slice(1), (_, i) => key.slice(i, i + 2)));
  let total = 0, hits = 0, nameHits = 0;
  for (const pair of pairs) {
    if (name.includes(pair)) { nameHits++; hits++; total += 12; }
    else if (aliases.includes(pair)) { hits++; total += 5; }
    else if (body.includes(pair)) { hits++; total += 2; }
  }
  if (file && !nameHits && !scope.includes(key) && !clean(file.type + file.note + item.source + item.cat).includes(key)) return 0;
  if (aliases.includes(key)) return 70 + total;
  if (body.includes(key)) return 35 + total;
  return hits / pairs.size >= 0.5 ? total : 0;
}

export function results(items, {query, category, source, mode}, saved, today) {
  const key = terms(query);
  const nearby = /^(最近|近期|即将|这周|本周)(?:有|有哪些|将有|举办)?(活动|讲座|比赛|竞赛|学术报告)$/.exec(key);
  const startDay = Date.parse(today);
  const days = /^(这周|本周)/.test(key) ? 7 - (new Date(startDay).getUTCDay() || 7) : 45;
  const lastDay = startDay + days * 86400000;
  const preferred = {光赛:"match-463915",电赛:"match-461612",大创:"innovation",入党:"party",入团:"league"}[key];
  const rows = [];
  for (const item of items) {
    if (category && item.cat !== category || source && item.source !== source) continue;
    if (mode === "saved" && !Object.hasOwn(saved, item.id)) continue;
    const add = (file, event) => {
      if (nearby) {
        if (item.group !== "activity") return;
        const name = item.titleOfSource + item.kw;
        if (/讲座|报告/.test(key) && !/讲座|报告/.test(name)) return;
        if (/比赛|竞赛/.test(key) && !/比赛|竞赛/.test(name)) return;
        const upcoming = (event ? [event] : item.events)
          .filter(e => e.end >= today && Date.parse(e.start) <= lastDay);
        if (upcoming.length) rows.push({item, file, event, rank:1,
          when:Math.min(...upcoming.map(e => Date.parse(e.start)))});
        return;
      }
      const rank = key ? score(key, item, file, event) : query.trim() ? 0 : 1;
      if (rank) rows.push({item, file, event, rank:rank + (item.id === preferred ? 500 : 0)});
    };
    if (mode === "file") item.files.forEach(file => add(file));
    else if (mode === "event") item.events.forEach(event => add(null, event));
    else add();
  }
  if (nearby) rows.sort((a,b) => a.when - b.when);
  if (mode === "news") {
    const seen = new Set();
    return rows.filter(r => r.item.date || !r.item.curated)
      .sort((a,b) => b.item.date.localeCompare(a.item.date) || b.rank - a.rank)
      .filter(({item}) => {
        if (seen.has(item.url)) return false;
        seen.add(item.url);
        return true;
      }).map(row => ({...row, news:true}));
  }
  if (mode === "event") {
    rows.sort(({event: a}, {event: b}) => {
      const past = a.end < today;
      if (past !== (b.end < today)) return past ? 1 : -1;
      return past ? b.end.localeCompare(a.end) : a.start.localeCompare(b.start);
    });
  } else {
    const latest = row => (!key || key === "选课手册") && row.item.tag === "新学期手册";
    rows.sort((a, b) => Number(latest(b)) - Number(latest(a)) || b.rank - a.rank);
  }
  return rows;
}

export function lastCheck(value) {
  if (!value) return "尚未同步";
  const date = new Date(value);
  if (!Number.isFinite(+date)) return "时间未知";
  return date.toLocaleString("zh-CN", {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", timeZone:"Asia/Shanghai", hourCycle:"h23"});
}

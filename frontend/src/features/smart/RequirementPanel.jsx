import { groupCoverage } from "./completion.js";
import { Check, Search } from "lucide-react";
import { kindLabels, kindSummary, relevantGroups } from "./requirements.js";

export function NeedFilters({ sm }) {
  const { form: f, change, groups, busy } = sm;
  const options = relevantGroups(groups, { ...f, groupId: "" });
  const select = kinds => change({ kinds, groupId: "", category: "" });
  const toggle = k => select(f.kinds.includes(k) ? f.kinds.filter(x => x !== k) : [...f.kinds, k]);
  const sports = !f.kinds.length || f.kinds.includes("sports");
  return <div className="sm-needs">
    <div className="sm-line"><strong>要补的类别</strong><small>可多选</small></div>
    <div className="sm-kind-buttons" role="group" aria-label="需要修读的课程类别">
      <button type="button" aria-pressed={!f.kinds.length} onClick={() => select([])}>全部缺口</button>
      {Object.entries(kindLabels).map(([id, label]) => <button type="button" key={id}
        aria-pressed={f.kinds.includes(id)} onClick={() => toggle(id)}>
        {f.kinds.includes(id) && <Check size={14} />}{label}
      </button>)}
    </div>
    <p>按培养方案核对已修、在修和本轮已选。已满足的分项会跳过，选课不算已获学分。</p>
    {sports && <label>体育班面向对象
      <select value={f.audience} onChange={e => change({ audience: e.target.value })}>
        <option value="">仅男女均可的班</option>
        <option value="男">男生可选（含不限）</option>
        <option value="女">女生可选（含不限）</option>
      </select>
    </label>}
    {(options.length > 0 || f.groupId) && <label>进一步限定分项
      <select value={f.groupId} onChange={e => change({groupId: e.target.value})}>
        <option value="">所选类别的所有缺口</option>
        {f.groupId && !options.some(g => g.id === f.groupId) && <option value={f.groupId}>已无对应缺口</option>}
        {options.map(g => <option key={g.id} value={g.id}>{g.name} · 缺 {g.remaining} 分</option>)}
      </select>
    </label>}
    {!busy && <button type="button" className="sm-main sm-full" onClick={() => sm.run("scan")}>
      <Search />{sm.scan ? "重新筛选" : "自动筛选所需课程"}
    </button>}
    <small>只生成方案，提交前需要确认。</small>
  </div>;
}

function Line({ group, scan, chosen, available }) {
  const g = group;
  const coverage = groupCoverage(g, scan);
  const matched = new Set(available.filter(s => s.groupId === g.id).map(s => s.kchId)).size;
  const picked = chosen.filter(s => s.groupId === g.id);
  const points = picked.reduce((n, s) => n + s.creditValue, 0);
  const shortfall = Math.max(0, Number((g.remaining - points).toFixed(5)));
  const status = g.requiresReview ? "节点待核对" : g.passed ? "已满足" : !g.remaining ? "预计满足" : "待补 " + g.remaining + " 分";
  const reason = !g.remaining ? "" : !g.catalog && !g.codes.length ? "暂无可确认的未修课号，请核对培养方案" :
    scan.table.currentCredit >= scan.table.maxCredit ? "本轮已达学分上限" :
    !matched && coverage === "partial" ? "相关课程未查完，暂不能判断是否有可选班" :
    !matched && coverage === "outside" ? "本次未查询对应大类" :
    !matched ? "本次已查范围内没有符合条件的教学班" :
    !picked.length ? "已核对 " + matched + " 门可选课，当前组合未选入" :
    "拟选 " + picked.length + " 门 · " + points + " 分" + (shortfall ? "，仍差 " + shortfall + " 分" : "，预计补足");
  return <div className="sm-need-line">
    <div><strong>{g.name}</strong>
      <b className={g.remaining || g.requiresReview ? "sm-warn" : "sm-good"}>{status}</b></div>
    <p>{["已获 " + g.earned + " / " + g.required + " 分", g.studying && "在修 " + g.studying + " 分",
      g.selected && "本轮已选 " + g.selected + " 分"].filter(Boolean).join(" · ")}</p>
    {reason && <span>{reason}{matched > 0 && coverage === "partial" && " · 仍有课程未查完"}</span>}
  </div>;
}

export function NeedReport({ form, scan, plan }) {
  const rows = relevantGroups(scan.needs.requirements, form);
  const pending = rows.filter(g => g.remaining > 0 || g.requiresReview);
  const covered = rows.filter(g => !g.remaining && !g.requiresReview);
  const passed = covered.filter(g=>g.passed);
  const expected = covered.filter(g=>!g.passed);
  const render = g => <Line key={g.id} group={g} scan={scan} chosen={plan.chosen} available={plan.available}/>;
  return <section className="sm-report" aria-label="修读需求核对">
    <div className="sm-line"><h3>{kindSummary(form.kinds)}</h3><small>{rows.length} 个分项</small></div>
    {!rows.length && <p className="sm-warn">培养方案中未识别出对应分项。请打开「学业情况」核对分项原名，也可选「全部缺口」查看。</p>}
    {pending.map(render)}
    {passed.length > 0 && <details open={!pending.length || passed.length <= 3}>
      <summary>已满足 · {passed.length} 项</summary>
      {passed.map(render)}
    </details>}
    {expected.length > 0 && <details open={expected.length <= 3}>
      <summary>在修或已选通过后预计满足 · {expected.length} 项</summary>
      {expected.map(render)}
    </details>}
    {pending.some(g => g.kinds.length > 1) && <p>同一分项含多种课程性质。缺口按整个分项计算，只匹配所选类别的课号。</p>}
    {pending.some(g => g.catalog) && <p>按 2026–2027 学年第二学期手册核对课号。请确认校区、专业禁选和开课备注。</p>}
    {pending.some(g => g.kind === "sports") && <p>体育班按手册核对面向对象和中级先修课。请核对是否外出实习、是否已修同一项目。</p>}
    <p>已选和在修按通过后估算，最终学分以教务系统认定为准。</p>
  </section>;
}

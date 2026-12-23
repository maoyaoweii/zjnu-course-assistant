import { useState } from "react";
import { CalendarDays, Check, ListFilter, WandSparkles } from "lucide-react";
import { daySummary, matchPicker, weekday } from "./picking.js";

const days = [1,2,3,4,5,6,7];

export function PickFilters({sm}) {
  const {form:f, change} = sm;
  const setDays = allowedDays => change({ allowedDays,
    blockedDays:f.blockedDays.filter(n => !allowedDays.includes(n)),
    preferredDay:allowedDays.includes(f.preferredDay) ? f.preferredDay : 0 });
  const select = n => setDays(f.allowedDays.includes(n)
    ? f.allowedDays.filter(i=>i!==n) : [...f.allowedDays,n].sort());
  return <div className="sm-pick-filters">
    <div role="group" aria-label="选班方式" className="sm-modes">
      <button type="button" aria-pressed={!f.manual} onClick={()=>change({manual:false})}><WandSparkles/>自动匹配</button>
      <button type="button" aria-pressed={f.manual} onClick={()=>change({manual:true})}><ListFilter/>手动选班</button>
    </div>
    <p>{f.manual ? "列出符合条件的班，满班也可勾选等空位。只补选你勾选的班。" : "自动组合无冲突的教学班。先看方案，确认后才会提交。"}</p>
    <div className="sm-line sm-day-title"><strong><CalendarDays/>允许上课的星期</strong>
      <button type="button" className="sm-link" onClick={()=>change({allowedDays:[],blockedDays:[],preferredDay:0})}>不限</button>
    </div>
    <div role="group" aria-label="允许上课的星期" className="sm-toggles">
      {days.map(n=><button key={n} type="button" aria-label={"允许"+weekday(n)} aria-pressed={f.allowedDays.includes(n)} onClick={()=>select(n)}>{weekday(n)[1]}</button>)}
    </div>
    <div className="sm-day-preset">
      <button type="button" className="sm-link" onClick={()=>change({allowedDays:[1,2],preferredDay:2,blockedDays:[]})}>只选周一、周二 · 周二优先</button>
      <select value={f.preferredDay} aria-label="优先上课日" onChange={e=>change({preferredDay:Number(e.target.value)})}>
        <option value={0}>不设优先</option>
        {(f.allowedDays.length ? f.allowedDays : days).filter(n=>!f.blockedDays.includes(n)).map(n=><option key={n} value={n}>{weekday(n)}优先</option>)}
      </select>
    </div>
    <p>{daySummary(f)}。多次上课的班须全部落在允许日内。</p>
  </div>;
}

export function PickPanel({sm,Row}) {
  const [query,setQuery] = useState("");
  const [limit,setLimit] = useState(16);
  const {pool, selected, mark, choices} = sm;
  const shown = pool.filter(r=>matchPicker(r, query));
  const fullCount = pool.filter(r=>r.full).length;
  return <section className="sm-picker" aria-label="手动选择教学班">
    <div className="sm-line"><h2><ListFilter/>手动选班</h2>
      <button type="button" className="sm-link" disabled={!selected.length} onClick={()=>mark([])}>清空勾选</button>
    </div>
    <p>可选 {pool.length-fullCount} 个班 · 满班 {fullCount} 个 · 已勾选 {choices.length} 个。相互冲突或同一课程的多个班只选其一。</p>
    {!!pool.length && <>
      <div className="sm-pick-search">
        <input type="search" value={query} aria-label="搜索候选班" placeholder="搜课程、班号、教师或地点" onChange={e=>{setQuery(e.target.value);setLimit(16)}}/>
        <button type="button" className="sm-outline" disabled={!shown.length} onClick={()=>mark([...new Set([...selected,...shown.map(r=>r.key)])])}>勾选当前 {shown.length} 个</button>
      </div>
      <div className="sm-pick-list">
        {shown.slice(0,limit).map(({c,full,key})=>{
          const checked=selected.includes(key);
          return <label className="sm-pick-row" key={key} data-checked={checked}>
            <input type="checkbox" aria-label={"勾选"+c.courseName+c.classNo} checked={checked} onChange={()=>mark(checked ? selected.filter(k=>k!==key) : [...selected,key])}/>
            <Row item={c} badge={full ? "满班 · 可等候" : "可选"} />
          </label>;
        })}
        {!shown.length && <p>搜索范围内没有匹配的班。清空搜索可查看其余候选。</p>}
        {limit<shown.length && <button type="button" className="sm-link sm-full" onClick={()=>setLimit(l=>l+24)}>再看 24 个班</button>}
      </div>
      {!!choices.length && <p className="sm-picked">已勾选 {choices.map(r=>r.c.courseName+" "+r.c.classNo).join("、")}</p>}
    </>}
    {!pool.length && <p>暂无符合条件、时间明确且教学班编号可核实的班。可调整星期或课程范围后重新筛选。</p>}
  </section>;
}

import { useMemo, useState } from "react";
import { CalendarDays, ChevronDown, MonitorPlay, Plus, Search, X } from "lucide-react";
import { maxJieci, maxWeek, weekdayNames } from "../../shared/constants.js";
import { slotSummary } from "./slots.js";
import { calendarCells, toggleSlot } from "./slotSearch.js";
import "./slots.css";

const periods = Array.from({length:maxJieci}, (_,i)=>i+1);
export function SlotBoard({sm, entries, open, setOpen}) {
  const [week, setWeek] = useState(0);
  const [multi,setMulti] = useState(false);
  const [combine,setCombine] = useState(false);
  const {form:f,plan,busy,searchSlots} = sm;
  const slots = f.timeSlots;
  const cells = useMemo(()=>calendarCells(entries,plan?.chosen,week),[entries,plan?.chosen,week]);
  const show = (list,online) => {
    if (busy) return;
    if (f.mode === "slot" || slots.length || combine) searchSlots(list,online);
    else if (list.length) searchSlots(list,online,true);
    else sm.change({onlineOnly:online});
  };
  function select(day,period) {
    const next = toggleSlot(slots,day,period,multi);
    const online = day>=6 && !period ? true : f.onlineOnly;
    if (!multi) show(next, online);
    else sm.change({timeSlots:next,onlineOnly:online,...(f.mode!=="slot" && !slots.length && !combine ?
      {mode:"slot",strategy:"all",manual:true,maxCourses:f.maxCourses||"1",groupId:"",kinds:[]} : {})});
  }
  const title = slotSummary(f);
  return <section className="sm-panel sb-panel" aria-label="课表找课">
    <div className="sm-line sb-heading">
      <button type="button" className="sb-title" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <CalendarDays/>课表找课<ChevronDown className={open?"sb-up":""}/>
      </button>
      <div className="sb-quick">
        <button type="button" disabled={busy} onClick={()=>show([[6,0],[7,0]],true)}><MonitorPlay/>周末网课</button>
        <button type="button" disabled={busy} onClick={()=>show([[7,0]],true)}>周日网课</button>
      </div>
    </div>
    {(title || f.onlineOnly) && <div className="sb-query">
      <Search/><strong>{title || "不限时段"}{f.onlineOnly && " · 仅网课"}</strong>
      <button className="sm-link" type="button" disabled={busy} onClick={()=>sm.change({timeSlots:[],onlineOnly:false})}>
        <X/>清空时段</button>
    </div>}
    {!open && !title && <p>展开课表，点节次找课。周末快捷查询会搜索周六、周日的网课。</p>}
    {open && <>
      <div className="sb-options">
        <label>显示<select aria-label="课表显示周次" value={week} onChange={e=>setWeek(Number(e.target.value))}>
          <option value={0}>整学期</option>
          {Array.from({length:maxWeek},(_,i)=><option key={i} value={i+1}>第 {i+1} 周</option>)}
        </select></label>
        <label><input type="checkbox" checked={multi} disabled={busy} onChange={e=>setMulti(e.target.checked)}/>多选时段</label>
        <label><input type="checkbox" checked={f.onlineOnly} disabled={busy} onChange={e=>multi || !slots.length ?
          sm.change({onlineOnly:!f.onlineOnly}) : show(slots,!f.onlineOnly)}/>仅网课</label>
        {f.mode!=="slot" && !slots.length && <label><input type="checkbox" disabled={busy} checked={combine}
          onChange={e=>setCombine(e.target.checked)}/>叠加当前筛选</label>}
        {multi && <button type="button" disabled={busy||!slots.length} onClick={()=>show(slots,f.onlineOnly)}>查询所选时段</button>}
      </div>
      <p>点格子查该节，点星期查全天。周六、周日列头默认查网课。{multi && "勾选的时段匹配任一项即可。"}周次只改变课表显示，查询与冲突检查覆盖整学期。</p>
      <div className="sb-legend"><span>本轮已选</span><span>本次拟选</span><span>查询时段</span></div>
      <div className="sb-matrix">
        <table aria-label="本轮已选与拟选课表">
          <thead><tr><th scope="col">节</th>{weekdayNames.map((label,i)=><th scope="col" key={label}>
            <button type="button" aria-label={"查"+label+(i>=5?"全天网课":"全天课程")} disabled={busy}
              aria-pressed={slots.some(([d,p])=>d===i+1 && !p)} onClick={()=>select(i+1,0)}>
              {label}{i>=5 && <MonitorPlay/>}
            </button>
          </th>)}</tr></thead>
          <tbody>{periods.map(p=><tr key={p}>
            <th scope="row">{p}</th>
            {weekdayNames.map((label,i)=>{
              const d=i+1;
              const cell=cells.get(d+"/"+p) || [];
              const active=slots.some(([n,t])=>d===n && (!t || t===p));
              const names=cell.map(c=>(c.planned?"拟选 ":"")+c.label).join("、");
              const text=label+"第"+p+"节";
              return <td key={d}>
                <button type="button" disabled={busy} data-kind={!cell.length?"free":cell.every(c=>c.planned)?"plan":"taken"}
                  aria-label={"查"+text+"课程"+(names?"，"+names:"")} aria-pressed={active}
                  title={text+(names?" · "+names:"")+" · 点击查课"} onClick={()=>select(d,p)}>
                  {cell.length ? <span>{cell[0].label}{cell.length>1?" +"+(cell.length-1):""}</span> : <Plus/>}
                </button>
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
      <p>同一格可分周上课。多节课只要覆盖所选时段就会列出，请留意其余节次。点击只查询，确认后才会补选。</p>
    </>}
  </section>;
}

import { exclusionKey } from "./planner.js";
import { Feedback, ScanProgress, ScanReport } from "./ScanStatus.jsx";
import { PartialResults } from "./PartialResults.jsx";
import { explainEmpty } from "./diagnostics.js";
import { NeedFilters, NeedReport } from "./RequirementPanel.jsx";
import { kindSummary } from "./requirements.js";
import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ArrowUpRight, CheckCheck, Clock3, ListChecks, RefreshCw, Search, SlidersHorizontal, Sparkles, Timer, X } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogHeader, DialogTitle, DialogPanel, DialogFooter } from "../../components/ui/dialog";
import { modes, defaults, artMode, checked, signature } from "./engine.js";
import { useSmart, timeLabel } from "./useSmart.js";
import { PickFilters, PickPanel } from "./PickPanel.jsx";
import { daySummary } from "./picking.js";
import { SlotBoard } from "./SlotBoard.jsx";
import { slotSummary, isOnlineClass, matchesTimeSlots } from "./slots.js";
import { clientType, signalWatch, watchHint } from "./watch.js";
import "./smart.css";

const dayNames = ["一","二","三","四","五","六","日"];
const statusText = { success:"已选中", pending:"待筛选", failed:"未选中", uncertain:"待核对" };
const quickBlocks = [
  ["避开早八", "blockedPeriods", [1,2]], ["避开晚课", "blockedPeriods", [10,11,12,13]], ["留空周末", "blockedDays", [6,7]],
];
const chooseLabel = f => f.strategy === "all" || f.mode === "custom" ? "全部符合" : "按需补足";
function ToggleSet({items, value, change, prefix}) {
  return <div className="sm-toggles">{items.map((item,i) =>
    <button key={item} type="button" aria-label={prefix+item} aria-pressed={value.includes(i+1)}
      onClick={() => change(value.includes(i+1) ? value.filter(n=>n!==i+1) : [...value,i+1])}>{item}</button>)}</div>;
}

function SmartFilters({ sm, categories, showBoard }) {
  const { form: f, change, busy } = sm;
  const field = key => ({value:f[key], onChange: e => change({[key]: e.target.value})});
  return <div className="sm-panel sm-filters">
    <div className="sm-line"><h2><SlidersHorizontal/>筛选条件</h2>
      <button className="sm-link" disabled={busy} onClick={() => change(defaults)}>重置</button></div>
    <fieldset disabled={busy}>
      <PickFilters sm={sm}/>
      <div className="sm-line"><strong>需要哪些课</strong></div>
      <div className="sm-modes">{Object.entries(modes).map(([key,label])=>
        <button type="button" key={key} aria-pressed={key === f.mode} className={key==="slot"?"sm-slot-mode":""}
          onClick={() => {
            if (key==="slot") {
              if (f.mode!=="slot") change({mode:key, kinds:[], groupId:"", strategy:"all", manual:true, maxCourses:f.maxCourses||"1"});
              showBoard();
            } else change({ mode:key, kinds:[], audience:"", query:"", category:"", groupId:"", strategy:key === "custom" ? "all":"needed" });
          }}>{label}</button>)}</div>
      {f.mode==="slot" && <p>默认勾选教学班，最多新增 1 门。可搭配下方条件，或切换到自动匹配。</p>}
      {artMode(f.mode) && <p>按 2026–2027 学年第二学期手册核对艺术素养课号。{f.mode === "art" ? "只匹配鉴赏、欣赏和赏析类课名。" : "包括艺术实践课。"}</p>}
      {f.mode === "plan" && <NeedFilters sm={sm} />}
      {!artMode(f.mode) && <label>选课大类<select {...field("category")}><option value="">全部大类</option>
        {categories.map(c=><option key={c.id} value={String(c.id)}>{c.name}</option>)}</select></label>}
      <label>{f.mode === "custom" ? "课名或课号（必填）" : "限定课名或课号"}<input {...field("query")} placeholder="例如 影视，戏剧，钢琴" /></label>
      <label>排除课程、教师、班号或地点<input {...field("exclude")} placeholder="多个词用逗号分隔" /></label>
      <label>优先教师<input {...field("preferredTeacher")} placeholder="可选，同等条件下优先" /></label>
      {f.mode !== "custom" && f.mode !== "slot" && <div className="sm-strategy">
        <div className="sm-modes">
          <button aria-pressed={f.strategy==="needed"} onClick={()=>change({strategy:"needed"})}>按需补足</button>
          <button aria-pressed={f.strategy==="all"} onClick={()=>change({strategy:"all"})}>全部符合</button>
        </div>
        <p>{f.strategy === "all" ? "在上限内尽量多选，可能超过分项缺口。请确认确实需要这些课。" : "达到各分项缺口后停止，不重复选同一门课。"}</p>
      </div>}
      <div className="sm-pair">
        <label>最多新增门数<input type="number" min="1" step="1" {...field("maxCourses")} placeholder="不另限" /></label>
        <label>最多新增学分<input type="number" min="0.1" step="0.5" {...field("maxCredits")} placeholder="不另限" /></label>
      </div>
      <div className="sm-quick">{quickBlocks.map(([label,key,values]) => {
        const selected = values.every(i => f[key].includes(i));
        return <button key={label} aria-pressed={selected} onClick={() => change({[key]:selected ? f[key].filter(i=>!values.includes(i)) : [...new Set([...f[key],...values])]})}>{label}</button>;
      })}</div>
      <details className="sm-times" open={f.blockedDays.length + f.blockedPeriods.length > 0 || undefined}>
        <summary>避开指定星期或节次</summary>
        <p>点亮的星期或节次不排课</p>
        <ToggleSet items={dayNames} prefix="避开周" value={f.blockedDays} change={blockedDays=>change({blockedDays})}/>
        <ToggleSet items={Array.from({length:13},(_,i)=>i+1)} prefix="避开节次" value={f.blockedPeriods} change={blockedPeriods=>change({blockedPeriods})}/>
      </details>
    </fieldset>
    {!!sm.removed.length && <p>已排除 {sm.removed.length} 个班。重置或切换筛选方式会清空排除记录。</p>}
      {!busy && <button className="sm-main sm-full" onClick={() => f.mode==="slot" && !f.timeSlots.length ? showBoard() : sm.run("scan")}><Search />{f.mode==="slot"&&!f.timeSlots.length?"选择课表时段":sm.scan ? "重新筛选" : f.manual ? "查找教学班" : f.mode === "plan" ? "自动筛选所需课程" : "开始筛选"}</button>}
  </div>;
}

function Row({item:c, reason, action, badge}) {
  const available = Number(c.capacity)-Number(c.selectedCount);
  return <div className="sm-row">
    <div className="sm-info">
      <div className="sm-tags">{badge && <span className={badge === "暂拟" ? "sm-good" : ""}>{badge}</span>}<strong>{c.courseName}</strong>{c.classNo && <small>{c.classNo} 班</small>}
        {Number.isFinite(c.creditValue) && <span>{c.creditValue} 学分</span>}
        {c.classNo && isOnlineClass(c) && <span className="sm-good">网课</span>}
        {!reason && available > 0 && Number.isFinite(available) && <span className="sm-good">余 {available} 位</span>}
      </div>
      <p>{[c.teacherName, c.sksj, c.location].filter(Boolean).join("　")}</p>
      {!reason && (badge || c.groupName) && <p>{[badge && c.categoryName, badge && c.kchId, c.groupName].filter(Boolean).join(" · ")}</p>}
      {c.audience && <p>体育班面向对象　{c.audience === "不限" ? "男女均可" : c.audience + "生"}</p>}
      {c.remark && !reason && <p>开课备注　{c.remark}</p>}
      {reason && <p className="sm-reason">{reason}</p>}
    </div>{action}
  </div>;
}

function Exclusions({items, sm}) {
  const [limit, setLimit] = useState(25);
  const [open,setOpen] = useState(sm.removed.length > 0);
  const removed = new Set(sm.removed);
  const ordered = open && removed.size
    ? [...items.filter(r => removed.has(exclusionKey(r.section))), ...items.filter(r => !removed.has(exclusionKey(r.section)))]
    : items;
  return <details className="sm-skipped" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>未入选明细 · {items.length} 条</summary>
    {open && ordered.slice(0,limit).map(({section:c, reason},i)=><Row key={i} item={c} reason={reason}
      action={c.doJxbId && removed.has(exclusionKey(c)) ? <button className="sm-link" onClick={()=>sm.discard(exclusionKey(c))}>恢复</button> : null}/>)}
    {open && limit < items.length && <button className="sm-outline" onClick={() => setLimit(limit+25)}>再看 25 条（剩余 {items.length-limit}）</button>}
  </details>;
}

function Results({ sm, stale, ask }) {
  const { scan, plan, form: f, removed, busy } = sm;
  if (sm.phase === "scan") return <ScanProgress progress={sm.progress}/>;
  if (!scan && sm.error) return <p>这次操作未完成，具体原因见上方。{sm.diagnostic?.preview && "本次筛选没有提交选课。"}</p>;
  if (!scan || !plan) return <div className="sm-empty">
    <span><ListChecks/></span><h3>{busy ? "正在处理" : sm.history.length ? "本次记录已保留" : "先筛选，再确认"}</h3>
    <p>{f.manual ? "勾选想上的教学班，选择立即补选或等待空位。未勾选的班不会提交。" : "助手会核对已修、在修、课表和余量。排除一个班后自动重排。"}</p>
    <p>{daySummary(f)} · {chooseLabel(f)}</p>
  </div>;
  const skipped = [...plan.skipped,...scan.ignored];
  const relevant = scan.needs.groups.filter(g => artMode(f.mode) && g.art);
  const out = scan.table.currentCredit >= scan.table.maxCredit;
  const inScope = (f.timeSlots.length || f.onlineOnly) ? new Set(scan.sections.filter(c=>
    matchesTimeSlots(c,f) && (!f.onlineOnly || isOnlineClass(c))).map(c=>c.kchId)).size : scan.matched;
  return <>
    {!!f.category && !artMode(f.mode) && <div className="sm-line sm-scope">
      <span>当前仅查 {scan.stats.sources[0]?.name || "指定大类"}</span>
      <button className="sm-link" onClick={()=>sm.run("scan",false,"")}>取消大类限制并重查</button>
    </div>}
    {scan.partial ? <PartialResults key={scan.when} sm={sm} stale={stale} Row={Row}/> : <>
    <div className="sm-stats">
      <div><small>匹配课程</small><strong>{inScope} <i>门</i></strong></div>
      <div><small>本次拟选</small><strong>{plan.chosen.length} <i>门</i></strong></div>
      <div><small>拟新增</small><strong>{plan.credits} <i>学分</i></strong></div>
      <div><small>选后学分</small><strong>{Number((scan.table.currentCredit + plan.credits).toFixed(5))}<i> / {scan.table.maxCredit}</i></strong></div>
    </div>
    {f.manual ? <PickPanel key={scan.when} sm={sm} Row={Row}/> :
      !plan.chosen.length && <div className="sm-none">{explainEmpty(scan,plan,removed)}</div>}
    {f.manual && !!sm.choices.length && !plan.chosen.length && <p className="sm-warn">勾选的班暂时没有空位，可开启自动补选等待余量。</p>}
    </>}
    <ScanReport scan={scan} plan={plan} refresh={() => sm.run("scan", true)}/>
    {f.mode === "plan" && <NeedReport form={f} scan={scan} plan={plan} />}
    {!!relevant.length && <div className="sm-tags sm-gaps">{relevant.map(g=><span key={g.id}>{g.name}　待补 {g.remaining} 分</span>)}</div>}
    {(!scan.partial || !plan.available.length) && plan.unknownTimeCount > 0 && <p className="sm-warn">已有 {plan.unknownTimeCount} 门时间不全，只能检查已公布的时段。请留意实践课等后续安排。</p>}
    {plan.approximate && <p className="sm-warn">本次搜索规模较大，已给出可行组合，可能还有门数更多的组合。</p>}
    {scan.fallback && <p className="sm-warn">独立成绩单暂不可用，本次依据培养方案查重，请核对其他已修课。</p>}
    {!scan.partial && stale && <p className="sm-warn">已选课表发生变化，请重新筛选。</p>}
    {!scan.partial && f.manual && !!plan.chosen.length && <h2>当前可提交</h2>}
    {!scan.partial && plan.chosen.map(c=><Row key={c.doJxbId} item={c} action={!f.manual && <button className="sm-link" aria-label={"排除"+c.courseName+c.classNo} onClick={()=>sm.discard(exclusionKey(c))}><X/>排除</button>}/>)}
    {!scan.partial && !plan.done && !out && <div className="sm-actions">
      <button className="sm-main" disabled={stale || !plan.chosen.length} onClick={()=>ask("batch")}><CheckCheck/>一键补选 {plan.chosen.length} 门</button>
      <div className="sm-auto">
        <button disabled={stale || (f.manual && !sm.choices.length)} className="sm-outline" onClick={()=>ask("watch")}><Timer/>{f.manual ? "勾选班级自动补选" : "有空位自动补选"}</button>
        <select aria-label="自动补选时长" value={f.duration} onChange={e=>sm.change({duration:Number(e.target.value)})}>
          {[10,30,60,120,240,480].map(v=><option key={v} value={v}>{v} 分钟</option>)}
        </select>
      </div>
    </div>}
    {!scan.partial && <p>提交前会再核对余量。退选受学校开放时间、开班人数等限制，不能保证可退。</p>}
    {skipped.length > 0 && <Exclusions items={skipped} sm={sm} key={removed.length ? "removed" : "rest"}/>}
  </>;
}

function ConfirmSelection({ sm, kind, close, stale, categories }) {
  const { plan, form:f, scan } = sm;
  if (!kind || !scan || !plan || scan.partial) return null;
  const watch = kind === "watch";
  const category = categories.find(c => String(c.id)===f.category);
  const group = scan.needs.groups.find(g=>g.id===f.groupId);
  const limits = [f.maxCourses && f.maxCourses + " 门", f.maxCredits && f.maxCredits + " 学分"].filter(Boolean).join("、");
  return <Dialog open={!!kind} onOpenChange={open=>{if(!open)close()}}>
    <DialogPopup>
      <DialogHeader><DialogTitle>{watch ? "开启有空位自动补选" : "确认补选 " + plan.chosen.length + " 门课"}</DialogTitle>
        <DialogDescription>{watch ? (plan.chosen.length ? "立即提交当前方案，再约每 60 秒复查一次，" : "暂不提交，约每 60 秒复查一次，") + "最多等待 " + f.duration + " 分钟。" + (f.manual ? "只会提交下列勾选的班，不会替换为其他班。" : "符合条件的新教学班也会直接提交，不再逐门询问。") : "仅向教务系统提交下面列出的教学班，其他课程保持不变。"}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="sm-confirm">
          <p>{f.manual ? "手动选班" : "自动匹配"} · {daySummary(f)}</p>
          {(f.timeSlots.length>0 || f.onlineOnly) && <p className="sm-good">{slotSummary(f)||"不限时段"}{f.onlineOnly && " · 仅网课"}{f.timeSlots.length>0 && "　任一所选时段匹配即可，其他上课节次也会核对冲突。"}</p>}
          {watch && f.manual && <p>立即提交 {plan.chosen.length} 个班。与已选课冲突、同课其他班或达到上限的班会跳过。</p>}
          <strong>{modes[f.mode]} · {chooseLabel(f)} · {limits || "以本轮学分上限为限"}</strong>
          {f.mode === "plan" && <p>{kindSummary(f.kinds)}
            {(!f.kinds.length || f.kinds.includes("sports")) && " · 体育班 " + (f.audience ? f.audience+"生可选" : "仅男女均可")}</p>}
          <p>{[category?.name,group?.name, f.query && "匹配 " + f.query, f.exclude && "排除 " + f.exclude, f.preferredTeacher && "优先 " + f.preferredTeacher].filter(Boolean).join(" · ")}</p>
          {f.blockedDays.length+f.blockedPeriods.length>0 && <p>避开 {[...f.blockedDays.map(i=>"周"+dayNames[i-1]), ...f.blockedPeriods.map(i=>"第"+i+"节")].join("、")}</p>}
          {watch && f.manual ? sm.choices.map(({c,key})=><Row key={key} item={c} badge={plan.chosen.includes(c) ? "立即提交" : "仅等此班"}/>) :
            plan.chosen.map(c=><Row key={c.doJxbId} item={c} />)}
          {watch && !f.manual && !!sm.removed.length && <p>已手动排除 {sm.removed.length} 个班，后续查询仍跳过这些班。</p>}
          {!plan.chosen.length && <p>目前没有符合条件的教学班，开启后将等待空位。</p>}
          {plan.unknownTimeCount>0 && <p className="sm-warn">已有 {plan.unknownTimeCount} 门课的时间不完整，仍有冲突可能。</p>}
          <p>退选受学校规则限制。遇到课表变更、结果不明或待筛选，剩余提交会停止。{watch && watchHint(clientType())}</p>
          {watch && <p>启动后自动保持监控。临时断网会延迟重查，不会重发结果不明的申请。请勿与其他补选任务并行。</p>}
          {stale && <p className="sm-warn">课表已更新，请重新筛选。</p>}
        </div>
      </DialogPanel>
      <DialogFooter><Button variant="outline" onClick={close}>取消</Button>
        <Button disabled={sm.busy || stale} onClick={()=>{close();sm.run(kind)}}>{watch ? "确认开启自动补选" : "确认提交 " + plan.chosen.length + " 门"}</Button>
      </DialogFooter>
    </DialogPopup>
  </Dialog>;
}

export function SmartView() {
  const sm = useSmart();
  const app = useAppContext();
  const snap = useSnapshot(state);
  const panel = useRef(null);
  const board = useRef(null);
  const [open,setOpen] = useState(false);
  function showBoard() {
    setOpen(true);
    requestAnimationFrame(()=>board.current?.scrollIntoView({block:"start"}));
  }
  useEffect(()=>{
    const request = state.slotRequest;
    if (!request || state.activeTab!=="smart") return;
    state.slotRequest=null;
    if (request.session!==state.bootstrap?.smartSession || sm.busy) return;
    setOpen(!request.slots.length);
    sm.searchSlots(request.slots.map(([d,p])=>[d,p]),request.onlineOnly,true);
    if (!request.slots.length) showBoard();
  },[snap.slotRequest,snap.activeTab]);
  useEffect(() => {
    if (!(sm.scan || sm.error || sm.busy) || !panel.current || !panel.current.getClientRects().length) return;
    const top = panel.current.getBoundingClientRect().top;
    if (top > window.innerHeight * .35 || top < 0) panel.current.scrollIntoView({ block:"start" });
  }, [sm.scan, sm.error, sm.busy]);
  const [confirm,setConfirm] = useState(null);
  const [withdrawing,setWithdrawing] = useState(false);
  const stale = snap.timetableNeedsRefresh || (sm.scan && signature(sm.scan.table) !== signature(snap.timetable));
  async function withdraw(row) {
    if (withdrawing || sm.busy) return;
    setWithdrawing(true);
    try { await app.timetable.withdrawSelectedEntry(row); }
    catch(e) { app.showError(e); }
    finally {setWithdrawing(false)}
  }
  return <section className="smart-view" aria-label="智能补选">
    <div className="sm-wrap">
      <header className="sm-header"><div><h1><Sparkles/>智能补选</h1><p>按培养方案自动匹配，或手动勾选教学班。有空位时可自动补选。</p></div>
        <button className="sm-outline" onClick={()=>app.tree.switchTab("timetable")}>本轮已选 {snap.timetable.currentCredit} / {snap.timetable.maxCredit} 学分 <ArrowUpRight/></button>
      </header>
      <div className="sm-grid">
        <SmartFilters sm={sm} categories={snap.categories} showBoard={showBoard} />
        <div className="sm-stack">
          <div ref={board} className={open?"sb-open":""}>
            <SlotBoard sm={sm} entries={snap.timetable.entries} open={open} setOpen={setOpen}/>
          </div>
          <div ref={panel} className="sm-stack">
          {snap.timetableNeedsRefresh && <div className="sm-panel sm-line"><p className="sm-warn">请核对上一次提交的结果</p><button className="sm-outline" disabled={sm.busy||snap.timetableLoading} onClick={()=>app.tree.refreshTimetable().catch(app.showError)}><RefreshCw/>刷新本轮已选</button></div>}
          <Feedback sm={sm}/>
          {sm.phase==="watch" && <div className="sm-panel" role="status">
            <h2><Timer/>自动补选保活中</h2>
            <p>{slotSummary(sm.form)} {sm.form.onlineOnly && "仅网课"} {sm.form.manual ? "只盯已勾选的教学班" : "按确认的条件自动匹配"}</p>
            <div className="sm-guard-actions"><small>{watchHint(clientType())}</small>
              {clientType()==="windows" && <button className="sm-outline" onClick={()=>signalWatch("hide")}>收起到托盘</button>}
            </div>
          </div>}
          <div className="sm-panel">
            <div className="sm-line"><h2><ListChecks/>补选方案</h2>
              {sm.scan && <small><Clock3/>{timeLabel(sm.scan.when)} 查询</small>}
            </div>
            <Results sm={sm} stale={stale} ask={setConfirm} />
          </div>
          {!!sm.history.length && <div className="sm-panel">
            <div className="sm-line"><h2><CheckCheck/>本次操作记录</h2>
              <button className="sm-link" disabled={sm.busy || snap.timetableLoading || withdrawing} onClick={()=>app.tree.refreshTimetable().catch(app.showError)}><RefreshCw/>核对课表</button>
            </div>
            <p>记录仅保留到本次窗口关闭。需要退课时，请按学校规定逐门确认。</p>
            {sm.history.map((r,i)=>{
              const row = snap.timetable.entries.find(e=>checked(r.section,e));
              const old = sm.history.slice(0,i).some(it=>checked(r.section,it.section));
              const can = !old && row && String(row.sfktk)==="1" && row.doJxbId;
              return <div className="sm-row" key={r.when+"-"+i}>
                <div className="sm-info">
                  <strong>{r.section.courseName}　{r.section.classNo} 班</strong>
                  <p><span className={r.status==="success" ? "sm-good":"sm-warn"}>{statusText[r.status]}</span>　{timeLabel(r.when)} · {r.message}</p>
                </div>
                {!old && (can ? <button disabled={sm.busy || withdrawing || snap.timetableNeedsRefresh || snap.timetableLoading} className="sm-link sm-withdraw" onClick={()=>withdraw(row)}>手动退课</button>
                  : <small>{snap.timetableNeedsRefresh ? "需核对" : row ? "暂不可退" : "未在课表"}</small>)}
              </div>;
            })}
          </div>}
          </div>
        </div>
      </div>
      <ConfirmSelection sm={sm} kind={confirm} stale={stale} categories={snap.categories} close={()=>setConfirm(null)} />
    </div>
  </section>;
}


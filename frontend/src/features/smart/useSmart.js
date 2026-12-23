import { exclusionKey } from "./planner.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { cancelled, chooseOnce, clockEnd, failure, readLimit, requestSmart, scanId } from "./transport.js";
import { stoppedPreview } from "./completion.js";
import { waitForPlanner } from "./plannerKernel.js";
import { useAppContext } from "../../app/app-context.jsx";
import { buildNeeds } from "./needs.js";
import { state } from "../../app/state.js";
import { manualPool, selectedPlan, manualComplete, canRetryRead } from "./picking.js";
import { constraints, defaults, discover, readProfile, signature, submitPlan, sumCredits, validateFilters } from "./engine.js";

export const timeLabel = ms => new Date(ms).toLocaleTimeString("zh-CN", {hour12:false});
const initialFilters = { ...defaults, mode: "plan" };

const delay = (job, ms) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  job.wake = () => { clearTimeout(timer); resolve(); };
});

export function useSmart() {
  const app = useAppContext();
  const [form, setForm] = useState(initialFilters);
  const [scan, setScan] = useState(null);
  const [groups, setGroups] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [history, setHistory] = useState([]);
  const [phase, setPhase] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(null);
  const [diagnostic, setDiagnostic] = useState(null);
  const jobRef = useRef(null);
  const [keys,setKeys] = useState([]);
  const pool = useMemo(() => manualPool(scan, form), [scan, form]);
  const choices = useMemo(() => pool.filter(r=>keys.includes(r.key)), [pool, keys]);
  const selected = choices.map(r=>r.key);
  const plan = useMemo(() => scan ? selectedPlan(scan, form, removed, choices.map(r=>r.key)) : null, [scan, form, removed, choices]);
  const mark = next => { if (!jobRef.current) setKeys(next); };
  const busy = !!phase;
  function change(patch) {
    if (jobRef.current) return;
    setForm(prev => patch === defaults ? initialFilters : ({...prev, ...patch}));
    if (Object.keys(patch).some(k=>k!=="duration")) setKeys([]);
    setNote("");
    setError("");
    setDiagnostic(null);
    if (Object.keys(patch).some(key => !["duration","maxCourses","maxCredits","blockedDays","blockedPeriods","preferredTeacher","allowedDays","preferredDay"].includes(key))) {
      setScan(null);
      if (patch === defaults || "manual" in patch || "mode" in patch || "kinds" in patch || "groupId" in patch || "audience" in patch) setRemoved([]);
    }
  }
  function stop() {
    const job = jobRef.current;
    if (!job) return;
    job.stop = true;
    job.abortRead?.();
    job.wake?.();
    setNote(job.writing ? "已停止后续提交，正在核实已发出的申请…" : "正在停止…");
  }
  useEffect(() => () => {
    const job = jobRef.current;
    if (job) {
      job.stop = true;
      job.abortRead?.();
      job.wake?.();
      jobRef.current = null;
    }
  }, []);
  useEffect(() => {
    if (!phase || phase === "scan") return;
    const oldTitle = document.title;
    document.title = "智能补选运行中 · " + oldTitle;
    const confirm = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", confirm);
    return () => { document.title = oldTitle; window.removeEventListener("beforeunload", confirm); };
  }, [phase]);

  async function run(kind, forceLive = false, onlyId) {
    if (jobRef.current) return;
    const preview = kind === "scan", watch = kind === "watch";
    setDiagnostic(null);
    setProgress(null);
    setNote("");
    const account = state.bootstrap;
    if (!account?.authenticated || !account.smartSession) return setError("请从新版助手重新登录，当前服务尚未支持智能补选。");
    if (state.schedule.executing || state.timetableSubmitting || state.timetableLoading || state.grabSubmitting ||
        Object.values(state.grabTasks || {}).some(t => ["waiting","running"].includes(t.status)))
      return setError("请先完成其他课表操作或停止正在执行的选课任务。");
    if (state.timetableNeedsRefresh) return setError("有未核对的结果，请先刷新本轮已选并核实课表。");
    const filters = preview && onlyId != null ? {...form, category:String(onlyId)} : form;
    try { validateFilters(filters); } catch (e) { return setError(e.message); }
    if (!preview && (!plan || plan.done || scan.partial || signature(state.timetable) !== signature(scan.table)))
      return setError("课表或条件已变化，请重新筛选。");
    if (!preview && form.manual && !choices.length) return setError("请先勾选要补选的教学班。");
    if (!preview && !watch && !plan.chosen.length) return setError("没有能立即提交的班。");
    const job = { stop:false, session:account.smartSession, id:scanId(), started:Date.now(),
      mode:preview ? (forceLive ? "fresh" : "preview") : "live", until: watch ? Date.now() + Number(form.duration) * 60000 : Infinity };
    jobRef.current = job;
    const current = () => jobRef.current === job && account === state.bootstrap && account.authenticated;
    const ensure = () => {
      if (!current() || job.stop || state.auth.loginVisible || state.auth.busy) throw cancelled;
      if (Date.now() >= job.until) throw clockEnd;
    };
    const note = text => {
      if (!current() || job.stop) return;
      job.where = text;
      setNote(text);
    };
    const read = async (path, data) => {
      ensure();
      const step = { name:job.where, since:Date.now(), limit:readLimit(path) };
      job.step = step;
      if (preview) setProgress(old => ({...old, started:job.started, step}));
      const result = await requestSmart(job, path, data);
      ensure();
      return result;
    };
    const io = {
      excluded:removed, trackPreview: data => { job.preview = data; },
      ensure, note, get:read, post:read, allowPartial:preview, cachedPreview:job.mode === "preview",
      groups: groups => { if (current() && !job.stop) setGroups(groups); },
      progress: data => {
        if (preview && current() && !job.stop) setProgress(old => ({...old, ...data, started:job.started}));
      },
      choose: async payload => {
        ensure();
        job.writing = true;
        try { return await chooseOnce(payload); } finally { job.writing = false; }
      },
      table(table) {
        if (!current()) return;
        state.timetable = table;
        app.timetable.renderTimetableDetailAll();
        app.tree.renderTree();
      },
      uncertain: () => { if (current()) state.timetableNeedsRefresh = true; },
      record(section, status, message) {
        if (!current()) return;
        setHistory(old => [{ section, message, status, when: Date.now() }, ...old]);
      },
    };
    const categories = state.categories.map(({id,name}) => ({id,name}));
    setPhase(kind);
    setError("");
    if (preview) {
      setScan(null);
      if (filters !== form) { setForm(filters); setKeys([]); }
      state.timetableLoading = true;
    } else {
      state.smartRunning = true;
      state.timetableSubmitting = true;
      setScan(null);
    }
    try {
      if (preview) {
        const profile = await readProfile(io);
        const data = await discover(io, filters, categories, profile);
        ensure();
        note("计算无冲突组合");
        await waitForPlanner();
        ensure();
        const when = Date.now();
        setScan({...data, profile, when, elapsed:when-job.started});
        setGroups(data.needs.groups);
        setNote("");
        return;
      }
      const previous = [];
      const locked = new Set(scan.sections.filter(c => removed.includes(exclusionKey(c))).map(c => c.kchId + "|" + c.classNo));
      let table = scan.table;
      let batch = plan;
      let failures = 0;
      for (;;) {
        ensure();
        if (batch.chosen.length) {
          const result = await submitPlan(io, batch.chosen, table, account.smartSession);
          previous.push(...result.taken);
          table = result.table;
        }
        ensure();
        const complete = "已核对选中 " + previous.length + " 门，共 " + sumCredits(previous) + " 学分。";
        const outstanding = buildNeeds(scan.profile.status, table, scan.profile.grades, scan.profile.lessons);
        const satisfied = constraints(form, outstanding, [], previous).done ||
          (form.manual && manualComplete(choices, previous));
        if (!watch || batch.done || satisfied || table.currentCredit >= table.maxCredit) {
          setNote(complete + (watch && satisfied ? " 已达到设置的目标，自动补选已结束。" : ""));
          break;
        }
        const next = Math.min(Date.now() + 60000 * 2 ** Math.max(0, failures-1), job.until);
        if (!failures) setNote(complete + " 下次检查 " + timeLabel(next) + "，" + timeLabel(job.until) + " 结束。请保持窗口打开。");
        await delay(job, Math.max(0, next - Date.now()));
        ensure();
        // Reuse the complete profile, while fetching live enrollment and seats for each new round.
        job.id = scanId();
        let data;
        // Only transient read errors can be retried. Never repeat a write
        // after an uncertain response or use a partially loaded catalogue.
        batch = {chosen:[],done:false};
        try {
          data = await discover(io, form, categories, scan.profile, previous);
          failures = 0;
        } catch (e) {
          if (!canRetryRead(e) || ++failures > 3) throw e;
          const retry = Math.min(Date.now() + 60000 * 2 ** (failures-1), job.until);
          setNote(complete + " " + failure(e,job.where).message + " 暂停提交，" + timeLabel(retry) + " 再查（" + failures + "/3）。");
          continue;
        }
        ensure();
        if (signature(table) !== signature(data.table)) throw Error("本轮已选发生变化，自动补选已停止，请重新核对。");
        table = data.table;
        setGroups(data.needs.groups);
        const exclude = data.sections.filter(c => locked.has(c.kchId + "|" + c.classNo) || removed.includes(exclusionKey(c)));
        batch = selectedPlan(data, form, exclude.map(c => c.doJxbId), selected, previous);
        if (constraints(form, data.needs, [], previous).done) { setNote(complete + " 已达到设置的目标。"); break; }
      }
    } catch (e) {
      if (!current()) return;
      // Do not issue another request on throttling. Only retain the
      // current account's verified preview; authentication failures discard it.
      const interrupted = (e === cancelled && job.stop) || e?.status === 429;
      if (preview && interrupted && !state.auth.loginVisible && !state.auth.busy) {
        const data = stoppedPreview(job.preview, e === cancelled ? null : failure(e,job.where));
        if (data) {
          const when = Date.now();
          setScan({...data, when, elapsed:when-job.started});
          setNote("");
          return;
        }
      }
      if (e === cancelled || e === clockEnd) setNote(e === clockEnd ? "自动补选已到期，结果见下方记录。" :
        preview ? "已停止筛选，未提交任何课程。" : "已停止。已经提交的课程不会自动退选。");
      else {
        const problem = failure(e, job.where);
        setDiagnostic({...problem, preview, elapsed:Date.now()-job.started});
        setError(problem.message);
        setNote("");
        if (e?.status === 401 || e?.code === "session_expired") app.showError(e);
      }
    } finally {
      if (current()) {
        setPhase("");
        setProgress(null);
        if (preview) state.timetableLoading = false;
        else { state.timetableSubmitting = false; state.smartRunning = false; }
      }
      if (jobRef.current === job) jobRef.current = null;
    }
  }
  function discard(id) {
    if (!jobRef.current) setRemoved(v => v.includes(id) ? v.filter(s=>s!==id) : [...v,id]);
  }
  return { form, change, pool, selected, mark, choices, phase, busy, scan, plan, run, stop, removed, discard, history, groups, error, note, diagnostic, progress };
}


import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet, apiPost } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { buildNeeds } from "./needs.js";
import { state } from "../../app/state.js";
import { assemble, constraints, defaults, discover, readProfile, signature, submitPlan, sumCredits, validateFilters } from "./engine.js";

export const timeLabel = ms => new Date(ms).toLocaleTimeString("zh-CN", {hour12:false});
const initialFilters = { ...defaults, mode: "plan" };
const cancelled = Symbol("stop");
const clockEnd = Symbol("end");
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
  const jobRef = useRef(null);
  const plan = useMemo(() => scan ? assemble(scan, form, removed) : null, [scan, form, removed]);
  const busy = !!phase;
  function change(patch) {
    if (jobRef.current) return;
    setForm(prev => patch === defaults ? initialFilters : ({...prev, ...patch}));
    setNote("");
    setError("");
    if (Object.keys(patch).some(key => !["duration","maxCourses","maxCredits","blockedDays","blockedPeriods","preferredTeacher"].includes(key))) {
      setScan(null);
      if (patch === defaults || "mode" in patch || "kinds" in patch || "groupId" in patch || "audience" in patch) setRemoved([]);
    }
  }
  function stop() {
    const job = jobRef.current;
    if (!job) return;
    job.stop = true;
    job.wake?.();
    setNote("正在停止，等待已发出的请求返回…");
  }
  useEffect(() => () => {
    const job = jobRef.current;
    if (job) {
      job.stop = true;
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

  async function run(kind) {
    if (jobRef.current) return;
    const preview = kind === "scan", watch = kind === "watch";
    const account = state.bootstrap;
    if (!account?.authenticated || !account.smartSession) return setError("请从新版助手重新登录，当前服务尚未支持智能补选。");
    if (state.schedule.executing || state.timetableSubmitting || state.timetableLoading || state.grabSubmitting ||
        Object.values(state.grabTasks || {}).some(t => ["waiting","running"].includes(t.status)))
      return setError("请先完成其他课表操作或停止正在执行的选课任务。");
    if (state.timetableNeedsRefresh) return setError("有未核对的结果，请先刷新本轮已选并核实课表。");
    try { validateFilters(form); } catch (e) { return setError(e.message); }
    if (!preview && (!plan || plan.done || signature(state.timetable) !== signature(scan.table)))
      return setError("课表或条件已变化，请重新筛选。");
    const job = { stop:false, until: watch ? Date.now() + Number(form.duration) * 60000 : Infinity };
    jobRef.current = job;
    const current = () => jobRef.current === job && account === state.bootstrap && account.authenticated;
    const ensure = () => {
      if (!current() || job.stop || state.auth.loginVisible || state.auth.busy) throw cancelled;
      if (Date.now() >= job.until) throw clockEnd;
    };
    const io = {
      ensure,
      note: text => { if (current() && !job.stop) setNote(text); },
      get: async path => { ensure(); const data = await apiGet(path); ensure(); return data; },
      post: async (path, data) => { ensure(); const result = await apiPost(path, data); ensure(); return result; },
      choose: payload => { ensure(); return apiPost("/api/choose", payload); },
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
      state.timetableLoading = true;
    } else {
      state.smartRunning = true;
      state.timetableSubmitting = true;
      setScan(null);
    }
    try {
      if (preview) {
        const profile = await readProfile(io);
        const data = await discover(io, form, categories, profile);
        ensure();
        setScan({...data, profile, when: Date.now()});
        setGroups(data.needs.groups);
        setNote("");
        return;
      }
      const previous = [];
      const locked = new Set(scan.sections.filter(c => removed.includes(c.doJxbId)).map(c => c.kchId + "|" + c.classNo));
      let table = scan.table;
      let batch = plan;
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
        const satisfied = constraints(form, outstanding, [], previous).done;
        if (!watch || batch.done || satisfied || table.currentCredit >= table.maxCredit) {
          setNote(complete + (watch && satisfied ? " 已达到设置的目标，自动补选已结束。" : ""));
          break;
        }
        const next = Math.min(Date.now() + 60000, job.until);
        setNote(complete + " 下次检查 " + timeLabel(next) + "，" + timeLabel(job.until) + " 结束。请保持窗口打开。");
        await delay(job, Math.max(0, next - Date.now()));
        ensure();
        // Reuse the complete profile, while fetching live enrollment and seats for each new round.
        const data = await discover(io, form, categories, scan.profile, previous);
        ensure();
        if (signature(table) !== signature(data.table)) throw Error("本轮已选发生变化，自动补选已停止，请重新核对。");
        table = data.table;
        setGroups(data.needs.groups);
        const exclude = data.sections.filter(c => locked.has(c.kchId + "|" + c.classNo) || removed.includes(c.doJxbId));
        batch = assemble(data, form, exclude.map(c => c.doJxbId), previous);
        if (constraints(form, data.needs, [], previous).done) { setNote(complete + " 已达到设置的目标。"); break; }
      }
    } catch (e) {
      if (!current()) return;
      if (e === cancelled || e === clockEnd) setNote(e === clockEnd ? "自动补选已到期，结果见下方记录。" : "已停止。已经提交的课程不会自动退选。");
      else {
        setError(e?.message || "读取失败，请核对教务系统。");
        setNote("");
        if (e?.status === 401 || e?.code === "session_expired") app.showError(e);
      }
    } finally {
      if (current()) {
        setPhase("");
        if (preview) state.timetableLoading = false;
        else { state.timetableSubmitting = false; state.smartRunning = false; }
      }
      if (jobRef.current === job) jobRef.current = null;
    }
  }
  function discard(id) {
    if (!jobRef.current) setRemoved(v => v.includes(id) ? v.filter(s=>s!==id) : [...v,id]);
  }
  return { form, change, phase, busy, scan, plan, run, stop, removed, discard, history, groups, error, note };
}


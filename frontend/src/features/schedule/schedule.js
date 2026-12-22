import { apiGet, apiPost } from "../../api/client.js";
import { state } from "../../app/state.js";

export function goTo(view) {
  state.schedule.activeView = view;
}

export function createScheduleFeature({ getApp }) {
  const schedule = state.schedule;
  const busy = () => schedule.loading || schedule.solving || schedule.executing;

  function clearPlans() {
    schedule.plans = [];
    schedule.planMeta = null;
    schedule.selectedPlanIndex = 0;
    schedule.execution = null;
  }

  function applyState(data) {
    if (!Array.isArray(data?.candidates) || data.candidates.some(c => !Array.isArray(c?.classes))
        || !Array.isArray(data.rules?.rules) || !Array.isArray(data.catalogs?.rules)
        || !Array.isArray(data.catalogs?.weeks) || !Array.isArray(data.catalogs?.weekdays)
        || !data.credit) {
      schedule.loaded = false;
      clearPlans();
      throw new Error("排课数据不完整，请重新加载。");
    }
    schedule.candidates = data.candidates;
    schedule.rules = data.rules;
    schedule.catalogs = data.catalogs;
    schedule.credit = data.credit;
    schedule.loaded = true;
  }

  async function loadState() {
    if (busy()) return;
    const tabs = state.courseTabs;
    schedule.loading = true;
    try {
      const data = await apiGet("/api/schedule/state");
      if (tabs !== state.courseTabs) return;
      if (data.latestPlan?.planId !== schedule.planMeta?.planId) clearPlans();
      applyState(data);
    } finally {
      if (tabs === state.courseTabs) schedule.loading = false;
    }
  }

  async function changeCandidates(action, payload, message = "") {
    if (busy()) return;
    const tabs = state.courseTabs;
    schedule.loading = true;
    schedule.status = message;
    try {
      const result = await apiPost("/api/schedule/candidates" + action, payload);
      if (tabs !== state.courseTabs) return;
      clearPlans();
      applyState(result.state);
      schedule.status = "";
      return result;
    } catch (error) {
      if (tabs === state.courseTabs) schedule.status = error.message;
      throw error;
    } finally {
      if (tabs === state.courseTabs) schedule.loading = false;
    }
  }

  async function addFromTimetable(statuses) {
    const result = await changeCandidates("", { fromTimetable: true, statuses }, "正在导入当前课表…");
    if (!result) return;
    const parts = [`导入 ${result.added} 门课程`];
    if (result.updated) parts.push(`已有 ${result.updated} 门`);
    if (result.unresolved?.length) {
      parts.push(`无法确定所属大类：${result.unresolved.map((item) => item.courseName).join("、")}`);
    }
    schedule.status = parts.join(" · ");
    return result;
  }

  async function addFromSelection() {
    const tree = getApp().tree;
    const selection = tree.buildSelectionRule();
    const includes = [];
    for (const entry of selection.includes) {
      const { categoryId, kchId } = entry;
      const excluded = selection.excludes.filter((item) => item.categoryId === categoryId && item.kchId === kchId);
      if (!excluded.length || entry.type !== "course") {
        includes.push(entry);
        continue;
      }
      const classes = tree.classBucket(categoryId, kchId);
      if (!classes) throw new Error("请先展开课程树中排除了部分教学班的课程");
      for (const item of classes) {
        if (excluded.some((other) => other.classNo === item.classNo)) continue;
        includes.push({ categoryId, kchId, type: "class", classNo: item.classNo });
      }
    }
    if (!includes.length) throw new Error("请先在课程树勾选课程或教学班");
    const result = await changeCandidates("", { selection: { includes } }, "正在加入勾选的课程…");
    if (!result) return;
    schedule.status = `新增 ${result.added} 门课程，更新 ${result.updated} 门`;
    return result;
  }

  async function loadClasses(refresh = false, duringSolve = false) {
    if (busy() && !duringSolve) return;
    const tabs = state.courseTabs;
    schedule.loading = true;
    schedule.status = refresh ? "正在刷新教学班…" : "正在加载教学班…";
    try {
      const result = await apiPost("/api/schedule/load", { refresh });
      if (tabs !== state.courseTabs) return;
      clearPlans();
      applyState(result.state);
      const failures = result.failed.map(({ key, error }) => {
        const name = result.state.candidates.find((item) => item.key === key)?.courseName;
        return `${name || key}：${error}`;
      });
      const empty = result.state.candidates.filter((item) => item.classesLoadedAt && !item.classesLoaded);
      if (empty.length) failures.push("暂无教学班 · " + empty.map((item) => item.courseName).join("、"));
      schedule.status = failures.join(" · ") || `已加载 ${result.loaded} 门课程的教学班`;
      return result;
    } catch (error) {
      if (tabs === state.courseTabs) schedule.status = error.message;
      throw error;
    } finally {
      if (tabs === state.courseTabs) schedule.loading = false;
    }
  }

  async function saveRules(rules) {
    if (busy()) return;
    const tabs = state.courseTabs;
    schedule.loading = true;
    try {
      const result = await apiPost("/api/schedule/rules", { rules, planId: schedule.planMeta?.planId });
      if (tabs !== state.courseTabs) return;
      schedule.rules = result.rules;
      if (result.ranking) applyPlans(result.ranking);
      else clearPlans();
    } finally {
      if (tabs === state.courseTabs) schedule.loading = false;
    }
  }

  function applyPlans(result) {
    clearPlans();
    schedule.plans = result.plans;
    schedule.planMeta = result;
  }

  async function solve() {
    if (busy()) return;
    const tabs = state.courseTabs;
    const view = schedule.activeView;
    schedule.solving = true;
    try {
      if (schedule.candidates.some((item) => !item.classesLoaded)) {
        const data = await loadClasses(false, true);
        if (!data || tabs !== state.courseTabs) return;
        if (schedule.candidates.some((item) => !item.classesLoaded)) {
          if (view === schedule.activeView) schedule.activeView = "candidates";
          return;
        }
      }
      const result = await apiPost("/api/schedule/solve", { rules: schedule.rules });
      if (tabs !== state.courseTabs) return;
      applyPlans(result);
      if (view === schedule.activeView) schedule.activeView = "plans";
    } finally {
      if (tabs === state.courseTabs) schedule.solving = false;
    }
  }

  async function execute(mode) {
    if (busy()) return;
    if (state.timetableLoading || state.timetableSubmitting) throw new Error("课表正在更新，请稍后再操作。");
    if (state.timetableNeedsRefresh) throw new Error("上次提交结果待核对，请先刷新当前课表。");
    if (mode !== "select" && mode !== "grab") throw new Error("无效的执行方式。");
    const tabs = state.courseTabs;
    const planId = schedule.planMeta?.planId;
    const index = schedule.selectedPlanIndex;
    const plan = schedule.plans[index];
    if (!planId || !plan || plan.index !== index) throw new Error("请先选择有效的方案。");
    const pending = plan.items.filter((item) => !item.isCurrent);
    if (!pending.length) throw new Error("方案中没有需要提交的课程。");
    const repeated = schedule.execution?.index === index && schedule.execution.mode === mode;
    const action = mode === "select" ? "立即提交选课，明确失败时会尝试备选班" : "创建并立即启动抢课任务，持续尝试直到停止或超时";
    const names = pending.map((item) => item.courseName).join("、");
    if (!window.confirm(`${repeated ? "该方案已经执行过，请勿重复提交。\n" : ""}确认${action}？\n方案 ${index + 1}，共 ${pending.length} 门课\n${names}`)) return;
    schedule.executing = true;
    schedule.execution = null;
    const app = getApp();
    try {
      const res = await apiPost("/api/schedule/execute", { planId, index, mode });
      if (tabs !== state.courseTabs || schedule.planMeta?.planId !== planId) return;
      schedule.execution = { mode, index, results: res.results || [], task: res.task, uncertain: res.uncertain };
      if (res.uncertain) state.timetableNeedsRefresh = true;
      if (res.timetable) {
        state.timetable = res.timetable;
        app.timetable.renderTimetableDetailAll();
        app.tree.renderTree();
      }
      return res;
    } finally {
      if (tabs === state.courseTabs) schedule.executing = false;
    }
  }

  async function loadMorePlans() {
    if (busy() || !schedule.planMeta) return;
    const tabs = state.courseTabs;
    const { planId, totalFamilies } = schedule.planMeta;
    const offset = schedule.plans.length;
    if (offset >= totalFamilies) return;
    schedule.loading = true;
    try {
      const query = new URLSearchParams({ planId, offset });
      const page = await apiGet("/api/schedule/plans?" + query);
      if (tabs === state.courseTabs && page.planId === schedule.planMeta?.planId && offset === schedule.plans.length) {
        if (!page.plans?.length || page.plans.some((plan, i) => plan.index !== offset + i)) throw new Error("方案分页数据已变化，请重新生成方案。");
        schedule.plans.push(...page.plans);
      }
    } finally {
      if (tabs === state.courseTabs) schedule.loading = false;
    }
  }

  return {
    loadState,
    addFromTimetable,
    addFromSelection,
    removeCandidate: (key) => changeCandidates("/remove", { key }),
    clearCandidates: async () => {
      if (busy() || !window.confirm("确认清空所有候选课程及排课方案？当前课表不会改变。")) return;
      return changeCandidates("/clear", {});
    },
    updateCandidate: (payload) => changeCandidates("/update", payload),
    loadClasses,
    saveRules,
    solve,
    loadMorePlans,
    execute,
  };
}

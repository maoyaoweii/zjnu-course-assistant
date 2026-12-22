import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import { ref } from "valtio";
import { apiGet, apiPost } from "../../api/client.js";
import { defaultGrabExpression, grabSymbolDocs, grabSymbols, validateGrabExpression } from "./expression.js";
import { grabContextPayload } from "./preview.js";

export function createGrabFeature({ state, getApp }) {
  let previewTimer = null;
  let previewVersion = 0;
  let previewExpression = "";
  let languageReady = false;

  function resetPreview() {
    if (previewTimer) window.clearTimeout(previewTimer);
    previewTimer = null;
    previewVersion++;
    previewExpression = "";
    state.grabPreviewData = null;
    state.grabStatusText = "";
    state.grabStatusClass = "grab-status";
    state.grabPreviewLoading = false;
  }

  function disposeGrabMonaco() {
    if (!state.grabEditor) return;
    const model = state.grabEditor.getModel();
    state.grabEditor.dispose();
    if (model) model.dispose();
    state.grabEditor = null;
    const textarea = document.getElementById("grab-expression");
    if (textarea) textarea.classList.remove("monaco-enabled");
  }

  function scheduleGrabMonacoInit() {
    const draft = state.grabDraft;
    window.requestAnimationFrame(() => {
      if (draft !== state.grabDraft) return;
      initGrabMonaco();
      if (state.grabEditor) state.grabEditor.layout();
    });
  }

  function scheduleGrabPreview() {
    resetPreview();
    if (!state.grabDraft) return;
    previewTimer = window.setTimeout(() => {
      previewTimer = null;
      refreshGrabPreview().catch(getApp().showError);
    }, 350);
  }

  function getGrabExpressionValue() {
    if (state.grabEditor) return state.grabEditor.getValue();
    return state.grabExpression;
  }

  function setGrabExpressionValue(value) {
    state.grabExpression = value;
    if (state.grabEditor) state.grabEditor.setValue(value);
  }

  function registerGrabLanguage() {
    if (languageReady) return;
    monaco.languages.register({ id: "grabexpr" });
    monaco.languages.setMonarchTokensProvider("grabexpr", {
      tokenizer: {
        root: [
          [/\b(and|or|not|in)\b/, "keyword"],
          [/\b(course|class|has_capacity|not_conflicts)\b/, "variable"],
          [/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/, "string"],
          [/\b\d+(\.\d+)?\b/, "number"],
          [/[=!<>]=?|[()]/, "operator"],
        ],
      },
    });
    monaco.languages.registerCompletionItemProvider("grabexpr", {
      provideCompletionItems: () => ({
        suggestions: grabSymbols.map((label) => ({
          label,
          kind: monaco.languages.CompletionItemKind.Field,
          insertText: label,
          detail: grabSymbolDocs[label] || "抢课表达式字段",
        })).concat(["and", "or", "not", "in"].map((label) => ({
          label,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: label,
        }))),
      }),
    });
    monaco.languages.registerHoverProvider("grabexpr", {
      provideHover: (model, position) => {
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        const line = model.getLineContent(position.lineNumber);
        const prefix = line.slice(0, word.startColumn - 1).match(/[A-Za-z_][\w.]*$/)?.[0] || "";
        const key = prefix ? `${prefix}.${word.word}` : word.word;
        const doc = grabSymbolDocs[key] || grabSymbolDocs[word.word];
        if (!doc) return null;
        return { contents: [{ value: `\`${key}\`` }, { value: doc }] };
      },
    });
    languageReady = true;
  }

  function initGrabMonaco() {
    const monacoRoot = document.getElementById("grab-monaco");
    const textarea = document.getElementById("grab-expression");
    if (!state.grabDraft || !monacoRoot || !textarea || state.grabEditor) return;
    registerGrabLanguage();
    state.grabEditor = ref(monaco.editor.create(monacoRoot, {
      value: state.grabExpression,
      language: "grabexpr",
      theme: "vs-dark",
      minimap: { enabled: false },
      lineNumbers: "off",
      scrollBeyondLastLine: false,
      wordWrap: "on",
      automaticLayout: true,
      fontSize: 13,
      tabSize: 2,
    }));
    state.grabEditor.onDidChangeModelContent(() => {
      state.grabExpression = state.grabEditor.getValue();
      scheduleGrabPreview();
    });
    textarea.classList.add("monaco-enabled");
  }

  function closeGrabModal() {
    resetPreview();
    disposeGrabMonaco();
    state.grabDraft = null;
    state.grabDraftLabel = "";
  }

  function grabStatusLabel(status) {
    const labels = {
      waiting: "待启动",
      running: "运行中",
      stopped: "已停止",
      timeout: "已超时",
      failed: "失败",
      success: "成功",
    };
    return labels[status] || status || "未知";
  }

  function grabProgressText(task) {
    const status = task.status;
    const tc = task.tickCount ?? 0;
    const sc = task.successCount ?? 0;
    const d = task.lastTickDebug ?? {};
    if (status === "waiting") return `候选${task.candidateCourseCount ?? 0}门 · 待启动`;
    if (status === "running" && !tc) return `候选${task.candidateCourseCount ?? 0}门 · 等待首次扫描`;
    let parts = [];
    if (tc) parts.push(`第${tc}轮`);
    if (sc) parts.push(`成功${sc}次`);
    if (status === "running") {
      const checked = d.checkedClassCount ?? 0;
      const attempted = d.attemptedCount ?? 0;
      if (checked) parts.push(`检查${checked} 提交${attempted}`);
    } else {
      parts.push(task.progress || grabStatusLabel(status));
    }
    return parts.join(" · ");
  }

  function openGrabModal(context) {
    if (state.grabSubmitting) return;
    if (context?.type !== "selection") throw new Error("抢课任务只能从课程树选择列表创建");
    state.grabDraft = context;
    state.grabDraftLabel = context.label || "选择规则";
    setGrabExpressionValue(defaultGrabExpression(context));
    scheduleGrabMonacoInit();
    refreshGrabPreview().catch(getApp().showError);
  }

  function openGrabModalFromSelection() {
    const selection = getApp().tree.buildSelectionRule();
    if (!selection.includes.length) {
      window.alert("请先在课程树中勾选要添加的课程或教学班。");
      return;
    }
    openGrabModal({ type: "selection", selection, label: "列表选择" });
  }

  function openManualGrabModal() {
    openGrabModalFromSelection();
  }

  async function refreshGrabPreview() {
    resetPreview();
    const draft = state.grabDraft;
    if (!draft) return;
    const version = previewVersion;
    const expression = getGrabExpressionValue().trim();
    const validation = expression ? validateGrabExpression(expression) : { ok: false, error: "表达式不能为空" };
    if (!validation.ok) {
      state.grabStatusText = `语法错误: ${validation.error}`;
      state.grabStatusClass = "grab-status is-error";
      state.grabPreviewData = null;
      return;
    }
    state.grabPreviewLoading = true;
    state.grabStatusText = "正在加载预览…";
    let data;
    try {
      data = await apiPost("/api/grab/preview", { context: grabContextPayload(draft), expression });
    } catch (error) {
      if (version !== previewVersion || draft !== state.grabDraft) return;
      state.grabStatusText = error.message || "预览失败";
      state.grabStatusClass = "grab-status is-error";
      throw error;
    } finally {
      if (version === previewVersion) state.grabPreviewLoading = false;
    }
    if (version !== previewVersion || draft !== state.grabDraft || expression !== getGrabExpressionValue().trim()) return;
    const candidateCourseText = data.ready ? String(data.candidateCourseCount || 0) : "?";
    const candidateClassText = data.ready ? String(data.candidateClassCount || 0) : "?";
    const requestText = data.ready ? String(data.estimatedRequestsPerTick || 0) : "?";
    state.grabStatusText = `语法正确 · ${data.matches.length}项匹配 · 候选${candidateCourseText}门${candidateClassText}班 · 预计${requestText}请求/轮`;
    state.grabStatusClass = "grab-status is-ok";
    state.grabPreviewData = data;
    previewExpression = expression;
  }

  async function loadGrabMissing(missing) {
    const draft = state.grabDraft;
    const tabs = state.courseTabs;
    if (!draft || state.grabMissingLoading || state.grabSubmitting) return;
    const app = getApp();
    state.grabMissingLoading = true;
    app.activity.upsertActivity("grab-preview-load", { name: "加载抢课预览", status: "运行中", progress: "加载中" });
    try {
      const result = await apiPost("/api/grab/load-missing", { missing });
      if (tabs !== state.courseTabs) return;
      app.tree.applyTreeState(result.tree);
      app.tree.renderTree();
      app.activity.upsertActivity("grab-preview-load", { status: "完成", progress: "已同步课程树" });
    } catch (error) {
      if (tabs === state.courseTabs) app.activity.upsertActivity("grab-preview-load", { status: "失败", progress: error.message });
      throw error;
    } finally {
      state.grabMissingLoading = false;
    }
    if (draft === state.grabDraft) await refreshGrabPreview();
  }

  async function confirmGrabExpression() {
    if (state.smartRunning) throw new Error("请先停止智能补选。");
    const draft = state.grabDraft;
    if (!draft || state.grabSubmitting || state.grabMissingLoading) return;
    if (state.timetableNeedsRefresh) throw new Error("请先刷新当前课表，核对上次提交结果。");
    const data = state.grabPreviewData;
    const expression = getGrabExpressionValue().trim();
    if (!expression || expression !== previewExpression || !data?.ready || !data.matches?.length) {
      throw new Error("请先核对当前表达式的预览，确保数据完整且存在匹配的教学班。");
    }
    const startMode = state.grabStartMode;
    const startAt = startMode === "scheduled" ? new Date(state.grabStartAt) : null;
    if (startAt && !(startAt.getTime() > Date.now())) throw new Error("请选择晚于当前时间的启动时间。");
    const tickInterval = Number(state.grabTickInterval);
    const timeoutSeconds = Number(state.grabTimeout);
    if (![tickInterval, timeoutSeconds].every((n) => Number.isFinite(n) && n >= 1)) throw new Error("间隔和超时时间均不能少于 1 秒。");
    const startText = startAt ? `于 ${startAt.toLocaleString()} 启动` : startMode === "manual" ? "等待手动启动" : "立即启动";
    if (!window.confirm(`确认创建任务并${startText}？\n涉及 ${data.candidateCourseCount} 门课程、${data.candidateClassCount} 个教学班。启动后将向教务系统提交选课申请。`)) return;
    state.grabSubmitting = true;
    try {
      const result = await apiPost("/api/grab/tasks", {
        context: grabContextPayload(draft), expression, startMode, startAt: startAt?.toISOString() ?? null,
        tickInterval, timeoutSeconds, stopOnFirstSuccess: state.grabStopSuccess, errorPolicy: state.grabErrorPolicy,
      });
      if (state.grabDraft !== draft) return;
      if (!state.grabTasks[result.task.id]) applyGrabTasksPayload({ items: [result.task] });
      closeGrabModal();
    } finally {
      state.grabSubmitting = false;
    }
  }

  function applyGrabTasksPayload(data) {
    const app = getApp();
    const items = data?.items || [];
    for (const task of items) {
      state.grabTasks[task.id] = task;
      if (state.grabTaskDetail?.id === task.id) state.grabTaskDetail = state.grabTasks[task.id];
      app.activity.upsertActivity(task.id, {
        name: task.name,
        status: grabStatusLabel(task.status),
        statusKey: task.status,
        progress: grabProgressText(task),
      });
    }
    if (data?.tree) {
      app.tree.applyTreeState(data.tree);
      app.tree.renderTree();
    }
    if (data?.timetable && !state.timetableSubmitting && !state.timetableLoading && !state.schedule.executing) {
      state.timetable = data.timetable;
      app.timetable.renderTimetable();
      app.tree.renderTree();
    }
  }

  async function pollGrabTasks() {
    const tabs = state.courseTabs;
    try {
      const data = await apiGet("/api/grab/tasks");
      if (tabs === state.courseTabs) applyGrabTasksPayload(data);
    } catch (error) {
      if (tabs === state.courseTabs) getApp().showError(error);
    }
  }

  function connectEventStream() {
    if (state.eventSource) state.eventSource.close();
    const source = new EventSource("/api/events");
    const applySnapshot = (payload) => {
      applyGrabTasksPayload({ ...payload.grabTasks, tree: payload.tree ?? payload.grabTasks?.tree, timetable: payload.timetable ?? payload.grabTasks?.timetable });
    };
    source.addEventListener("logout", () => {
      if (state.eventSource === source && state.bootstrap?.authenticated) getApp().auth.expireSession();
    });
    source.addEventListener("snapshot", (event) => {
      if (state.eventSource !== source) return;
      try {
        applySnapshot(JSON.parse(event.data));
      } catch (error) {
        console.error(error);
      }
    });
    source.addEventListener("grab.tasks", (event) => {
      if (state.eventSource !== source) return;
      try {
        applyGrabTasksPayload(JSON.parse(event.data));
      } catch (error) {
        console.error(error);
      }
    });
    source.addEventListener("error", () => {
      source.close();
      if (state.eventSource === source) {
        state.eventSource = null;
        window.setTimeout(() => { if (state.bootstrap?.authenticated && !state.eventSource) connectEventStream(); }, 1000);
      }
    });
    state.eventSource = ref(source);
  }



  function showGrabTaskDetail(task) {
    state.grabTaskDetail = task;
  }

  function closeGrabTaskDetail() {
    state.grabTaskDetail = null;
  }

  return {
    initGrabMonaco,
    openGrabModal,
    openGrabModalFromSelection,
    openManualGrabModal,
    closeGrabModal,
    refreshGrabPreview,
    scheduleGrabPreview,
    loadGrabMissing,
    confirmGrabExpression,
    pollGrabTasks,
    connectEventStream,
    disposeGrabMonaco,
    showGrabTaskDetail,
    closeGrabTaskDetail,
    grabStatusLabel,
    grabProgressText,
  };
}

import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import { ref } from "valtio";
import { apiGet } from "../../api/client.js";
import { downloadJson } from "../../shared/utils.js";
import { academicFilterNatures, academicFilterTerms } from "./filters.js";

import { exportCreditData } from "./credits.js";

export function createAcademicFeature({ state, getApp }) {
  let detailRequest = 0;
  function reportAuth(error) {
    if (error?.status === 401 || ["session_expired", "unauthorized"].includes(error?.code)) {
      getApp().showError(error);
    }
  }
  function disposeRawContentMonaco() {
    if (!state.rawContentEditor) return;
    const model = state.rawContentEditor.getModel();
    state.rawContentEditor.dispose();
    if (model) model.dispose();
    state.rawContentEditor = null;
  }

  function scheduleRawContentMonacoInit() {
    window.requestAnimationFrame(() => {
      ensureRawContentMonaco();
    });
  }

  function initRawContentMonaco() {
    const root = document.getElementById("academic-raw-content");
    if (!root || state.rawContentEditor) return;
    state.rawContentEditor = ref(monaco.editor.create(root, {
      value: "",
      language: "html",
      theme: "vs-dark",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      automaticLayout: true,
      readOnly: true,
      fontSize: 13,
      wordWrap: "on",
    }));
    syncRawContentEditor();
  }

  function syncRawContentEditor() {
    if (!state.rawContentEditor) return;
    const model = state.rawContentEditor.getModel();
    if (!model) return;
    monaco.editor.setModelLanguage(model, state.rawContentMode || "html");
    state.rawContentEditor.setValue(state.rawContentValue || "");
  }

  function setRawContentValue(value, language) {
    state.rawContentValue = value || "";
    state.rawContentMode = language;
    initRawContentMonaco();
    syncRawContentEditor();
  }

  function renderAcademicStatus() {
    state.academicVersion += 1;
  }

  function syncAcademicFilterOptions() {
    const nodes = state.academicStatus?.nodes || [];
    const nc = state.academicNodeCourses;
    if (state.academicFilters.suggestedTerm !== "all" && !academicFilterTerms(nodes, nc).includes(state.academicFilters.suggestedTerm)) {
      state.academicFilters.suggestedTerm = "all";
    }
    if (state.academicFilters.courseNature !== "all" && !academicFilterNatures(nodes, nc).includes(state.academicFilters.courseNature)) {
      state.academicFilters.courseNature = "all";
    }
  }

  function collectLeafCourses(nodes, complete) {
    const map = {};
    (function walk(list) {
      for (const n of list) {
        if (n.loadFailed) map[n.id] = { __error: true };
        else if (n.courses?.length || (complete && n.isLeaf)) map[n.id] = n.courses || [];
        if (n.children) walk(n.children);
      }
    })(nodes || []);
    return map;
  }

  async function refreshAcademicStatus(force = false, full = false) {
    if (state.academicLoading) return;
    const epoch = state.academicEpoch;
    let applied = false;
    state.academicLoading = true;
    state.academicError = "";
    try {
      const query = new URLSearchParams({ refresh: force ? "1" : "0", tree_only: full ? "0" : "1" });
      const data = await apiGet("/api/academic-status?" + query);
      if (epoch !== state.academicEpoch) return;
      if (!Array.isArray(data?.nodes) || !data.nodes.length) throw new Error("教务系统未返回有效的培养方案。");
      state.academicStatus = data;
      applied = true;
      state.academicGpaDetail = null;
      state.academicGpaError = "";
      state.academicGpaLoading = false;
      state.academicCourseDetail = null;
      state.academicNodeCourses = { ...collectLeafCourses(data.nodes, data.complete), ...data.loadedCourses };
      state.academicExpandedNodes = new Set(data.nodes.filter(n => n.children?.length).map(n => n.id));
      syncAcademicFilterOptions();
    } catch (error) {
      if (epoch !== state.academicEpoch) return;
      state.academicError = error?.code === "jwxt_error" ? error.message : "暂时无法读取学业情况，请检查连接后重试。";
      reportAuth(error);
    } finally {
      if (epoch === state.academicEpoch) {
        state.academicLoading = false;
        if (applied) state.academicEpoch++;
        renderAcademicStatus();
      }
    }
  }

  async function loadAcademicNodeCourses(nodeId, force = false) {
    if (state.academicNodeCourses[nodeId]?.__loading) return;
    const epoch = state.academicEpoch;
    const previous = state.academicNodeCourses[nodeId];
    state.academicNodeCourses[nodeId] = { __loading: true };
    renderAcademicStatus();
    try {
      const query = new URLSearchParams({ node_id: nodeId, refresh: force ? "1" : "0" });
      const courses = await apiGet("/api/academic-node-courses?" + query);
      if (epoch !== state.academicEpoch) return;
      if (!Array.isArray(courses)) throw new Error("明细格式异常");
      state.academicNodeCourses[nodeId] = courses;
    } catch (error) {
      if (epoch !== state.academicEpoch) return;
      if (Array.isArray(previous)) {
        state.academicNodeCourses[nodeId] = previous;
        state.academicError = "课程明细更新失败，保留上次读取结果。";
      } else state.academicNodeCourses[nodeId] = { __error: true };
      reportAuth(error);
    }
    renderAcademicStatus();
  }

  function showAcademicRawPage() {
    const raw = state.academicStatus?.rawHtml || "";
    state.rawModalTitle = "教务原始网页";
    state.rawPreviewVisible = true;
    const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">`;
    const doc = new DOMParser().parseFromString(policy + raw, "text/html");
    doc.querySelectorAll("script,iframe,frame,object,embed,base,meta[http-equiv=refresh i]").forEach(el => el.remove());
    doc.querySelectorAll("[href]").forEach(el => el.removeAttribute("href"));
    state.rawPreviewSrcdoc = raw ? doc.documentElement.outerHTML : "<div>暂无原始网页内容</div>";
    state.rawModalVisible = true;
    setRawContentValue(raw || "暂无原始网页内容", "html");
    switchAcademicRawTab("preview");
    scheduleRawContentMonacoInit();
  }

  function showAcademicDetailJson() {
    const raw = state.academicStatus?.rawDetailJson || [];
    state.rawModalTitle = "学业明细原始 JSON";
    state.rawPreviewVisible = false;
    state.rawPreviewSrcdoc = "";
    state.rawModalVisible = true;
    setRawContentValue(JSON.stringify(raw, null, 2) || "[]", "json");
    switchAcademicRawTab("source");
    scheduleRawContentMonacoInit();
  }

  function exportAcademicDataJson() {
    if (!state.academicStatus?.nodes?.length || state.academicLoading) return;
    downloadJson(`academic-status-${new Date().toISOString().replaceAll(":", "-")}.json`, exportCreditData(state.academicStatus, state.academicNodeCourses));
  }

  function switchAcademicRawTab(tab) {
    state.rawTab = tab;
    if (state.rawContentEditor) state.rawContentEditor.layout();
  }

  function ensureRawContentMonaco() {
    initRawContentMonaco();
    syncRawContentEditor();
    if (state.rawContentEditor) state.rawContentEditor.layout();
  }

  function closeAcademicRawModal() {
    disposeRawContentMonaco();
    state.rawModalVisible = false;
    state.rawContentValue = "";
    state.rawPreviewSrcdoc = "";
  }

  async function loadAcademicGpaDetail() {
    if (state.academicGpaLoading) return;
    const epoch = state.academicEpoch;
    state.academicGpaLoading = true;
    state.academicGpaError = "";
    try {
      const data = await apiGet("/api/academic-gpa-detail");
      if (!Array.isArray(data)) throw new Error("绩点明细格式异常");
      if (epoch === state.academicEpoch) state.academicGpaDetail = data;
    } catch (error) {
      if (epoch !== state.academicEpoch) return;
      state.academicGpaError = "绩点明细读取失败，请重试。";
      reportAuth(error);
    } finally {
      if (epoch === state.academicEpoch) state.academicGpaLoading = false;
    }
  }

  async function loadAcademicCourseDetail(kchId) {
    if (!kchId) return;
    const epoch = state.academicEpoch;
    const sequence = ++detailRequest;
    state.academicCourseDetail = { _loading: true };
    try {
      const res = await apiGet(`/api/academic-course-detail?kch_id=${encodeURIComponent(kchId)}`);
      if (epoch === state.academicEpoch && sequence === detailRequest) state.academicCourseDetail = res;
    } catch (error) {
      if (epoch !== state.academicEpoch || sequence !== detailRequest) return;
      state.academicCourseDetail = { _error: true };
      reportAuth(error);
    }
  }

  function closeAcademicCourseDetail() {
    detailRequest++;
    state.academicCourseDetail = null;
  }

  async function reloadAcademicNodeCourses(nodeId) {
    await loadAcademicNodeCourses(nodeId, true);
  }

  function toggleAcademicNode(nodeId) {
    if (state.academicExpandedNodes.has(nodeId)) {
      state.academicExpandedNodes.delete(nodeId);
    } else {
      state.academicExpandedNodes.add(nodeId);
    }
    renderAcademicStatus();
  }

  return {
    renderAcademicStatus,
    toggleAcademicNode,
    refreshAcademicStatus,
    loadAcademicNodeCourses,
    reloadAcademicNodeCourses,
    showAcademicRawPage,
    showAcademicDetailJson,
    exportAcademicDataJson,
    switchAcademicRawTab,
    ensureRawContentMonaco,
    disposeRawContentMonaco,
    closeAcademicRawModal,
    loadAcademicGpaDetail,
    loadAcademicCourseDetail,
    closeAcademicCourseDetail,
  };
}

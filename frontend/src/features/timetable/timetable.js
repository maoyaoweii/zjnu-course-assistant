import { apiGet, apiPost } from "../../api/client.js";
import { isSelectedClass } from "../../app/state.js";

export function createTimetableFeature({ state, getApp }) {
  function entriesForCell(day, jieci) {
    const items = [];
    for (const entry of state.timetable.entries) {
      for (const [week, slotDay, slotJieci] of entry.slots || []) {
        if (slotDay === day && slotJieci === jieci) items.push({ week, entry });
      }
    }
    return items;
  }

  function renderTimetable() {
    state.timetableVersion += 1;
  }

  function renderTimetableDetailAll() {
    state.selectedCell = null;
    renderTimetable();
  }

  function renderTimetableCellDetail(day, jieci) {
    state.selectedCell = { day, jieci };
    renderTimetable();
  }

  function showCourseDetail(entry) {
    state.modalClass = { entry };
    state.courseDetail = null;
    state.teacherDetail = null;
  }

  async function submitClass(withdraw, payload, name, classNo) {
    if (state.timetableSubmitting || state.schedule.executing) return false;
    if (state.timetableLoading) throw new Error("课表正在刷新，请稍后再操作。");
    if (state.timetableNeedsRefresh) throw new Error("上次提交结果待核对，请先刷新当前课表。");
    const action = withdraw ? "退课" : "选课";
    const subject = [name || payload.kchId, classNo].filter((v) => v != null && v !== "").join(" / ");
    if (![payload.kchId, payload.doJxbId].every((value) => String(value ?? "").trim())) {
      throw new Error("缺少课程或教学班编号，请刷新后再操作。");
    }
    if (!window.confirm(`确认${action}「${subject}」？\n${withdraw ? "退课后原名额可能无法恢复。" : "将向教务系统提交选课申请。"}`)) return false;
    const app = getApp();
    const tabs = state.courseTabs;
    state.timetableSubmitting = true;
    try {
      const result = await apiPost(withdraw ? "/api/withdraw" : "/api/choose", payload);
      if (state.courseTabs !== tabs) return false;
      if (result.timetable) {
        state.timetable = result.timetable;
        renderTimetableDetailAll();
        app.tree.renderTree();
      }
      state.timetableNeedsRefresh = Boolean(result.uncertain || (result.ok && !result.timetable));
      if (state.timetableNeedsRefresh) throw new Error(result.uncertain && result.message || `${action}结果待核对，请先刷新当前课表。`);
      if (!result.ok) throw new Error(result.message || `${action}失败`);
      return true;
    } finally {
      state.timetableSubmitting = false;
    }
  }

  async function withdrawSelectedEntry(entry) {
    const current = state.timetable.entries.find((row) =>
      row.kchId === entry.kchId && row.doJxbId === entry.doJxbId);
    if (!current) throw new Error("当前课表已变化，请重新核对要退选的教学班。");
    if (String(current.sfktk) !== "1") throw new Error("该课程当前不允许退课。");
    const payload = { kchId: current.kchId, doJxbId: current.doJxbId };
    if (current.jxbId && state.bootstrap?.smartSession) {
      payload.withdrawSelection = { session:state.bootstrap.smartSession, jxbId:current.jxbId,
        classNo:current.classNo, name:current.name };
    }
    return submitClass(true, payload, current.name, current.classNo);
  }

  async function chooseOrWithdrawClass(categoryId, course, item) {
    if (isSelectedClass(item)) {
      const current = state.timetable.entries.find((row) =>
        (item.doJxbId && row.doJxbId === item.doJxbId) || (item.jxbId && row.jxbId === item.jxbId));
      if (!current) throw new Error("请刷新当前课表后核对已选课程。");
      return withdrawSelectedEntry(current);
    }
    if (!/^\d+$/.test(String(categoryId))) throw new Error("无效的课程大类。");
    const kchId = item.kchId === "" ? course.kchId : item.kchId ?? course.kchId;
    return submitClass(false, { categoryId, kchId, doJxbId: item.doJxbId, courseName: course.courseName }, course.courseName, item.classNo);
  }

  function openClassModal(categoryId, course, item) {
    state.modalClass = { categoryId, course, item };
    state.courseDetail = null;
    state.teacherDetail = null;
  }

  function openCourseModal(categoryId, course) {
    state.modalClass = { categoryId, course };
    state.courseDetail = null;
    state.teacherDetail = null;
  }

  async function loadDetail(field, url) {
    const modal = state.modalClass;
    if (!modal || state[field]) return;
    state[field] = { _loading: true };
    try {
      const res = await apiGet(url);
      if (state.modalClass === modal) state[field] = res.detail || {};
    } catch (error) {
      if (state.modalClass !== modal) return;
      state[field] = null;
      getApp().showError(error);
    }
  }

  async function loadCourseDetail(kchId) {
    if (!kchId) return getApp().showError(new Error("缺少课程编号。"));
    return loadDetail("courseDetail", `/api/course-detail?kch_id=${encodeURIComponent(kchId)}`);
  }

  async function loadTeacherDetail(jghId, kchId) {
    if (!jghId || !kchId) return getApp().showError(new Error("缺少教师或课程编号。"));
    return loadDetail("teacherDetail", `/api/teacher-detail?jgh_id=${encodeURIComponent(jghId)}&kch_id=${encodeURIComponent(kchId)}`);
  }

  function closeClassModal() {
    state.modalClass = null;
    state.courseDetail = null;
    state.teacherDetail = null;
  }

  async function executeModalAction() {
    const modal = state.modalClass;
    if (!modal?.entry && !modal?.item) return;
    const done = modal.entry
      ? await withdrawSelectedEntry(modal.entry)
      : await chooseOrWithdrawClass(modal.categoryId, modal.course, modal.item);
    if (done && state.modalClass === modal) closeClassModal();
  }

  return {
    renderTimetable,
    renderTimetableDetailAll,
    renderTimetableCellDetail,
    entriesForCell,
    showCourseDetail,
    withdrawSelectedEntry,
    chooseOrWithdrawClass,
    openClassModal,
    openCourseModal,
    closeClassModal,
    executeModalAction,
    loadCourseDetail,
    loadTeacherDetail,
  };
}

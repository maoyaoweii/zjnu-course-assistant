import { apiGet, apiPost } from "../../api/client.js";
import { clearAccountWorkspace } from "../../app/state.js";

export const LOGIN_URL = "https://jwxt.zjnu.edu.cn";
const EXPIRED_MESSAGE = "教务会话已过期，请重新登录。";

export function createAuthFeature({ state, getApp }) {
  async function loadBootstrap() {
    const app = getApp();
    const data = await apiGet("/api/bootstrap");
    if (typeof data?.authenticated !== "boolean") throw new Error("本机服务返回的登录状态无效。");
    const authenticated = data.authenticated && !data.sessionExpired;
    state.bootstrap = {
      authenticated,
      smartSession: authenticated ? (data.smartSession || "") : "",
      accountLabel: authenticated ? data.accountLabel || "已登录" : "",
      loadWarning: data.loadWarning || "",
      baseUrl: LOGIN_URL,
    };
    state.auth.loginVisible = !state.bootstrap.authenticated;
    state.auth.loginStatus = data.sessionExpired ? EXPIRED_MESSAGE : "";
    if (!state.bootstrap.authenticated) {
      clearAccountWorkspace(state);
      return;
    }
    app.tree.restoreSavedTabs();
    app.tree.applyTreeState(data.tree);
    state.timetable = data.timetable || state.timetable;
    state.timetableNeedsRefresh = Boolean(data.loadWarning && !data.timetable);
    app.tree.syncSearchScopeOptions();
    app.tree.setFilterStatus();
    app.tree.renderTree();
    app.timetable.renderTimetable();
    app.timetable.renderTimetableDetailAll();
  }

  function showLogin(message = "") {
    state.auth.loginVisible = true;
    state.auth.loginStatus = message;
    state.bootstrap = { authenticated: false, accountLabel: "", baseUrl: LOGIN_URL };
    clearAccountWorkspace(state);
  }

  function expireSession() {
    if (state.bootstrap?.authenticated) showLogin(EXPIRED_MESSAGE);
  }

  function switchAccount(visible) {
    if (!state.auth.busy && state.bootstrap?.authenticated) {
      state.auth.loginStatus = "";
      state.auth.loginVisible = visible;
    }
  }

  async function endSession() {
    try {
      const result = await apiPost("/api/logout", {});
      if (!result?.ok) throw new Error(result?.message || "退出登录失败，请重试。");
    } catch (error) {
      if (error?.status !== 401) throw error;
    }
    showLogin();
  }

  async function logout() {
    if (state.auth.busy || !state.bootstrap?.authenticated) return;
    state.auth.busy = true;
    try {
      await endSession();
    } finally {
      state.auth.busy = false;
    }
  }

  async function login(method, fields) {
    if (state.auth.busy || !state.auth.loginVisible) return;
    state.auth.loginStatus = "";
    const cookie = method === "cookie";
    const credentials = cookie
      ? { cookies: fields.get("cookies")?.trim() }
      : { studentNumber: fields.get("studentNumber")?.trim(), password: fields.get("password") };
    if (cookie ? !credentials.cookies : !credentials.studentNumber || !credentials.password) {
      state.auth.loginStatus = cookie ? "请粘贴有效的教务系统 Cookie。" : "请输入学号和教务系统密码。";
      return;
    }
    state.auth.busy = true;
    try {
      // 切换前允许取消。开始验证新账号时，先结束旧会话，失败也不会回到旧工作台。
      if (state.bootstrap?.authenticated) await endSession();
      const result = await apiPost(cookie ? "/api/login/cookie" : "/api/login", {
        baseUrl: LOGIN_URL,
        ...credentials,
      });
      if (!result?.ok) throw new Error(result?.message || "登录失败，请检查登录信息后重试。");
      // 只在用户登录成功时重载一次。由 bootstrap 读取脱敏账号，隔离上一账号的异步操作。
      clearAccountWorkspace(state);
      window.location.reload();
    } catch (error) {
      state.auth.loginStatus = error instanceof TypeError || error instanceof SyntaxError
        ? "无法连接本机服务，请检查助手是否正在运行。"
        : error.message || "登录失败，请稍后重试。";
      state.auth.busy = false;
    }
  }

  return { loadBootstrap, login, logout, switchAccount, expireSession };
}

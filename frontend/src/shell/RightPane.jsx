import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { useAppContext } from "../app/app-context.jsx";
import { state } from "../app/state.js";
import { cx } from "../shared/utils.js";
import { Button } from "../components/ui/button";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../components/ui/select";
import { Badge } from "../components/ui/badge";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../components/ui/table";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../components/ui/menu";
import { apiPost } from "../api/client.js";
import { Plus, Trash2, ScrollText, Activity, Inbox, Ellipsis, Play, Square, Eye } from "lucide-react";

function canStart(task) {
  return task.status === "waiting" || task.status === "stopped";
}

function canStop(task) {
  return task.status === "waiting" || task.status === "running";
}

function TaskMenu({ id }) {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const task = snap.grabTasks[id];
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!task) return null;

  async function changeStatus(start) {
    const current = state.grabTasks[id];
    if (!current || pending.current || state.auth.loginVisible) return;
    if (start ? !canStart(current) : !canStop(current)) return;
    if (start) {
      if (state.timetableNeedsRefresh) throw new Error("请先刷新当前课表，核对上次提交结果。");
      if (!window.confirm(`确认立即启动任务「${current.name}」？\n任务启动后将向教务系统提交选课申请。`)) return;
    }
    const tabs = state.courseTabs;
    pending.current = true;
    setBusy(true);
    try {
      const result = await apiPost(start ? "/api/grab/tasks/start" : "/api/grab/tasks/stop", { id });
      if (tabs !== state.courseTabs) return;
      if (!result.ok) throw new Error(result.message || "任务状态更新失败。");
      await app.grab.pollGrabTasks();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Menu>
      <MenuTrigger disabled={busy} render={<Button variant="ghost" size="icon-xs" loading={busy} aria-label={task.name + "的操作"} />}>
        <Ellipsis />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => app.grab.showGrabTaskDetail(state.grabTasks[id])}><Eye />详情</MenuItem>
        {canStart(task) && (
          <MenuItem disabled={busy} onClick={() => changeStatus(true).catch(app.showError)}>
            <Play />{task.status === "stopped" ? "重新启动" : "立即启动"}
          </MenuItem>
        )}
        {canStop(task) && (
          <MenuItem disabled={busy} onClick={() => changeStatus(false).catch(app.showError)}>
            <Square />停止
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function RightPane() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const logListRef = useRef(null);
  const followLog = useRef(true);
  const [clearing, setClearing] = useState(false);

  const visibleItems = snap.logFilterType === "all" ? snap.logItems : snap.logItems.filter((item) => item.type === snap.logFilterType);
  const lastLogId = visibleItems.at(-1)?.id;
  useEffect(() => { followLog.current = true; }, [snap.logFilterType]);
  useEffect(() => {
    const list = logListRef.current;
    if (followLog.current && list) list.scrollTop = list.scrollHeight;
  }, [lastLogId, snap.logFilterType]);

  async function clearLogs() {
    if (clearing || !window.confirm("确认清空所有日志？")) return;
    setClearing(true);
    try {
      await app.logs.clearLogs();
      app.logs.closeLogDetail();
      followLog.current = true;
    } finally {
      setClearing(false);
    }
  }

  return (
    <aside className="right-pane min-h-0 overflow-hidden flex flex-col h-full bg-background max-lg:min-h-[320px] max-lg:border-t max-lg:border-border">
      <div className="log-shell flex flex-1 min-h-0 flex-col overflow-hidden bg-background">
        <div className="flex items-center justify-between gap-2 min-h-[35px] px-[7px] py-[3px] pl-[10px] bg-[var(--vscode-panel-header-bg)] border-b border-[var(--vscode-border)]">
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] uppercase tracking-[0.08em] text-[var(--vscode-fg-muted)]"><ScrollText className="size-3.5" />日志</span>
          <div className="log-actions flex items-center gap-1">
            <Select id="log-filter-type" value={snap.logFilterType} onValueChange={(v) => { state.logFilterType = v; }}>
              <SelectTrigger id="log-filter-type" aria-label="日志类型"><SelectValue>{value => ({ all: "全部", request: "请求", business: "业务", debug: "调试", system: "系统" })[value] || "全部"}</SelectValue></SelectTrigger>
              <SelectPopup>
                <SelectItem value="all">全部</SelectItem>
                <SelectItem value="request">请求</SelectItem>
                <SelectItem value="business">业务</SelectItem>
                <SelectItem value="debug">调试</SelectItem>
                <SelectItem value="system">系统</SelectItem>
              </SelectPopup>
            </Select>
            <Button variant="ghost" size="sm" id="clear-logs" loading={clearing} disabled={!snap.logItems.length} onClick={() => clearLogs().catch(app.showError)}><Trash2 aria-hidden="true" />清空</Button>
          </div>
        </div>
        <div id="log-list" className="log-list" ref={logListRef} onScroll={(event) => {
          const list = event.currentTarget;
          followLog.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
        }}>
          {!visibleItems.length && <div className="p-2 text-xs text-muted-foreground">{snap.logItems.length ? "当前筛选下没有日志" : "暂无日志"}</div>}
          {visibleItems.map((item, index) => (
            <button
              key={app.logs.logEntryKey(item)}
              type="button"
              className={`log-line is-${item.type || "business"} level-${item.level || "info"} is-clickable${item.phase === "start" ? " is-pending" : ""}`}
              data-log-key={app.logs.logEntryKey(item)}
              onClick={() => app.logs.openLogDetail(app.logs.logEntryKey(item))}
            >
              <span className="log-time text-muted-foreground/70 whitespace-nowrap">{visibleItems[index - 1]?.timestamp === item.timestamp ? "" : `[${item.timestamp}]`}</span>
              <span className="log-type text-muted-foreground/70 text-[11px] whitespace-nowrap">{app.logs.logTypeLabel(item.type)}</span>
              <span className="log-message min-w-0 text-muted-foreground whitespace-pre-wrap break-all">{app.logs.describeLogEntry(item)}</span>
            </button>
          ))}
        </div>
      </div>
      <div id="activity-splitter" className="splitter splitter-horizontal relative z-[2] select-none touch-none bg-background flex-none h-1.5 self-stretch cursor-row-resize" aria-hidden="true"></div>
      <div className="activity-shell flex flex-col overflow-hidden bg-background">
        <div className="flex items-center justify-between gap-2 min-h-[35px] px-[7px] py-[3px] pl-[10px] bg-[var(--vscode-panel-header-bg)] border-b border-[var(--vscode-border)]">
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] uppercase tracking-[0.08em] text-[var(--vscode-fg-muted)]"><Activity className="size-3.5" />活动</span>
          <div className="log-actions flex items-center gap-1">
            <Menu>
              <MenuTrigger render={<Button variant="ghost" size="icon-xs" id="activity-add" aria-label="添加任务" />}><Plus /></MenuTrigger>
              <MenuPopup>
                <MenuItem onClick={() => app.grab.openManualGrabModal()}>添加抢课任务</MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        </div>
        <div className="activity-panel flex-1 min-h-0 overflow-auto">
          <Table className="table-fixed border-collapse">
            <TableHeader>
               <TableRow><TableHead className="sticky top-0 bg-card z-10">任务</TableHead><TableHead className="sticky top-0 bg-card z-10">状态</TableHead><TableHead className="sticky top-0 bg-card z-10">进度</TableHead></TableRow>
            </TableHeader>
            <TableBody id="activity-list">
              {snap.activities.length ? snap.activities.map((item) => (
                <TableRow key={item.id} className={cx("activity-row", { "is-clickable": Boolean(snap.grabTasks[item.id]) })} onClick={() => { const task = state.grabTasks[item.id]; if (task) app.grab.showGrabTaskDetail(task); }}>
                  <TableCell className="overflow-hidden text-ellipsis" title={item.name}>{item.name}</TableCell>
                  <TableCell><Badge variant={{ waiting: "secondary", running: "default", stopped: "secondary", timeout: "destructive", failed: "destructive", success: "success" }[item.statusKey] || "secondary"} className="font-normal">{item.status}</Badge></TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <span className="flex items-center justify-between gap-1 overflow-hidden">
                      <span className="truncate" title={item.progress}>{item.progress}</span>
                      {snap.grabTasks[item.id] && <TaskMenu id={item.id} />}
                    </span>
                  </TableCell>
                </TableRow>
              )) : <TableRow><TableCell colSpan={3}><span className="inline-flex items-center gap-1.5 text-muted-foreground"><Inbox className="size-4" aria-hidden="true" />暂无活动</span></TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </div>
    </aside>
  );
}

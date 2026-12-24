import { useEffect, useRef } from "react";
import { attachMotion } from "../shared/cardMotion.js";
import { CampusMark } from "./CampusMark.jsx";
import { HandbookButton } from "../features/handbook/Handbook.jsx";
import { CampusButton } from "./CampusRoute.jsx";
import { useSnapshot } from "valtio";
import { useAppContext } from "../app/app-context.jsx";
import { state } from "../app/state.js";
import { Button } from "../components/ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../components/ui/menu";
import { Tabs, TabsList, TabsTab } from "../components/ui/tabs";
import { WorkspaceTabs } from "../features/tree/WorkspaceTabs.jsx";
import { RightPane } from "./RightPane.jsx";
import { LayoutGrid, Bot, Award, Info, FileText, Sparkles, LayoutDashboard, BookOpenCheck, NotebookTabs, CalendarDays, ChevronDown, CircleUserRound, FolderTree, GraduationCap, LogOut, PanelRightClose, PanelRightOpen, Repeat, Wand2 } from "lucide-react";

export function AppShell() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const pane = useRef(null);
  const mounted = !!snap.bootstrap?.authenticated;
  useEffect(() => mounted ? attachMotion(pane.current) : undefined, [mounted, snap.activeTab]);
  if (!mounted) return null;

  return (
    <div className="app-shell h-dvh overflow-hidden" inert={snap.auth.loginVisible || snap.auth.busy}>
      <div className="main-layout h-dvh overflow-hidden">
        <main ref={pane} className="left-pane min-h-0 overflow-hidden flex flex-col h-full gap-0 p-0 bg-card border-r border-border">
          <Tabs className="portal-tabs flex-1 min-h-0" value={snap.activeTab} onValueChange={(v) => app.tree.switchTab(v)}>
            <header className="portal-heading">
              <div className="portal-brand">
                <CampusMark />
                <strong>浙师大综合教务助手</strong>
                <small>本地版</small>
              </div>
              <div className="workspace-controls flex items-center gap-1 py-[3px] px-1.5">
                <CampusButton />
                <HandbookButton />
                <Menu>
                  <MenuTrigger
                    id="account-action"
                    aria-label={`账号操作，${snap.bootstrap.accountLabel}`}
                    className="flex min-h-7 max-w-48 items-center gap-1.5 rounded-md px-2 text-[13px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                    disabled={snap.auth.busy || snap.smartRunning}
                  >
                    <CircleUserRound className="size-4 shrink-0" />
                    <span className="truncate">{snap.auth.busy ? "正在退出…" : snap.bootstrap.accountLabel}</span>
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => app.auth.switchAccount(true)}><Repeat />切换账号</MenuItem>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => app.auth.logout().catch(app.showError)}><LogOut />退出登录</MenuItem>
                  </MenuPopup>
                </Menu>
                <Button variant="ghost" id="toggle-sidebar" className="min-w-7 min-h-[26px] py-0.5 px-[7px]" title="选课任务与运行日志" aria-label={snap.sidebarCollapsed ? "展开任务与日志" : "折叠任务与日志"} onClick={app.tree.toggleSidebar}>{snap.sidebarCollapsed ? <PanelRightOpen className="size-4" /> : <PanelRightClose className="size-4" />}</Button>
              </div>
            </header>
            <TabsList variant="underline" className="portal-nav" aria-label="教务功能">
              <TabsTab value="home"><LayoutDashboard />总览</TabsTab>
              <TabsTab value="term"><CalendarDays />课表与考试</TabsTab>
              <TabsTab value="grades"><BookOpenCheck />成绩查询</TabsTab>
              <TabsTab value="planfiles"><FileText />教务文件</TabsTab>
              <TabsTab value="academic"><GraduationCap />学业情况</TabsTab>
              <TabsTab value="affairs"><Info />信息中心</TabsTab>
              <TabsTab value="awards"><Award />评优评先</TabsTab>
              <TabsTab value="ehall"><LayoutGrid />一站式</TabsTab>
              <TabsTab value="assistant"><Bot />AI 导员</TabsTab>
              <TabsTab value="smart" className={snap.smartRunning ? "smart-live" : ""}><Sparkles />{snap.smartRunning ? "补选中" : "智能补选"}</TabsTab>
              <TabsTab value="tree"><FolderTree />选课中心</TabsTab>
              <TabsTab value="timetable"><NotebookTabs />本轮已选</TabsTab>
              <TabsTab value="schedule"><Wand2 />自动排课</TabsTab>
            </TabsList>
            {snap.bootstrap.loadWarning && !snap.timetable?.readonly && snap.timetableNeedsRefresh && (
              <div role="alert" className="flex items-center gap-3 border-b border-border bg-warning/10 px-3 py-2 text-sm text-warning-foreground">
                <span className="flex-1">{snap.bootstrap.loadWarning}</span>
                <Button variant="outline" size="sm" disabled={snap.timetableLoading || snap.refreshingCategories} onClick={() => {
                  Promise.all([app.tree.refreshCategories(), app.tree.refreshTimetable()]).catch(app.showError);
                }}>重新加载</Button>
              </div>
            )}
            <WorkspaceTabs />
          </Tabs>
        </main>
        <div id="main-splitter" className="splitter splitter-vertical relative z-[2] select-none touch-none bg-background cursor-col-resize max-lg:hidden" aria-hidden="true"></div>
        <RightPane />
      </div>
    </div>
  );
}

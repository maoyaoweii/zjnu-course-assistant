import { useSnapshot } from "valtio";
import { state } from "../../app/state.js";
import { useAppContext } from "../../app/app-context.jsx";
import { academicFilterNatures, academicFilterTerms } from "./filters.js";
import { cx } from "../../shared/utils.js";
import { Button } from "../../components/ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../../components/ui/menu";
import { Popover, PopoverTrigger, PopoverPopup } from "../../components/ui/popover";
import { Progress, ProgressTrack, ProgressIndicator } from "../../components/ui/progress";
import { Ellipsis, ChevronRight, ChevronDown, FilterX, RefreshCw } from "lucide-react";
import { Badge } from "../../components/ui/badge";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../../components/ui/table";

import { academicCreditSummary, asCredit } from "./credits.js";
import { Projection } from "./Projection.jsx";

export function activeAcademicFilterCount(snap) {
  let count = 0;
  if (snap.academicFilters.suggestedTerm !== "all") count += 1;
  if (snap.academicFilters.statusType !== "all") count += 1;
  if (snap.academicFilters.courseNature !== "all") count += 1;
  if (snap.academicFilters.nodeStatus !== "all") count += 1;
  return count;
}

function filteredAcademicCourses(courses, filters) {
  const { suggestedTerm, statusType, courseNature } = filters;
  return (courses || []).filter((course) => {
    const termKey = [course.suggestedYear, course.suggestedTerm].filter(Boolean).join(" / ");
    if (suggestedTerm !== "all" && termKey !== suggestedTerm) return false;
    if (statusType !== "all" && String(course.statusType || "") !== statusType) return false;
    if (courseNature !== "all" && String(course.courseNature || "").trim() !== courseNature) return false;
    return true;
  });
}

function academicNodeMatchesStatus(node, filters) {
  return filters.nodeStatus === "all" || String(node.creditStatus || "") === filters.nodeStatus;
}

function academicNodeCourses(node, nodeCoursesMap) {
  const cached = nodeCoursesMap[node.id];
  return Array.isArray(cached) ? cached : (node.courses || []);
}

function academicNodeIsUnloadedLeaf(node, nodeCoursesMap) {
  return node.isLeaf && !(node.id in nodeCoursesMap);
}

function academicNodeHasVisibleContent(node, filters, nodeCoursesMap) {
  if (node.children?.some(child => academicNodeHasVisibleContent(child, filters, nodeCoursesMap))) return true;
  if (!academicNodeMatchesStatus(node, filters)) return false;
  if ([filters.suggestedTerm, filters.statusType, filters.courseNature].every(v => v === "all")) return true;
  if (!node.isLeaf) return false;
  if (!Array.isArray(nodeCoursesMap[node.id])) return true;
  return filteredAcademicCourses(academicNodeCourses(node, nodeCoursesMap), filters).length > 0;
}

function AcademicBadge({ type, children }) {
  const typeMap = { passed: "success", full: "success", overflow: "success", node_failed: "warning", not_full: "info", substituted: "warning", studying: "info", failed: "destructive" };
  return <Badge variant={typeMap[type] || "secondary"}>{children || "未知"}</Badge>;
}

function AcademicCourses({ courses, filters }) {
  const app = useAppContext();
  const filtered = filteredAcademicCourses(courses, filters);
  if (!filtered.length) return <div className="academic-empty text-muted-foreground">当前筛选下暂无课程明细</div>;

  return (
    <Table className="academic-course-table">
      <TableHeader>
        <TableRow>
          <TableHead>课程</TableHead>
          <TableHead>学分</TableHead>
          <TableHead>状态</TableHead>
          <TableHead>成绩</TableHead>
          <TableHead>学时</TableHead>
          <TableHead>课程性质</TableHead>
          <TableHead>建议修读</TableHead>
          <TableHead>课程类别</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {filtered.map((course, index) => (
          <TableRow key={`${course.kchId || course.kch}:${index}`} className={`is-${course.statusType || "unknown"}`}>
            <TableCell>
              <Button variant="link" size="sm" className="px-0" onClick={() => app.academic.loadAcademicCourseDetail(course.kchId)}>{course.name}</Button>
              <br /><span className="text-muted-foreground">{course.kch || course.kchId}</span>
            </TableCell>
            <TableCell>{course.creditText || "-"}</TableCell>
            <TableCell><AcademicBadge type={course.statusType}>{course.status || "-"}</AcademicBadge></TableCell>
            <TableCell>{course.score || course.maxScore || "-"}</TableCell>
            <TableCell>{course.hoursText || "-"}</TableCell>
            <TableCell>{course.courseNature || "-"}</TableCell>
            <TableCell>{[course.suggestedYear, course.suggestedTerm].filter(Boolean).join(" / ") || "-"}</TableCell>
            <TableCell>{course.courseCategory || "-"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function AcademicNode({ node, level }) {
  const app = useAppContext();
  const snap = useSnapshot(state);
  void snap.academicVersion;
  const filters = snap.academicFilters;
  const nodeCoursesMap = snap.academicNodeCourses;
  const children = (node.children || []).filter((child) => academicNodeHasVisibleContent(child, filters, nodeCoursesMap));
  const courses = filteredAcademicCourses(academicNodeCourses(node, nodeCoursesMap), filters);
  const passedCount = courses.filter((c) => c.statusType === "passed" || c.statusType === "substituted").length;
  const required = asCredit(node.requiredCredit);
  const earned = asCredit(node.earnedCredit);
  const progressWidth = Number.isFinite(required) && required > 0 ? Math.min(100, (earned / required) * 100) : 0;
  const nodeLoading = nodeCoursesMap[node.id]?.__loading;
  const nodeError = nodeCoursesMap[node.id]?.__error;
  const expanded = snap.academicExpandedNodes.has(node.id);
  const matched = academicNodeMatchesStatus(node, filters);
  const unloaded = academicNodeIsUnloadedLeaf(node, nodeCoursesMap);

  function handleToggle() {
    app.academic.toggleAcademicNode(node.id);
    if (!expanded && academicNodeIsUnloadedLeaf(node, nodeCoursesMap)) {
      app.academic.loadAcademicNodeCourses(node.id);
    }
  }

  return (
    <>
      <div
        className={cx(
          "group flex items-center min-h-[26px] gap-1 py-px px-2 border border-transparent text-foreground text-[13px] cursor-pointer hover:bg-accent",
          `level-${level}`
        )}
        role="treeitem"
        aria-level={level + 1}
        aria-expanded={expanded}
        tabIndex="0"
        onClick={handleToggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleToggle(); }
        }}
      >
        <Button aria-label={expanded ? "收起" : "展开"} variant="ghost" size="icon-xs" onClick={(e) => { e.stopPropagation(); handleToggle(); }}>
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </Button>
        <div className="flex-1 min-w-0 grid academic-node-grid items-center gap-2">
          <span className="academic-node-title" title={node.name}>{node.name}</span>
          <span className="academic-node-credit">
            {required > 0 && earned !== null && <Progress aria-label={node.name + "学分进度"} value={progressWidth} className="w-[120px] shrink-0" data-status={node.creditStatus}>
              <ProgressTrack className="h-1.5">
                <ProgressIndicator className="transition-all duration-500" style={{ background: { full: "var(--vscode-success)", passed: "var(--vscode-success)", overflow: "var(--vscode-warning)", node_failed: "var(--vscode-error)" }[node.creditStatus] || "var(--vscode-info)" }} />
              </ProgressTrack>
            </Progress>}
            {required === null && earned === null ? "—" : (earned ?? "—") + "/" + (required ?? "—")}
          </span>
          <span className="academic-node-state">
            <AcademicBadge type={node.creditStatus}>{node.creditStatusText || "未知"}</AcademicBadge>
            {node.substituteStatus && node.substituteStatus !== "none" && (
              <AcademicBadge type="substitute">{node.substituteStatusText || "课程替代"}</AcademicBadge>
            )}
          </span>
          <span className="academic-node-count">
            {!node.isLeaf ? `${children.length} 子项` : unloaded ? "展开查看" : (nodeLoading ? "加载中..." : nodeError ? "加载失败" : `${passedCount}/${courses.length || "-"} 课程`)}
          </span>
          <Menu>
            <MenuTrigger render={<Button aria-label="节点操作" variant="ghost" size="icon-xs" className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={(e) => e.stopPropagation()} />}><Ellipsis /></MenuTrigger>
            <MenuPopup align="end" onClick={e => e.stopPropagation()}>
              <MenuItem disabled={nodeLoading} onClick={() => {
                if (node.isLeaf) app.academic.reloadAcademicNodeCourses(node.id);
                else app.academic.refreshAcademicStatus(true);
              }}><RefreshCw aria-hidden="true" />{node.isLeaf ? "刷新课程明细" : "刷新培养方案"}</MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {expanded && (
        <div className="academic-children">
          {children.length ? (
            children.map((child) => <AcademicNode key={child.id} node={child} level={level + 1} />)
          ) : (
            !node.isLeaf || !matched ? <div className="academic-empty">当前筛选下没有匹配的子项</div> : nodeLoading ? (
              <div className="academic-empty text-muted-foreground">加载课程明细中...</div>
            ) : nodeError ? (
              <div className="academic-empty text-muted-foreground">明细加载失败。<Button variant="link" size="sm" onClick={() => app.academic.reloadAcademicNodeCourses(node.id)}>重试</Button></div>
            ) : (
              <AcademicCourses courses={courses} filters={filters} />
            )
          )}
        </div>
      )}
    </>
  );
}

export function AcademicStatusView() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  void snap.academicVersion;
  const nodes = snap.academicStatus?.nodes || [];
  const filters = snap.academicFilters;
  const nodeCoursesMap = snap.academicNodeCourses;
  const visibleNodes = nodes.filter((node) => academicNodeHasVisibleContent(node, filters, nodeCoursesMap));
  const summary = academicCreditSummary(nodes);
  const serverSummary = snap.academicStatus?.summary || {};

  const retry = <Button size="sm" variant="outline" disabled={snap.academicLoading} onClick={() => app.academic.refreshAcademicStatus(true)}><RefreshCw aria-hidden="true" />重新读取</Button>;
  const updatedAt = snap.academicStatus?.updatedAt;
  const issue = snap.academicError;
  if (!nodes.length) return (
    <div id="academic-status" className="academic-view flex-1">
      <div className="academic-empty text-muted-foreground" role="status">
        {snap.academicLoading ? "正在读取培养方案…" : <>{issue || "尚未获取学业数据。"} {retry}</>}
      </div>
    </div>
  );

  return (
    <div id="academic-status" className="academic-view flex-1" aria-busy={snap.academicLoading}>
      {issue && <div role="alert" className="credit-alert">{issue} 下方为上次成功读取的数据。 {retry}</div>}
      <section className="credit-summary">
        <div className="credit-heading">
          <strong>{summary?.plan || "培养方案"}</strong>
          <span>{snap.academicLoading ? "正在更新…" : updatedAt ? "同步于 " + new Date(updatedAt * 1000).toLocaleString("zh-CN", { hour12: false }) : "教务系统"}</span>
        </div>
        {summary ? <>
          <div className="credit-amount">
            <span>已获 <b>{summary.earned}</b> / {summary.required} 学分</span>
            <strong>{summary.remaining > 0 ? "还差 " + summary.remaining + " 学分" : summary.passed ? "培养方案已通过" : "总分已达标，分项待确认"}</strong>
            <span>{summary.percent}%</span>
          </div>
          <div className="credit-track" role="progressbar" aria-label="培养方案学分进度" aria-valuemin={0} aria-valuenow={Math.min(summary.percent, 100)} aria-valuemax={100}>
            <div style={{ width: Math.min(100, summary.percent) + "%" }} />
          </div>
          {summary.warnings.map((item, index) => <div key={index} className="credit-alert">
            {item.name}总分已够，{item.gaps.length ? item.gaps.join("、") + " 仍未达标。" : "教务系统仍标记为未通过，请核对分项。"}
          </div>)}
        </> : <div className="credit-alert">无法确定唯一的总学分要求，请按下方方案分别核对。</div>}
        <small>按培养方案统计已获学分。在读课程不提前计入，分项缺口不重复相加。</small>
        {summary && <Projection key={snap.academicEpoch} />}
        {snap.academicStatus?.partial && Object.values(nodeCoursesMap).some(c => c?.__error) && <div className="credit-alert">部分明细未获取，可展开对应分项重试。</div>}
      </section>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(116px,1fr))] gap-px border-b border-border bg-border">
        <Popover onOpenChange={(open) => { if (open && !snap.academicGpaDetail) app.academic.loadAcademicGpaDetail(); }}>
          <PopoverTrigger className="grid gap-0.5 min-w-0 px-2.5 py-2 bg-card cursor-pointer hover:bg-accent text-left">
            <span className="text-muted-foreground text-xs">GPA</span>
            <strong className="text-foreground text-sm font-medium truncate">{serverSummary.serverGpa || "-"}</strong>
          </PopoverTrigger>
          <PopoverPopup side="bottom" align="start" className="min-w-[280px]">
            <div className="text-sm font-semibold mb-2">绩点明细</div>
            {snap.academicGpaError ? <div role="alert">{snap.academicGpaError}<Button variant="link" onClick={() => app.academic.loadAcademicGpaDetail()}>重试</Button></div> : snap.academicGpaDetail == null ? (
              <div className="text-muted-foreground text-xs">加载中...</div>
            ) : snap.academicGpaDetail.length === 0 ? (
              <div className="text-muted-foreground text-xs">暂无数据</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border/50">
                      <th className="text-left font-medium py-1 pr-2">课程性质</th>
                      <th className="text-right font-medium px-2">学分</th>
                      <th className="text-right font-medium pl-2">绩点</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.academicGpaDetail.map((item, i) => (
                      <tr key={i} className="border-b border-border/30">
                        <td className="py-1.5 pr-2">{item.courseNature}</td>
                        <td className="text-right px-2">{item.credits}</td>
                        <td className="text-right pl-2 font-medium">{item.gpa}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PopoverPopup>
        </Popover>
        {[
          ["计划内已通过", (serverSummary.planPassedCourses ?? "—") + " / " + (serverSummary.planTotalCourses ?? "—")],
          ["在读", serverSummary.planStudyingCourses],
          ["未修", serverSummary.planUnstartedCourses],
          ["未通过", serverSummary.planFailedCourses],
        ].map(([name, count]) => <div className="grid gap-0.5 min-w-0 px-2.5 py-2 bg-card" key={name}>
          <span className="text-muted-foreground text-xs">{name}</span>
          <strong className="text-foreground text-sm font-medium">{count ?? "—"} 门</strong>
        </div>)}
      </div>
      <div className="academic-tree" role="tree" aria-label="培养方案分项">
        <div className="academic-tree-head">
          <span></span><span>学分要求节点</span><span>学分</span><span>状态</span><span>明细</span><span></span>
        </div>
        {visibleNodes.length ? (
          visibleNodes.map((node) => <AcademicNode key={node.id} node={node} level={0} />)
        ) : (
          <div className="academic-empty text-muted-foreground"><FilterX className="inline size-4 mr-1 align-[-2px]" />当前筛选下没有匹配课程。</div>
        )}
      </div>
    </div>
  );
}

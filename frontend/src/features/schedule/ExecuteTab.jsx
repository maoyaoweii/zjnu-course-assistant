import { useSnapshot } from "valtio";
import { ArrowLeft, ListChecks, Play, RefreshCw } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { PlanCourses, PlanNotes } from "./PlanCourses.jsx";
import { goTo } from "./schedule.js";

export function ExecuteTab({ busy }) {
  const app = useAppContext();
  const { plans, selectedPlanIndex, candidates, execution, executing } = useSnapshot(state.schedule);
  const plan = plans[selectedPlanIndex];
  if (!plan) {
    return (
      <div className="schedule-empty">
        <ListChecks /><h3>请先选择排课方案</h3>
        <Button variant="outline" onClick={() => goTo("plans")}><ArrowLeft />查看方案</Button>
      </div>
    );
  }
  const items = plan.items.map((item) => ({ ...item, color: candidates.findIndex((course) => course.key === item.courseKey) % 8 }));
  const pending = items.filter((item) => !item.isCurrent).length;
  return (
    <div className="schedule-scroll">
      <div className="execute-content">
        <div className="plan-heading">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2>方案 {plan.index + 1}</h2>
            <span>{items.length} 门课 · {plan.metrics.credits} 学分</span>
          </div>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => goTo("plans")}><ArrowLeft />更换方案</Button>
        </div>
        <PlanNotes plan={plan} />
        <div className="execution-actions">
          <Button size="sm" disabled={busy || !pending} onClick={() => app.schedule.execute("select").catch(app.showError)}>
            <Play />逐门选课
          </Button>
          <span>{pending ? `待提交 ${pending} 门课，明确失败时尝试备选教学班。` : "没有需要提交的课程。"}</span>
          <Button size="sm" variant="outline" disabled={busy || !pending} onClick={() => app.schedule.execute("grab").catch(app.showError)}>
            <RefreshCw />生成抢课任务
          </Button>
          <span>立即创建任务，按方案和备选教学班持续尝试。</span>
        </div>
        {executing && <p role="status">正在执行…</p>}
        {execution?.index === selectedPlanIndex && (
          <div className="grid gap-2 text-sm" role="status">
            <strong>方案 {execution.index + 1} · {execution.mode === "grab" ? "已生成抢课任务" : "选课结果"}</strong>
            {execution.uncertain && <p role="alert">执行已暂停，请刷新当前课表核对结果后再重新生成方案。</p>}
            {execution.task && <p>{execution.task.id} · {execution.task.candidateCourseCount} 门课 / {execution.task.candidateClassCount} 个教学班</p>}
            {execution.results.map((row) => (
              <p key={row.courseKey} className="text-xs">
                <span className={row.ok ? "text-success-foreground" : "text-warning-foreground"}>{row.uncertain ? "待核对" : row.ok ? "成功" : "失败"}</span>
                <span className="mx-2">{row.courseName}</span>{row.ok ? `${row.classNo} · ${row.teacherName}` : row.message}
              </p>
            ))}
          </div>
        )}
        <PlanCourses key={plan.index} plan={plan} items={items} />
      </div>
    </div>
  );
}

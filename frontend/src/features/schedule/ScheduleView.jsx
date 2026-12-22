import { useSnapshot } from "valtio";
import { ArrowRight, CalendarDays, ListTree, Play, RefreshCw, SlidersHorizontal, Wand2 } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { Tabs, TabsList, TabsPanel, TabsTab } from "../../components/ui/tabs";
import { CandidateTab } from "./CandidateTab.jsx";
import { ExecuteTab } from "./ExecuteTab.jsx";
import { PlansTab } from "./PlansTab.jsx";
import { RulesTab } from "./RulesTab.jsx";
import { goTo } from "./schedule.js";

const sections = [
  { key: "candidates", label: "候选课程", icon: ListTree, panel: CandidateTab },
  { key: "rules", label: "规则", icon: SlidersHorizontal, panel: RulesTab },
  { key: "plans", label: "方案", icon: CalendarDays, panel: PlansTab },
  { key: "execute", label: "执行", icon: Play, panel: ExecuteTab },
];

export function ScheduleView() {
  const app = useAppContext();
  const schedule = useSnapshot(state.schedule);
  const view = schedule.activeView;
  const counts = { candidates: schedule.candidates.length, plans: schedule.planMeta?.totalFamilies ?? 0 };
  const busy = schedule.loading || schedule.solving || schedule.executing;
  const hasPlans = counts.plans > 0;

  if (!schedule.loaded) {
    return (
      <div className="schedule-empty">
        {schedule.loading ? <Spinner /> : (
          <Button variant="outline" onClick={() => app.schedule.loadState().catch(app.showError)}>重新加载排课数据</Button>
        )}
      </div>
    );
  }

  return (
    <Tabs className="schedule-view" value={view} onValueChange={goTo}>
      <div className="schedule-nav">
        <TabsList aria-label="自动排课步骤">
          {sections.map(({ key, label, icon: Icon }) => (
            <TabsTab key={key} value={key}>
              <Icon />{label}{counts[key] > 0 && <span className="schedule-count">{counts[key]}</span>}
            </TabsTab>
          ))}
        </TabsList>
        <div className="schedule-actions">
          {view === "candidates" && counts.candidates > 0 && (
            <Button size="sm" onClick={() => goTo("rules")} disabled={busy}>设置规则<ArrowRight /></Button>
          )}
          {view === "rules" && hasPlans && (
            <Button size="sm" disabled={busy} onClick={() => goTo("plans")}>
              {schedule.loading ? <Spinner /> : <CalendarDays />}查看方案<ArrowRight />
            </Button>
          )}
          {((view === "rules" && !hasPlans) || (view === "plans" && schedule.planMeta)) && (
            <Button size="sm" variant={view === "plans" && hasPlans ? "outline" : "default"}
              disabled={!counts.candidates || busy} onClick={() => app.schedule.solve().catch(app.showError)}>
              {schedule.solving ? <Spinner /> : hasPlans ? <RefreshCw /> : <Wand2 />}
              {schedule.solving ? "正在排课" : hasPlans ? "重新生成" : "生成方案"}
            </Button>
          )}
          {view === "plans" && hasPlans && (
            <Button size="sm" disabled={busy} onClick={() => goTo("execute")}>确认方案<ArrowRight /></Button>
          )}
        </div>
      </div>
      {sections.map(({ key, panel: Panel }) => (
        <TabsPanel key={key} className="min-h-0 overflow-hidden" value={key}>
          <Panel busy={busy} />
        </TabsPanel>
      ))}
    </Tabs>
  );
}

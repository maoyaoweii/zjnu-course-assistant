import { courseExceedsCredit, state } from "./state.js";
import { applyStoredLayout, bindSplitters, constrainLayoutVars } from "../shared/layout.js";
import { showError } from "../shared/error.js";
import { createActivityFeature } from "../features/activity/activity.js";
import { createTimetableFeature } from "../features/timetable/timetable.js";
import { createAcademicFeature } from "../features/academic/academic.js";
import { createLogsFeature } from "../features/logs/logs.js";
import { createGrabFeature } from "../features/grab/grab.js";
import { createAuthFeature } from "../features/auth/auth.js";
import { createTreeFeature } from "../features/tree/tree.js";
import { createScheduleFeature } from "../features/schedule/schedule.js";

export function createApp() {
  const app = {
    state,
    showError: (error) => {
      if (error?.code === "session_expired" || error?.code === "unauthorized" || error?.status === 401) {
        app.auth.expireSession();
        return;
      }
      showError(error);
    },
    stateHelpers: { courseExceedsCredit },
  };
  const getApp = () => app;

  app.activity = createActivityFeature({ state, getApp });
  app.timetable = createTimetableFeature({ state, getApp });
  app.academic = createAcademicFeature({ state, getApp });
  app.logs = createLogsFeature({ state });
  app.grab = createGrabFeature({ state, getApp });
  app.auth = createAuthFeature({ state, getApp });
  app.schedule = createScheduleFeature({ state, getApp });
  app.tree = createTreeFeature({ state, getApp, helpers: app.stateHelpers });

  app.start = async () => {
    if (!state.bootstrap) await app.auth.loadBootstrap();
    if (!state.bootstrap.authenticated) return;
    if (window.location.hash === "#assistant") app.tree.switchTab("assistant");
    applyStoredLayout();
    bindSplitters();
    app.tree.setFilterStatus();
    app.activity.renderActivities();
    constrainLayoutVars();
    app.logs.connectLogStream();
    app.grab.connectEventStream();
  };

  return app;
}

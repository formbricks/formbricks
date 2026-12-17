import "server-only";
import type { JobHandler, TGlobalScopeJobData } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import { recordWorkflowScheduleTick } from "../runner/run-metrics";
import { runWorkflowScheduleTick } from "./schedule-tick";

/**
 * Handler for the recurring `workflow-schedule.tick` job (ENG-7795, ADR 0083): fires the Schedule
 * triggers that are due and records the tick's metric. A firing that fails is logged and stays due, so a
 * failed tick loses nothing; the next minute's tick tries it again.
 */
export const processWorkflowScheduleTickJob: JobHandler<TGlobalScopeJobData> = async (data, context) => {
  const result = await runWorkflowScheduleTick({ now: new Date() });
  recordWorkflowScheduleTick(result);

  if (result.started > 0 || result.skipped > 0) {
    logger.info(
      { jobId: context.jobId, jobName: context.jobName, scope: data.scope, ...result },
      "Workflow schedules fired"
    );
  }
};

import "server-only";
import { prisma } from "@formbricks/database";

/**
 * The limits one execution of a run works under (ADR 0088): the run's deadline, one clock from its
 * first start, and whether this process has been told to stop. Steps that wait on the network read
 * them too, so an HTTP request is cut at the deadline and makes no further try on a stopping server.
 */
export interface WorkflowRunLimits {
  deadline: Date;
  isStopping: () => boolean;
  now: () => Date;
}

/** The deadline of a run that first went to `running` at `startedAt`. */
export const getWorkflowRunDeadline = (startedAt: Date, timeLimitMs: number): Date =>
  new Date(startedAt.getTime() + timeLimitMs);

/**
 * What a run may do before its next step:
 * - `go`: start it.
 * - `time_limit`: the deadline has passed; the run fails with "Run time limit reached", not retried.
 * - `not_running`: something else ended the run (the repair job failed it); stop without a write.
 * - `stopping`: this process is stopping; start no step and hand the run to another process.
 */
export type TWorkflowStepGate = "go" | "time_limit" | "not_running" | "stopping";

/**
 * The three checks before each step, together (ADR 0088). The deadline wins over a stopping server: a
 * run past it would only fail on the next one. One read of the run's status per step.
 */
export const checkBeforeWorkflowStep = async ({
  runId,
  workspaceId,
  limits,
}: {
  runId: string;
  workspaceId: string;
  limits: WorkflowRunLimits;
}): Promise<TWorkflowStepGate> => {
  if (limits.now().getTime() >= limits.deadline.getTime()) return "time_limit";
  const run = await prisma.workflowRun.findFirst({
    where: { id: runId, workspaceId },
    select: { status: true },
  });
  if (run?.status !== "running") return "not_running";
  return limits.isStopping() ? "stopping" : "go";
};

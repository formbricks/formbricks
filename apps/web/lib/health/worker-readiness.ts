import "server-only";
import { env } from "@/lib/env";
import { getJobsWorkerBootstrapConfig } from "@/lib/jobs/config";

type TWorkerGlobals = typeof globalThis & {
  formbricksJobsRuntime?: unknown;
  formbricksOnlinePauseDelivery?: unknown;
};

/**
 * In split mode the job workers and the pause-delivery loop run in the API server, not in the
 * Next.js process behind it (ADR 0133). That Next.js process has none to wait for.
 */
export const workersRunInAnotherProcess = (): boolean => env.FORMBRICKS_BEHIND_API_SERVER === "1";

/** Why this process's background workers cannot take work yet, or undefined when they can. */
export const getWorkerReadinessProblem = (): "worker_starting" | "pause_delivery_starting" | undefined => {
  const runtime = globalThis as TWorkerGlobals;
  if (getJobsWorkerBootstrapConfig().enabled && !runtime.formbricksJobsRuntime) return "worker_starting";
  if (env.FORMBRICKS_UPGRADE_MODE === "online" && !runtime.formbricksOnlinePauseDelivery) {
    return "pause_delivery_starting";
  }
  return undefined;
};

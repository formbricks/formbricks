import type { TopicProcessingJobZodType } from "@formbricks/api-v3-schemas";
import type { TaxonomyRunStatus } from "@/modules/hub/types";
import type { TTopicDraft } from "./draft-contract";

/** What runs now. Only one job at a time: while one runs, nothing else can start. */
export type TActiveTopicJob = "initial" | "refresh" | "draft";

type TTopicGenerationInput = {
  /** The latest public job (generate, refresh, incoming or weekly). */
  job?: Pick<TopicProcessingJobZodType, "kind" | "state">;
  hasTree: boolean;
  /** The latest run's status, for a first generation that has no tree yet. */
  runStatus?: TaxonomyRunStatus;
  /** The latest run no longer exists. */
  runGone: boolean;
};

/**
 * Whether a Refresh or the first generation runs. Incoming and weekly jobs run on their own, alongside a
 * Refresh and in a busy workspace almost constantly, so they never count.
 */
export const isTopicGenerationRunning = ({ job, hasTree, runStatus, runGone }: TTopicGenerationInput) => {
  const jobActive = job?.state === "queued" || job?.state === "running";
  if (jobActive && (job?.kind === "refresh" || job?.kind === "initial")) return true;
  return !hasTree && !runGone && (runStatus === "pending" || runStatus === "running");
};

/** The one job the page shows as running: a generation or Refresh, else a draft build, else one starting. */
export const getActiveTopicJob = (
  input: TTopicGenerationInput & {
    draftState?: TTopicDraft["state"];
    /** A Generate or Refresh request is on its way. */
    isStarting: boolean;
  }
): TActiveTopicJob | null => {
  if (isTopicGenerationRunning(input)) return input.job?.kind === "refresh" ? "refresh" : "initial";
  if (input.draftState === "building" || input.draftState === "applying") return "draft";
  if (input.isStarting) return input.hasTree ? "refresh" : "initial";
  return null;
};

import type { TopicProcessingJobZodType } from "@formbricks/api-v3-schemas";
import type { TTopicDraftReview } from "./draft-contract";

/** A public job (generate, refresh, incoming, weekly) or a private draft job. */
export type TTopicJob = TopicProcessingJobZodType | TTopicDraftReview["job"];
type TJobState = TopicProcessingJobZodType["state"];

/** What the job card says under its progress bar; `outcome` is the state's own outcome line. */
export type TTopicJobNotice =
  | "draft_out_of_date"
  | "draft_records_unfinished"
  | "budget_paused"
  | "records_unfinished"
  | "records_unfinished_unknown"
  | "outcome";

export type TTopicJobStatus = {
  /** The state the badge shows, which can differ from the job's own. */
  shownState: TJobState;
  /** Resume continues a budget pause or unfinished public records with attempts remaining. */
  resumable: boolean;
  /** A draft that must be built again: out of date, or stopped by failed records. */
  needsDraftRebuild: boolean;
  /** Failed records, or the unread sample when discovery stops without a failure count. */
  unfinished: number;
  notice: TTopicJobNotice;
};

const getShownState = (job: TTopicJob, recoverable: boolean, needsRebuild: boolean): TJobState => {
  if (recoverable) return "incomplete";
  if (needsRebuild && job.state === "completed") return "stale";
  return job.state;
};

const getNotice = (
  status: Readonly<{
    draftOutOfDate: boolean;
    draftFailed: boolean;
    paused: boolean;
    showUnfinished: boolean;
    unfinished: number;
  }>
): TTopicJobNotice => {
  if (status.draftOutOfDate) return "draft_out_of_date";
  if (status.draftFailed) return "draft_records_unfinished";
  if (status.paused) return "budget_paused";
  if (status.showUnfinished)
    return status.unfinished > 0 ? "records_unfinished" : "records_unfinished_unknown";
  return "outcome";
};

/**
 * How the job card presents a job. Hub reports whether unfinished records have attempts remaining.
 * A recoverable failure isn't lost work: Resume retries only the
 * unfinished records, so it shows as Incomplete (yellow), like a budget pause, and says what to do; red
 * stays for what can't be resumed. Hub resumes a draft only after a budget pause, so a failed or out-of-date
 * draft is rebuilt instead.
 */
export const getTopicJobStatus = (job: TTopicJob, needsRebuild: boolean): TTopicJobStatus => {
  const paused = job.state === "incomplete" && job.reason === "processing_budget";
  // Older Hub versions provide no eligibility metadata; only a budget pause promises Resume.
  const retryAllowed = job.resumable ?? paused;
  const isUpdate = job.kind === "refresh" || job.kind === "incoming" || job.kind === "weekly";
  const recoverable =
    isUpdate &&
    retryAllowed &&
    (job.state === "failed" || job.state === "unsupported" || job.state === "incomplete");
  const hasFailedRecords = isUpdate && job.state === "failed" && job.failed_count > 0;
  const unfinished =
    job.phase === "discovery" && !hasFailedRecords
      ? Math.max(0, job.discovery_record_count - job.discovery_completed_count)
      : job.failed_count;
  const isDraft = job.kind === "draft" || job.kind === "draft_catchup";
  const draftOutOfDate = isDraft && (needsRebuild || job.state === "stale");
  const draftFailed = isDraft && job.state === "failed";
  return {
    shownState: getShownState(job, recoverable, needsRebuild),
    resumable: retryAllowed && (paused || recoverable) && !draftOutOfDate,
    needsDraftRebuild: draftOutOfDate || draftFailed,
    unfinished,
    notice: getNotice({
      draftOutOfDate,
      draftFailed,
      paused,
      showUnfinished: recoverable || hasFailedRecords,
      unfinished,
    }),
  };
};

/**
 * One share of the whole job, so the bar only moves forward: a job first reads a sample (discovery),
 * then sorts every record (classification). Shown against the record count.
 */
export const getTopicJobProgress = (job: TTopicJob): number => {
  if (job.state === "completed") return 1;
  const discoveryTotal = job.discovery_record_count;
  const discoveryDone = job.phase === "discovery" ? job.discovery_completed_count : discoveryTotal;
  const classificationDone = getTopicJobProcessedRecords(job);
  const total = discoveryTotal + job.record_count;
  return total > 0 ? Math.min(1, (discoveryDone + classificationDone) / total) : 0;
};

/** Records sorted so far, for the "X of Y open text records" label; the discovery sample isn't counted. */
export const getTopicJobProcessedRecords = (job: TTopicJob): number => {
  if (job.state === "completed") return job.record_count;
  if (job.phase === "discovery") return 0;
  return Math.min(job.record_count, job.completed_count);
};

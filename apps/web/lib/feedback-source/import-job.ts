import "server-only";
import { z } from "zod";
import { type CacheKey, createCacheKey } from "@formbricks/cache";
import {
  type JobHandler,
  type TFeedbackSourceImportJobData,
  putJobBackFirst,
  putJobBackLater,
} from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import type { TFeedbackSourceWithMappings } from "@formbricks/types/feedback-source";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { cache } from "@/lib/cache";
import { getSurvey } from "@/lib/survey/service";
import { findNotWorkspaceVisibleSurveyIds } from "@/lib/survey/visibility/outbound";
import type { TResponseCursor } from "../response/pagination";
import {
  type TImportResult,
  addImportResult,
  getFeedbackSourceImportRevision,
  importHistoricalResponsePage,
  isFormbricksSurveySource,
} from "./import";
import { getFeedbackSourceWithMappingsById } from "./service";

/**
 * How long an import's progress outlives its last page. It only has to bridge a retry's backoff or a
 * hand-over to another process (seconds to minutes); a day also covers a job left waiting while every
 * worker was down. A job that comes back after that starts over, which reconcile makes safe.
 */
export const FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long one run imports before it puts its job back behind the jobs waiting on the shared queue. The
 * import runs on `background-jobs`, whose worker slots also serve webhook deliveries and response
 * pipelines; a survey with tens of thousands of responses would otherwise hold a slot for its whole run.
 * The next run continues from the stored cursor, so a slice costs one Redis read.
 */
export const FEEDBACK_SOURCE_IMPORT_SLICE_MS = 30_000;

/** The pause before a yielded import runs again: just enough to let the waiting jobs go first. */
const FEEDBACK_SOURCE_IMPORT_YIELD_DELAY_MS = 1_000;

/** Thrown when Hub fails a page transiently, so the queue retries the run from the last completed page. */
export class FeedbackSourceImportRetryableError extends Error {
  constructor(readonly retryableFailures: number) {
    super(`Hub failed ${retryableFailures} record(s) of the page transiently`);
    this.name = "FeedbackSourceImportRetryableError";
  }
}

const ZImportProgress = z.object({
  cursor: z.object({ id: z.string().min(1), createdAt: z.coerce.date() }),
  totals: z.object({
    successes: z.number().int(),
    failures: z.number().int(),
    // Can go negative for matrix, ranking and multi-select (see `processBatch`), so no lower bound.
    skipped: z.number().int(),
  }),
});

type TImportProgress = z.infer<typeof ZImportProgress>;

/** The scalar ids every log line of an import carries. */
type TLogIds = Omit<TFeedbackSourceImportJobData, "configRevision"> & { jobId: string };

const readProgress = async (key: CacheKey, ids: TLogIds): Promise<TImportProgress | null> => {
  const stored = await cache.get<unknown>(key);
  if (!stored.ok) {
    logger.warn(
      { ...ids, code: stored.error.code },
      "Historical feedback import: progress unreadable, starting over"
    );
    return null;
  }
  if (stored.data === null) return null;
  const parsed = ZImportProgress.safeParse(stored.data);
  if (!parsed.success) {
    logger.warn(ids, "Historical feedback import: stored progress is malformed, starting over");
    return null;
  }
  return parsed.data;
};

/**
 * Fails the run on a page Hub failed transiently (a 5xx, a timeout, a network error), before the page counts
 * or is checkpointed: the stored cursor stays at the last completed page, so the queue retry imports this one
 * again, and its records that did land become a PATCH through reconcile. Permanent failures (a 4xx, a
 * reconcile check) don't stop the import: they are counted, since a retry wouldn't fix them.
 */
const throwOnRetryableFailures = (retryableFailures: number, ids: TLogIds & { attempt: number }): void => {
  if (retryableFailures === 0) return;
  logger.warn(
    { ...ids, retryableFailures },
    "Historical feedback import: Hub failed transiently, retrying the page"
  );
  throw new FeedbackSourceImportRetryableError(retryableFailures);
};

const forgetProgress = async (key: CacheKey, ids: TLogIds): Promise<void> => {
  const deleted = await cache.del([key]);
  if (!deleted.ok) {
    logger.warn({ ...ids, code: deleted.error.code }, "Historical feedback import: progress not deleted");
  }
};

/**
 * The source and survey of an import, or `null` when it must not run: either is gone or outside the job's
 * workspace, the source isn't fed by surveys, or the survey isn't visible to the whole workspace. Nothing a
 * retry would change, so the job then completes.
 */
const loadImportTarget = async (
  ids: TLogIds
): Promise<{ feedbackSource: TFeedbackSourceWithMappings; survey: TSurvey } | null> => {
  const { feedbackSourceId, surveyId, workspaceId } = ids;
  const [feedbackSource, survey] = await Promise.all([
    getFeedbackSourceWithMappingsById(feedbackSourceId, workspaceId),
    getSurvey(surveyId),
  ]);
  if (!feedbackSource || survey?.workspaceId !== workspaceId || !isFormbricksSurveySource(feedbackSource)) {
    logger.warn(
      ids,
      "Historical feedback import: source or survey not found in the workspace, nothing imported"
    );
    return null;
  }
  // The import copies responses out of the survey, so it is outbound (ENG-3283): checked again here, as
  // dispatch does, since a survey can be restricted after the import was asked for or between two runs.
  const restricted = await findNotWorkspaceVisibleSurveyIds([surveyId]);
  if (restricted.length > 0) {
    logger.warn(ids, "Historical feedback import: survey is not visible to the whole workspace, stopped");
    return null;
  }
  return { feedbackSource, survey };
};

/**
 * Replays one survey's past responses into a feedback source as a background job (ENG-7975), one page at
 * a time through `importHistoricalResponsePage`.
 *
 * After each page it stores the cursor and running totals in Redis under the job's id. A retried job (its
 * id stays the same) or one handed over by a stopping process reads them and continues with the next page,
 * so a restart loses at most the page in flight, and that page is safe to repeat: reconcile turns an
 * already-created record into a PATCH. A page Hub failed transiently (a 5xx, a timeout, a network error)
 * fails the run before it is checkpointed, so the queue retry imports it again; once the attempts run out,
 * the job fails rather than finishing with records missing. Without Redis the import still runs; it just can't resume.
 *
 * A stopping process finishes the page it is on and puts the job back first (ADR 0088). A run that has
 * imported for `FEEDBACK_SOURCE_IMPORT_SLICE_MS` puts its job back behind the waiting jobs instead, so the
 * shared queue keeps moving; neither uses up an attempt.
 *
 * Progress outlives a job whose attempts ran out, until its TTL. The enqueuer must give every import a job
 * id of its own, or a new import of the same survey would continue where the failed one stopped.
 *
 * Each run checks the current source against the queued revision so a resumed job never mixes
 * configurations across pages. The survey must be in the job's
 * workspace and visible to all of it, as the route checks today. The caller's own permission to read the
 * survey's responses is the enqueuer's to check.
 */
export const processFeedbackSourceImportJob: JobHandler<TFeedbackSourceImportJobData> = async (
  { feedbackSourceId, surveyId, workspaceId, configRevision },
  { jobId, attempt, isStopping }
) => {
  const startedAt = Date.now();
  const ids = { jobId, feedbackSourceId, surveyId, workspaceId };
  const target = await loadImportTarget(ids);
  if (!target) return undefined;
  const { feedbackSource, survey } = target;
  if (getFeedbackSourceImportRevision(feedbackSource, survey.id) !== configRevision) {
    logger.warn(ids, "Historical feedback import: source configuration changed since enqueue, stopped");
    return undefined;
  }

  const key = createCacheKey.feedbackSource.importProgress(jobId);
  const saved = await readProgress(key, ids);
  const totals: TImportResult = saved?.totals ?? { successes: 0, failures: 0, skipped: 0 };
  let cursor: TResponseCursor | undefined = saved?.cursor;
  if (saved) logger.info({ ...ids, attempt, ...totals }, "Historical feedback import: resuming");

  while (true) {
    const page = await importHistoricalResponsePage(feedbackSource, survey, cursor);
    throwOnRetryableFailures(page.retryableFailures, { ...ids, attempt });
    addImportResult(totals, page.result);

    if (!page.next) {
      logger.info({ ...ids, ...totals }, "Historical feedback import finished");
      await forgetProgress(key, ids);
      return undefined;
    }

    cursor = page.next;
    const stored = await cache.set(key, { cursor, totals }, FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS);
    if (!stored.ok) {
      logger.warn({ ...ids, code: stored.error.code }, "Historical feedback import: progress not stored");
    }

    if (isStopping?.()) return putJobBackFirst();
    // Yield only with the cursor stored: a run that can't resume would start over and never finish.
    if (stored.ok && Date.now() - startedAt >= FEEDBACK_SOURCE_IMPORT_SLICE_MS) {
      return putJobBackLater(FEEDBACK_SOURCE_IMPORT_YIELD_DELAY_MS);
    }
  }
};

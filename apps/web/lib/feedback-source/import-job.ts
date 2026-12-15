import "server-only";
import { z } from "zod";
import { type CacheKey, createCacheKey } from "@formbricks/cache";
import { type JobHandler, type TFeedbackSourceImportJobData, putJobBackFirst } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { getSurvey } from "@/lib/survey/service";
import type { TResponseCursor } from "../response/pagination";
import { type TImportResult, addImportResult, importHistoricalResponsePage } from "./import";
import { getFeedbackSourceWithMappingsById } from "./service";

/**
 * How long an import's progress outlives its last page. It only has to bridge a retry's backoff or a
 * hand-over to another process (seconds to minutes); a day also covers a job left waiting while every
 * worker was down. A job that comes back after that starts over, which reconcile makes safe.
 */
export const FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS = 24 * 60 * 60 * 1000;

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

const readProgress = async (key: CacheKey, ids: Record<string, string>): Promise<TImportProgress | null> => {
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
 * Replays one survey's past responses into a feedback source as a background job (ENG-7975), one page at
 * a time through `importHistoricalResponsePage`, the same path the request import takes.
 *
 * After each page it stores the cursor and running totals in Redis under the job's id. A retried job (its
 * id stays the same) or one handed over by a stopping process reads them and continues with the next page,
 * so a restart loses at most the page in flight, and that page is safe to repeat: reconcile turns an
 * already-created record into a PATCH. Without Redis the import still runs; it just can't resume.
 *
 * A stopping process finishes the page it is on and puts the job back first (ADR 0088).
 *
 * The job carries ids only. The source and the survey are read here, and the survey must be in the job's
 * workspace, as the route checks today. The caller's own permissions are the enqueuer's to check.
 */
export const processFeedbackSourceImportJob: JobHandler<TFeedbackSourceImportJobData> = async (
  { feedbackSourceId, surveyId, workspaceId },
  { jobId, attempt, isStopping }
) => {
  const ids = { jobId, feedbackSourceId, surveyId, workspaceId };
  const [feedbackSource, survey] = await Promise.all([
    getFeedbackSourceWithMappingsById(feedbackSourceId, workspaceId),
    getSurvey(surveyId),
  ]);
  // Gone, moved, or not a survey source: nothing a retry would change, so the job completes.
  if (!feedbackSource || survey?.workspaceId !== workspaceId || feedbackSource.type !== "formbricks_survey") {
    logger.warn(
      ids,
      "Historical feedback import: source or survey not found in the workspace, nothing imported"
    );
    return;
  }

  const key = createCacheKey.feedbackSource.importProgress(jobId);
  const saved = await readProgress(key, ids);
  const totals: TImportResult = saved?.totals ?? { successes: 0, failures: 0, skipped: 0 };
  let cursor: TResponseCursor | undefined = saved?.cursor;
  if (saved) logger.info({ ...ids, attempt, ...totals }, "Historical feedback import: resuming");

  while (true) {
    const page = await importHistoricalResponsePage(feedbackSource, survey, cursor);
    addImportResult(totals, page.result);

    if (!page.next) {
      logger.info({ ...ids, ...totals }, "Historical feedback import finished");
      const deleted = await cache.del([key]);
      if (!deleted.ok) {
        logger.warn({ ...ids, code: deleted.error.code }, "Historical feedback import: progress not deleted");
      }
      return;
    }

    cursor = page.next;
    const stored = await cache.set(key, { cursor, totals }, FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS);
    if (!stored.ok) {
      logger.warn({ ...ids, code: stored.error.code }, "Historical feedback import: progress not stored");
    }

    if (isStopping?.()) return putJobBackFirst();
  }
};

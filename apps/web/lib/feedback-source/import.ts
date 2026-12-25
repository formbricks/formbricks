import "server-only";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import {
  TFeedbackSourceFormbricksMapping,
  TFeedbackSourceWithMappings,
} from "@formbricks/types/feedback-source";
import { TSurvey } from "@formbricks/types/surveys/types";
import { loggableError } from "@/lib/utils/loggable-error";
import { hashString } from "../hash-string";
import { TResponseCursor } from "../response/pagination";
import { getResponses } from "../response/service";
import { isRetryableOnLaterImportRun, reconcileFeedbackRecords } from "./reconcile";
import { transformResponseToFeedbackRecords } from "./transform";

const IMPORT_BATCH_SIZE = 50;

export type TImportResult = { successes: number; failures: number; skipped: number };

type TImportPageOutcome = {
  /** Every failure counts here, permanent and retryable alike. */
  result: TImportResult;
  /**
   * How many of `result.failures` Hub may accept on a re-send: a 5xx, a timeout or a network error. The
   * background job fails its run before checkpointing the page so the queue retry imports it again.
   */
  retryableFailures: number;
};

const processBatch = async (
  responses: Awaited<ReturnType<typeof getResponses>>,
  survey: TSurvey,
  mappings: TFeedbackSourceFormbricksMapping[],
  tenantId: string,
  snapshotAt: Date
): Promise<TImportPageOutcome> => {
  let successes = 0;
  let failures = 0;
  let retryableFailures = 0;
  // Only this survey's mappings count towards the expectation. `transformResponseToFeedbackRecords`
  // filters on `m.surveyId === survey.id`, so counting every mapping the source holds would report
  // the other surveys' mappings as `skipped` records that were never expected in the first place.
  // No change while a source binds one survey; it keeps the number honest once one binds several.
  const surveyMappings = mappings.filter((mapping) => mapping.surveyId === survey.id);
  const expectedRecords = responses.length * surveyMappings.length;

  const allRecords = responses.flatMap((response) => {
    try {
      return transformResponseToFeedbackRecords(response, survey, mappings, tenantId);
    } catch (error) {
      // Contain a per-response transform failure so one malformed response can't abort the
      // entire historical import (the live pipeline path already isolates per response). The
      // response yields no records and is counted under `skipped`; the cause is logged.
      logger.error(
        { surveyId: survey.id, responseId: response.id, error: loggableError(error) },
        "Historical import: failed to transform response, skipping"
      );
      return [];
    }
  });

  if (allRecords.length > 0) {
    // Reconcile rather than count-and-drop: a 409 means the response was already ingested, and the
    // answers may have changed since. Blindly skipping is what left Hub holding stale values.
    //
    // snapshotAt is when this page of responses was read. An import can run for a long time, so a
    // record the live pipeline corrected in the meantime must not be reverted to this older copy.
    const reconciled = await reconcileFeedbackRecords(allRecords, tenantId, { snapshotAt });
    // A reconciled record was updated, so it counts as a success rather than a skip. Previously a
    // 409 landed in `skipped`, which is how "we silently kept the stale value" read as normal.
    // Superseded records are successes too: Hub holds a *newer* value, so it is already correct.
    successes = reconciled.created + reconciled.reconciled + reconciled.superseded;
    failures = reconciled.failures.length;
    retryableFailures = reconciled.failures.filter(isRetryableOnLaterImportRun).length;
  }

  // Approximate, and only ever about mapping: how many (response x mapping) pairs produced no
  // record, e.g. an unanswered question. It assumes one record per mapping, which matrix, ranking
  // and multi-select break — those expand one mapping into several records, so this can undercount
  // and even go negative for them. Pre-existing (unchanged by ENG-2058) and only ever a reporting
  // number, never a control-flow input.
  const unmappedSkipped = expectedRecords - allRecords.length;
  return { result: { successes, failures, skipped: unmappedSkipped }, retryableFailures };
};

export type TImportPage = TImportPageOutcome & {
  /** Where the next page starts, or `null` when this page was the last. */
  next: TResponseCursor | null;
};

/** Re-saving the same mappings can replace their row ids and change their order. */
export const getFeedbackSourceImportRevision = (
  source: TFeedbackSourceWithMappings,
  surveyId: string
): string => {
  const mappings = source.formbricksMappings
    .filter((mapping) => mapping.surveyId === surveyId)
    .map(({ elementId, hubFieldType, customFieldLabel }) =>
      JSON.stringify([elementId, hubFieldType, customFieldLabel])
    )
    // Use code-unit order so producers and workers agree even with different locales.
    .sort((a, b) => {
      if (a === b) return 0;
      return a < b ? -1 : 1;
    });

  return hashString(JSON.stringify([source.feedbackDirectoryId, source.importMode, mappings]));
};

/** Only a source fed by Formbricks surveys has past responses to import. */
export const isFormbricksSurveySource = (feedbackSource: TFeedbackSourceWithMappings): boolean =>
  feedbackSource.type === "formbricks_survey";

export const assertFormbricksSurveySource = (feedbackSource: TFeedbackSourceWithMappings): void => {
  if (!isFormbricksSurveySource(feedbackSource)) {
    throw new InvalidInputError("Historical import is only supported for Formbricks feedbackSources");
  }
};

/**
 * Imports one page of a survey's past responses into the source, starting after `cursor` (from the newest
 * response without one). The job checkpoints the returned cursor after each successful page.
 *
 * The cursor is also the import's snapshot boundary. It reads each response at or behind the cursor
 * exactly once. A response that sorts ahead of it (one created after the first page was read) is never
 * read: the live pipeline sends it when it finishes. A response backdated behind the cursor mid-import is
 * read, and if the pipeline sends it as well, reconcile turns the second write into a PATCH that
 * `snapshotAt` stops from reverting a newer value.
 */
export const importHistoricalResponsePage = async (
  feedbackSource: TFeedbackSourceWithMappings,
  survey: TSurvey,
  cursor?: TResponseCursor
): Promise<TImportPage> => {
  assertFormbricksSurveySource(feedbackSource);

  // Match the live ingestion path, which only runs on responseFinished. Without this the two
  // disagreed: the historical import pulled partials that the pipeline would never have sent.
  // "all" opts into partials — answers a respondent typed but never submitted.
  const filterCriteria =
    feedbackSource.importMode === "completedOnly" ? ({ finished: true } as const) : undefined;

  // Taken before the read so it can never be later than the data it describes: a guard that
  // wrongly thinks our copy is fresh would revert a newer write, which is the failure being
  // prevented. Erring the other way only skips a redundant PATCH.
  const snapshotAt = new Date();
  // Keyset paging, in the `createdAt desc, id desc` order `getResponses` sorts by. An offset counted
  // rows instead, so a response deleted mid-import moved the next page past one that was never read,
  // and one created mid-import pushed a read one back into the next page.
  const responses = await getResponses(survey.id, IMPORT_BATCH_SIZE, 0, filterCriteria, cursor);
  const last = responses.at(-1);
  if (!last) return { result: { successes: 0, failures: 0, skipped: 0 }, retryableFailures: 0, next: null };

  // Low quality responses have no Feedback Records (ENG-4026). Filtered here, after the page is read, rather
  // than in the query: the filter criteria can only select an outcome, not exclude one. Paging still runs
  // over the whole page, so a page of nothing but Low quality responses does not end the import.
  const publishable = responses.filter((response) => response.outcome !== "lowQuality");
  const outcome = await processBatch(
    publishable,
    survey,
    feedbackSource.formbricksMappings,
    feedbackSource.feedbackDirectoryId,
    snapshotAt
  );

  // From the whole page, Low quality responses included, so the next page starts where this one ended.
  const next = responses.length < IMPORT_BATCH_SIZE ? null : { id: last.id, createdAt: last.createdAt };
  return { ...outcome, next };
};

/** Imports every past response of the survey into the source, page by page, inside the caller. */
export const importHistoricalResponses = async (
  feedbackSource: TFeedbackSourceWithMappings,
  survey: TSurvey
): Promise<TImportResult> => {
  assertFormbricksSurveySource(feedbackSource);

  const totals: TImportResult = { successes: 0, failures: 0, skipped: 0 };
  let cursor: TResponseCursor | undefined;
  while (true) {
    const page = await importHistoricalResponsePage(feedbackSource, survey, cursor);
    addImportResult(totals, page.result);
    if (!page.next) return totals;
    cursor = page.next;
  }
};

/** Adds one page's counts to running totals, in place. */
export const addImportResult = (totals: TImportResult, page: TImportResult): void => {
  totals.successes += page.successes;
  totals.failures += page.failures;
  totals.skipped += page.skipped;
};

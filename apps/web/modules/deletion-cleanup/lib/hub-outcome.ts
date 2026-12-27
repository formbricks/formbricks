import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type {
  TFeedbackSourceFormbricksMapping,
  TFeedbackSourceWithMappings,
} from "@formbricks/types/feedback-source";
import type { TResponse } from "@formbricks/types/responses";
import { reconcileFeedbackRecords } from "@/lib/feedback-source/reconcile";
import { getFeedbackSourcesBySurveyId } from "@/lib/feedback-source/service";
import { createStaleRecordCheck } from "@/lib/feedback-source/stale-records";
import {
  type TFeedbackRecordSurvey,
  transformResponseToFeedbackRecords,
} from "@/lib/feedback-source/transform";
import { mapResponsePrismaToResponse, responseSelection } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { isSurveyOutboundAllowed } from "@/lib/survey/visibility/outbound";
import { loggableError } from "@/lib/utils/loggable-error";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { CLEANUP_SETTLE_MS } from "./constants";
import {
  type THubCallBudget,
  deleteHubRecords,
  deleteStaleHubRecords,
  isHubCallBudgetSpent,
} from "./hub-cleanup";

/** A claimed `hubResponseOutcome` row: one live response, and the Hub tenants that may hold its records. */
export type TOutcomeCleanupRow = {
  id: string;
  tenantIds: readonly string[];
  /** Exactly one id (the table's CHECK). */
  responseIds: readonly string[];
};

export type TOutcomeCleanupResult =
  | { status: "done" }
  /** Progress, not a failure: look again after `delayMs`. */
  | { status: "again"; delayMs: number }
  | { status: "failed"; error: string };

const DONE: TOutcomeCleanupResult = { status: "done" };
const AGAIN_AT_ONCE: TOutcomeCleanupResult = { status: "again", delayMs: 0 };

/**
 * How often one run re-reads the response and acts again because it changed under it. A reviewer changing a
 * response faster than the Hub answers is rare; past this the row is left to the next run, not looped on.
 */
const MAX_ROUNDS = 3;

/** What decides a response's records: its outcome, and through `updatedAt` its answers. */
type TVersion = Pick<TResponse, "outcome" | "updatedAt">;

const isSameVersion = (a: TVersion, b: TVersion): boolean =>
  a.outcome === b.outcome && a.updatedAt.getTime() === b.updatedAt.getTime();

/** What a pass did, so the check afterwards knows which version of the response it acted on. */
type TPass = { result: TOutcomeCleanupResult; actedOn: TVersion | "gone" };

/** The survey and its sources, read once per run however many responses of it a batch holds. */
const createLookups = () => {
  const surveys = new Map<string, ReturnType<typeof getSurvey>>();
  const sources = new Map<string, ReturnType<typeof getFeedbackSourcesBySurveyId>>();
  return {
    survey: (surveyId: string) => {
      if (!surveys.has(surveyId)) surveys.set(surveyId, getSurvey(surveyId));
      return surveys.get(surveyId)!;
    },
    sources: (surveyId: string) => {
      if (!sources.has(surveyId)) sources.set(surveyId, getFeedbackSourcesBySurveyId(surveyId));
      return sources.get(surveyId)!;
    },
  };
};
type TLookups = ReturnType<typeof createLookups>;

const responseIdOf = (row: TOutcomeCleanupRow): string => row.responseIds[0] ?? "";

/** One query for every response of the batch, in the shape the live pipeline publishes from. */
const readResponses = async (ids: string[]): Promise<Map<string, TResponse>> => {
  const rows = await prisma.response.findMany({ where: { id: { in: ids } }, select: responseSelection });
  return new Map(rows.map((row) => [row.id, mapResponsePrismaToResponse(row)]));
};

/** Removing the records: one Hub cleanup for all of a survey's responses, not one per response. */
const removeRecords = async (
  surveyId: string,
  group: { row: TOutcomeCleanupRow; response: TResponse }[],
  budget: THubCallBudget
): Promise<TOutcomeCleanupResult> => {
  const result = await deleteHubRecords(
    {
      tenantIds: [...new Set(group.flatMap(({ row }) => row.tenantIds))],
      surveyId,
      responseIds: group.map(({ response }) => response.id),
    },
    budget
  );
  const { status } = result;
  switch (status) {
    case "clean":
      return DONE;
    // Look once more after the settle time: a record on its way to the Hub can still land.
    case "deleted":
      return { status: "again", delayMs: CLEANUP_SETTLE_MS };
    case "budget":
      return AGAIN_AT_ONCE;
    case "failed":
      return { status: "failed", error: result.error };
  }
  throw new Error("Unhandled Hub cleanup status", { cause: status satisfies never });
};

const isNotConfigured = (failures: { error: { status?: number; message?: string } }[]): boolean =>
  failures.every(
    ({ error }) => error.status === NO_CONFIG_ERROR.status && error.message === NO_CONFIG_ERROR.message
  );

/** What a record the Hub already has costs on top of its refused create: a lookup and an update. */
const HUB_CALLS_PER_RECONCILED_RECORD = 2;

/** Creates or corrects a tenant's records; a result only when some did not land. */
const publishRecords = async (
  records: FeedbackRecordCreateParams[],
  tenantId: string,
  budget: THubCallBudget
): Promise<TOutcomeCleanupResult | null> => {
  if (records.length === 0) return null;
  budget.remaining -= records.length;

  // Reconciling, not blind-creating: a record that is still there (a corrected answer, or a cleanup that
  // had not run) is corrected in place instead of failing as a duplicate.
  const { failures, reconciled } = await reconcileFeedbackRecords(records, tenantId);
  budget.remaining -= reconciled * HUB_CALLS_PER_RECONCILED_RECORD;
  if (failures.length === 0) return null;
  return {
    status: "failed",
    error: isNotConfigured(failures) ? "hubNotConfigured" : `hubReconcile:${failures[0]?.error.status ?? 0}`,
  };
};

/** What the survey's sources publish to one Hub tenant for a response. */
type TTenantRecords = {
  /** Whether every source's records are known: nothing is deleted from the tenant unless they are. */
  complete: boolean;
  mappings: TFeedbackSourceFormbricksMapping[];
  records: FeedbackRecordCreateParams[];
};

/**
 * `null` for a response that cannot be transformed: it would fail the same way on every retry, and the live
 * pipeline and the historical import skip it too.
 */
const transformOrNull = (
  response: TResponse,
  survey: TFeedbackRecordSurvey,
  source: TFeedbackSourceWithMappings
): FeedbackRecordCreateParams[] | null => {
  try {
    return transformResponseToFeedbackRecords(
      response,
      survey,
      source.formbricksMappings,
      source.feedbackDirectoryId
    );
  } catch (error) {
    logger.error(
      { err: loggableError(error), responseId: response.id, surveyId: survey.id },
      "Outcome cleanup: transform failed"
    );
    return null;
  }
};

const collectTenantRecords = (
  response: TResponse,
  survey: TFeedbackRecordSurvey,
  sources: TFeedbackSourceWithMappings[]
): Map<string, TTenantRecords> => {
  const tenants = new Map<string, TTenantRecords>();
  for (const source of sources) {
    const records = transformOrNull(response, survey, source);
    const tenant = tenants.get(source.feedbackDirectoryId) ?? { complete: true, mappings: [], records: [] };
    tenants.set(source.feedbackDirectoryId, {
      complete: tenant.complete && records !== null,
      mappings: [...tenant.mappings, ...source.formbricksMappings],
      records: [...tenant.records, ...(records ?? [])],
    });
  }
  return tenants;
};

/**
 * Bringing the records of a restored or corrected response up to date, by the rule the live pipeline
 * follows: only a finished response, of a survey that is outbound-allowed, for each active feedback source.
 *
 * Records of an answer the response no longer has are deleted, and all current ones sent. A run that started
 * a response does both whatever the budget says by then: the next run starts over, so stopping between the
 * two would leave a response that needs more than one run's budget at the same point every time.
 *
 * A failure is returned for the row to be retried, but only after the other tenants had their turn: a
 * record the Hub keeps refusing must not hold them back.
 */
const rebuildRecords = async (
  response: TResponse,
  lookups: TLookups,
  budget: THubCallBudget
): Promise<TOutcomeCleanupResult> => {
  if (!response.finished) return DONE;
  const survey = await lookups.survey(response.surveyId);
  if (!survey || !isSurveyOutboundAllowed(survey)) return DONE;

  const tenants = collectTenantRecords(response, survey, await lookups.sources(survey.id));
  let failed: TOutcomeCleanupResult | null = null;
  let unfinished = false;
  for (const [tenantId, { complete, mappings, records }] of tenants) {
    if (!complete) continue;
    const removed = await deleteStaleHubRecords(
      { tenantIds: [tenantId], surveyId: survey.id, responseIds: [response.id] },
      createStaleRecordCheck(survey, response.data, mappings, records),
      budget
    );
    if (removed.status === "budget") unfinished = true;
    if (removed.status === "failed") failed ??= removed;
  }
  for (const [tenantId, { records }] of tenants) {
    // Awaited on its own line: inside `??=` an earlier failure would skip the call.
    const refused = await publishRecords(records, tenantId, budget);
    failed ??= refused;
  }
  return failed ?? (unfinished ? AGAIN_AT_ONCE : DONE);
};

/** One pass over the rows against each response as it is right now. */
const runPass = async (
  rows: TOutcomeCleanupRow[],
  budget: THubCallBudget,
  lookups: TLookups
): Promise<Map<string, TPass>> => {
  const passes = new Map<string, TPass>();
  const responses = await readResponses(rows.map(responseIdOf));

  const removals = new Map<string, { row: TOutcomeCleanupRow; response: TResponse }[]>();
  const rebuilds: { row: TOutcomeCleanupRow; response: TResponse }[] = [];
  for (const row of rows) {
    const response = responses.get(responseIdOf(row));
    // Deleted since: the response's own deletion cleanup removes its records.
    if (!response) passes.set(row.id, { result: DONE, actedOn: "gone" });
    else if (response.outcome === "lowQuality") {
      removals.set(response.surveyId, [...(removals.get(response.surveyId) ?? []), { row, response }]);
    } else rebuilds.push({ row, response });
  }

  for (const [surveyId, group] of removals) {
    const result = await removeRecords(surveyId, group, budget);
    for (const { row, response } of group) passes.set(row.id, { result, actedOn: response });
  }
  for (const { row, response } of rebuilds) {
    const result = isHubCallBudgetSpent(budget)
      ? AGAIN_AT_ONCE
      : await rebuildRecords(response, lookups, budget);
    passes.set(row.id, { result, actedOn: response });
  }
  return passes;
};

/** The current version of each response that still exists. */
const readVersions = async (ids: string[]): Promise<Map<string, TVersion>> => {
  const rows = await prisma.response.findMany({
    where: { id: { in: ids } },
    select: { id: true, outcome: true, updatedAt: true },
  });
  return new Map(rows.map((row) => [row.id, row]));
};

/**
 * Bring the Hub's records of each row's response in line with the response as it is NOW: Low quality
 * removes them, anything else rebuilds them from its current answers. The row says only which response to
 * look at; what to do is read from the database on every run, never from the row, so a mark, a restore and a
 * correction in any order (or a row that outlived the change that queued it) converge on the right state.
 *
 * Work is bounded by the batch, not multiplied by it: one read of all the responses, one survey and source
 * lookup per survey, one Hub cleanup per survey for the removals. A rebuild is one create per record, which
 * is the same cost as the live pipeline paying it, a lookup and an update for each record the Hub already
 * has, and one listing per Hub tenant to find stale records.
 *
 * A change that lands while the Hub is being written to is caught by a second read of the response afterwards
 * and acted on within the same run, so the final state does not depend on which of two overlapping drains
 * finishes last. Never throws for a Hub failure: it is a `failed` result, retried with backoff.
 */
export const reconcileResponseOutcomes = async (
  rows: TOutcomeCleanupRow[],
  budget: THubCallBudget
): Promise<Map<string, TOutcomeCleanupResult>> => {
  const results = new Map<string, TOutcomeCleanupResult>();
  const lookups = createLookups();
  let pending = rows;

  for (let round = 0; round < MAX_ROUNDS && pending.length > 0; round++) {
    const passes = await runPass(pending, budget, lookups);
    const current = await readVersions(pending.map(responseIdOf));

    const changed: TOutcomeCleanupRow[] = [];
    for (const row of pending) {
      const pass = passes.get(row.id) as TPass;
      const now = current.get(responseIdOf(row));
      const moved = pass.actedOn !== "gone" && now !== undefined && !isSameVersion(now, pass.actedOn);
      // A failed pass is repeated as well: it may have written some of the older answers before it failed.
      if (moved) changed.push(row);
      else results.set(row.id, pass.result);
    }
    pending = changed;
  }

  // Still changing after the last round: the next run reads the response afresh.
  for (const row of pending) results.set(row.id, AGAIN_AT_ONCE);
  return results;
};

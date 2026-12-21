import "server-only";
import { Prisma, Response } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { TEmbeddedValueResponse } from "@formbricks/types/embedded-data-resolver";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TSurvey } from "@formbricks/types/surveys/types";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { getSurvey } from "@/lib/survey/service";
import { buildServerEmbeddedValues } from "@/lib/surveyLogic/utils";
import { screenedInQuotaIds, updateQuotaCounters } from "./quota-counter";
import { getQuotas } from "./quotas";
import { evaluateQuotas, handleQuotas } from "./utils";

/**
 * The definitions quota evaluation screens a response against: the survey's quotas and the survey
 * itself. Loaded with `loadQuotaEvaluationContext` **before** the write transaction opens, because these
 * reads go through the root client: issued inside the transaction, each one checked out a second pool
 * connection while the transaction held the first, which stalls the transaction behind the pool when it
 * is saturated (ENG-3285). This keeps quota evaluation off that path; it says nothing about other root
 * reads a caller makes inside its own transaction. Nothing here depends on the row being written.
 *
 * It is a snapshot, on purpose. A quota edited between the load and the write screens that one response
 * against the previous definitions — the same staleness the reads always had, since they never ran on
 * the transaction's connection. The counts a full quota is judged on are not part of it: `handleQuotas`
 * reads them through the transaction. Do not move the load back inside the transaction to close that
 * window; that only brings the stall back.
 */
export interface TQuotaEvaluationContext {
  quotas: TSurveyQuota[];
  survey: TSurvey;
}

export interface QuotaEvaluationInput {
  /**
   * The survey the response belongs to, resolved from the database — the row just written on create, or
   * the stored response on update — never taken from the request body. The preloaded context must
   * belong to it, or evaluation is skipped.
   */
  surveyId: string;
  responseId: string;
  data: Response["data"];
  responseFinished: boolean;
  /** Before an edit that can change completion, read under the response lock. */
  wasFinished?: boolean;
  variables?: Response["variables"];
  language?: string;
  tx: Prisma.TransactionClient;
  /**
   * From `loadQuotaEvaluationContext`, called before the transaction. Required so every caller makes
   * the load explicit (each call site's tests pin that it happens before `$transaction`); `null` means
   * there is nothing to screen against.
   */
  quotaContext: TQuotaEvaluationContext | null;
  /**
   * The persisted response, used only to resolve `reserved` quota operands (ENG-1840) — a quota
   * condition on `country`, `browser` or `finished` reads its value from here via the reserved field
   * catalog. Optional so a caller without the row in hand still evaluates: those operands then read
   * as unset, exactly like an absent hidden field. Passed rather than re-fetched on purpose; every
   * call site already holds the row it just wrote, and quota evaluation runs inside the ingest
   * transaction where an extra query would be paid on every response.
   */
  response?: TEmbeddedValueResponse;
}

/**
 * What quota screening decided, without acting on it.
 *
 * `passedQuotas` is "this response's content matches the quota's criteria" and nothing more — a
 * matched quota that is already full screens the response *out*, which is a fact about stored counts
 * rather than about the payload and is decided by `handleQuotas`.
 */
export interface QuotaScreeningResult {
  quotas: TSurveyQuota[];
  passedQuotas: TSurveyQuota[];
  failedQuotas: TSurveyQuota[];
}

// Returns `null` when there is nothing to screen against — no quotas, or no such survey. Throws on a
// failed read; the write path's loader below turns that into "skip", the dry run lets it surface.
// `loadedSurvey` is used only when it is the same survey; anything else falls back to the read.
const readQuotaEvaluationContext = async (
  surveyId: string,
  loadedSurvey?: TSurvey
): Promise<TQuotaEvaluationContext | null> => {
  const quotas = await getQuotas(surveyId);

  if (!quotas || quotas.length === 0) {
    return null;
  }

  const survey = loadedSurvey?.id === surveyId ? loadedSurvey : await getSurvey(surveyId);
  if (!survey) {
    return null;
  }

  return { quotas, survey };
};

/**
 * Loads what `evaluateResponseQuotas` screens against. Call it before opening the write transaction and
 * pass the result in as `quotaContext`.
 *
 * Never throws: a failed read skips quota evaluation for this response, exactly as the same read did
 * when it ran inside `evaluateResponseQuotas`, which swallows its errors so quotas can never fail an
 * ingest.
 *
 * A caller that already holds the full survey (`getSurvey`'s `TSurvey`, never a partial select) passes
 * it as `loadedSurvey`, so the write doesn't read the survey a second time: React `cache()` doesn't
 * dedupe in route handlers (ENG-7972). A survey with another id is ignored and the survey is read.
 */
export const loadQuotaEvaluationContext = async (
  surveyId: string,
  loadedSurvey?: TSurvey
): Promise<TQuotaEvaluationContext | null> => {
  try {
    return await readQuotaEvaluationContext(surveyId, loadedSurvey);
  } catch (error) {
    logger.error({ error, surveyId }, "Error loading quota evaluation context");
    return null;
  }
};

const screenWithContext = (
  { quotas, survey }: TQuotaEvaluationContext,
  {
    data,
    variables = {},
    language = "default",
    response,
  }: Pick<QuotaEvaluationInput, "data" | "variables" | "language" | "response">
): QuotaScreeningResult => {
  const isDefaultLanguage = survey.languages.find((lang) => lang.default)?.language.code === language;
  const jsSurvey = toJsWorkspaceStateSurvey(survey);
  const { passedQuotas, failedQuotas } = evaluateQuotas(
    jsSurvey,
    data,
    variables,
    quotas,
    isDefaultLanguage ? "default" : language,
    // The survey is what lets a declared field of the same name shadow the reserved read
    // (ENG-2538); without it a quota on `url` counted the page address for every response whose
    // declared `url` was left blank.
    response ? buildServerEmbeddedValues(response, jsSurvey) : {}
  );

  return { quotas, passedQuotas, failedQuotas };
};

/**
 * The read half of quota evaluation: which of a survey's quotas this response's content matches.
 *
 * Split out so a dry run can ask the question without the write half answering it —
 * `POST /api/v3/responses/validate` reports the quotas a payload would count against, and a second
 * implementation of the matching would make that report a guess about the real one rather than a
 * statement of it. `evaluateResponseQuotas` below runs the same screening plus `handleQuotas`.
 *
 * Returns `null` when there is nothing to screen against — no quotas, or no such survey.
 */
export const screenResponseQuotas = async ({
  surveyId,
  ...input
}: Pick<QuotaEvaluationInput, "surveyId" | "data" | "variables" | "language" | "response"> & {
  responseFinished?: boolean;
}): Promise<QuotaScreeningResult | null> => {
  const context = await readQuotaEvaluationContext(surveyId);
  return context ? screenWithContext(context, input) : null;
};

export interface QuotaEvaluationResult {
  quotaFull?: TSurveyQuota | null;
  shouldEndSurvey: boolean;
  refreshedResponse?: Response | null;
}

// Management edits can finish or reopen a response. Lock before writing so concurrent
// edits cannot both claim the same transition. Client edits already hold this lock.
export const lockQuotaResponseCompletion = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  responseId: string,
  finished: boolean | undefined
): Promise<boolean | undefined> => {
  if (finished === undefined) return undefined;
  const [row] = await tx.$queryRaw<{ finished: boolean }[]>`
    SELECT finished FROM "Response"
    WHERE id = ${responseId} AND "surveyId" = ${surveyId} FOR NO KEY UPDATE
  `;
  return row?.finished;
};

/**
 * Reusable common quota evaluation logic for all API versions
 * @param input - The quota evaluation input containing survey, response, and form data
 * @returns The quota evaluation result with quotaFull, shouldEndSurvey, and refreshedResponse
 */
export const evaluateResponseQuotas = async (input: QuotaEvaluationInput): Promise<QuotaEvaluationResult> => {
  const {
    surveyId,
    responseId,
    data,
    variables = {},
    language = "default",
    responseFinished,
    wasFinished = responseFinished,
    tx,
    response,
    quotaContext,
  } = input;

  if (!quotaContext) {
    // A failed definition load skips screening, but completion still affects existing links.
    if (wasFinished !== responseFinished) {
      const before = await screenedInQuotaIds(tx, responseId);
      if (before.length) await updateQuotaCounters(tx, responseId, before, wasFinished);
    }
    return { shouldEndSurvey: false };
  }

  // Fail closed: definitions loaded for another survey would link this response to that survey's
  // quotas — possibly another tenant's — and hand its quota back to the respondent as `quotaFull`.
  if (
    quotaContext.survey.id !== surveyId ||
    quotaContext.quotas.some((quota) => quota.surveyId !== surveyId)
  ) {
    logger.error(
      { surveyId, contextSurveyId: quotaContext.survey.id, responseId },
      "Quota evaluation context does not belong to the response's survey; skipping quota evaluation"
    );
    return { shouldEndSurvey: false };
  }

  const before = await screenedInQuotaIds(tx, responseId);
  try {
    const result = screenWithContext(quotaContext, { data, variables, language, response });

    const quotaFull = await handleQuotas(
      surveyId,
      responseId,
      { passedQuotas: result.passedQuotas, failedQuotas: result.failedQuotas },
      responseFinished,
      tx
    );

    if (quotaFull?.action === "endSurvey") {
      const refreshedResponse = await tx.response.findUnique({
        where: { id: responseId },
      });

      return {
        quotaFull,
        shouldEndSurvey: true,
        refreshedResponse,
      };
    }

    return {
      quotaFull,
      shouldEndSurvey: false,
    };
  } catch (error) {
    logger.error({ error, responseId }, "Error evaluating quotas for response");
    return { shouldEndSurvey: false };
  } finally {
    await updateQuotaCounters(tx, responseId, before, wasFinished);
  }
};

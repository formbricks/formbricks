import "server-only";
import { logger } from "@formbricks/logger";
import { type TV3AIErrorContext, loggableAIError, mapV3AIError } from "@/app/api/v3/lib/ai-errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { applyV3OperationRateLimit, getV3RateLimitPrincipal } from "@/app/api/v3/lib/operation-rate-limit";
import {
  type InvalidParam,
  problemCapacityReached,
  problemConcurrencyLimitReached,
  problemInternalError,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { assertOrganizationAIConfigured } from "@/lib/ai/service";
import { getAITimeoutMs } from "@/lib/ai/timeout";
import { AI_TRACING_FEATURE } from "@/lib/posthog/ai-tracing-feature";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { surveyImportConcurrency } from "@/modules/survey/import/core/concurrency";
import type { TSurveyImportDraft } from "@/modules/survey/import/core/draft";
import {
  SurveyImportFailedError,
  SurveyImportInputError,
  SurveyImportTimeoutError,
  SurveyImportUnsupportedFileError,
  toRefusalResponse,
} from "@/modules/survey/import/core/errors";
import { yieldToOthers } from "@/modules/survey/import/core/event-loop";
import { openSurveyImportUpload, readSurveyImportUploadAs } from "@/modules/survey/import/core/upload-thread";
import { runDocumentImport } from "@/modules/survey/import/document/pipeline";
import type { TPreparedDocumentImport } from "@/modules/survey/import/document/prepare";
import { SURVEY_IMPORT_RETRY_AFTER_SECONDS } from "@/modules/survey/import/limits";
import type { TSurveyImportReport } from "@/modules/survey/import/types";
import { getSessionUserId } from "../lib/operations";
import { prepareV3SurveyCreateInput } from "../prepare";
import type { TV3SurveyImportTextBody } from "./schemas";

/**
 * How long one `import_survey_text` call may plan before it is stopped (ENG-7264 C), stretched by
 * `AI_TIMEOUT_MULTIPLIER` like every AI timeout. An MCP call is one request with no progress stream, and
 * MCP clients commonly give up on a tool call after 60 s (the TypeScript SDK's default request timeout),
 * so the plan has to finish inside that or its spend is wasted on an answer nobody reads. The document
 * lane sizes its AI calls to the time left and leaves what does not fit unplanned, named in the report,
 * so a long questionnaire comes back as a partial draft rather than as a failure. The editor's upload
 * keeps the full `SURVEY_IMPORT_DEADLINE_MS`, since it streams progress.
 */
export const V3_SURVEY_IMPORT_TEXT_DEADLINE_MS = 55_000;

/**
 * Time kept back from the planner for assembling and checking its draft. The planner stops itself at
 * its deadline and hands back what it planned (a partial draft, named in the report); if that deadline
 * were the outer one, the outer abort would fire first and that partial draft would be lost to a
 * timeout instead (ENG-7264). Five seconds is past a full-size questionnaire's assembly, and the
 * remaining 50 of the 55 are still far past the planning a questionnaire inside the text limit needs.
 */
export const V3_SURVEY_IMPORT_TEXT_ASSEMBLY_MARGIN_MS = 5_000;

/** The name the draft falls back to when the text declares no title and the caller gives none. */
const FALLBACK_NAME = "Imported survey";

/**
 * The lane names a draft after its file, less the extension, when the text declares no title. The
 * caller's name is no file name, so it gets an extension of its own: "NPS 2.0" stays "NPS 2.0".
 */
const draftFileName = (name: string | undefined): string => `${name ?? FALLBACK_NAME}.txt`;

const OPERATION = "surveys.import_text";

export type TV3SurveyImportTextResult = {
  /** The draft, in the v3 create body's shape: what `create_survey` takes. */
  payload: TSurveyImportDraft;
  report: TSurveyImportReport;
  validation: {
    valid: boolean;
    invalid_params: InvalidParam[];
    languages: Array<{ code: string; default: boolean; enabled: boolean }>;
  };
};

/**
 * Fixed details for the import's own failures: never the error's message, which can quote the text.
 * Each tells an agent what to do next, and none points back at this tool.
 */
const FAILED_DETAILS: Record<SurveyImportFailedError["reason"], string> = {
  too_many_questions:
    "The text has more questions than one import takes. Build the survey with create_survey and edit_survey_blocks instead, a few blocks at a time.",
  too_large_for_ai:
    "The text is too large for one AI import. Build the survey with create_survey and edit_survey_blocks instead, a few blocks at a time.",
  partly_unread:
    "The AI could not read part of the text. Try again, or build the survey with create_survey and edit_survey_blocks.",
  nothing_importable:
    "The text has no question the import can bring over. Send the questionnaire itself: its questions, with their options.",
  no_questions:
    "The AI could not read any questions from the text. Try again, or build the survey with create_survey and edit_survey_blocks.",
  draft_invalid:
    "The draft this import built did not pass the create's own checks. Try again, or build the survey with create_survey and edit_survey_blocks.",
  prompt_budget:
    "The text is past what one AI prompt holds. Build the survey with create_survey and edit_survey_blocks instead, a few blocks at a time.",
};

/** The answer when the import stops at its deadline, naming the budget it was actually given. */
const timedOutDetail = (deadlineMs: number): string =>
  `The import did not finish within ${String(Math.round(deadlineMs / 1000))} seconds and was stopped. Send a shorter part of the questionnaire, or build the survey with create_survey and edit_survey_blocks.`;

/** One signal for the plan: the caller leaving (`signal`) or the deadline, whichever comes first. */
const planAbort = (signal: AbortSignal | undefined, deadlineMs: number) => {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new SurveyImportTimeoutError());
  }, deadlineMs);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
};

/**
 * The reader names every refusal `file`, because the editor gives it a file. This lane has none: the same
 * problem is at `text`, the field the caller sent, or the error would point at a field the tool never
 * takes. The reader's fixed prose starts with "The file" too; say "The text" here.
 */
const nameRefusalForText = (error: unknown): unknown => {
  if (!(error instanceof SurveyImportInputError)) return error;
  const forText = (value: string): string => value.replace(/^The file\b/, "The text");
  const invalidParams = error.invalidParams.map((param) =>
    param.name === "file" || param.name.startsWith("file.")
      ? { ...param, name: `text${param.name.slice("file".length)}`, reason: forText(param.reason) }
      : param
  );
  return new SurveyImportInputError(invalidParams, forText(error.message), error.problemCode, error.details);
};

const validationOf = (payload: unknown): TV3SurveyImportTextResult["validation"] => {
  const preparation = prepareV3SurveyCreateInput(payload);
  return preparation.ok
    ? { valid: true, invalid_params: [], languages: preparation.languageRequests }
    : { valid: false, invalid_params: preparation.validation.invalidParams, languages: [] };
};

/** Text the import does not read as Markdown or CSV: a survey file's JSON, say. Named at `text`, not `file`. */
const notTextResponse = (requestId: string, instance: string): Response =>
  problemUnprocessableContent(requestId, "Send the questionnaire as Markdown or CSV text.", {
    instance,
    invalid_params: [{ name: "text", reason: "Expected Markdown or CSV text" }],
  });

/**
 * Read the text in the import's worker thread, as the editor's upload reads a file: the document the
 * lane plans, or `null` when the text sniffs as something other than Markdown or CSV (a JSON survey file).
 */
const readText = async (
  body: TV3SurveyImportTextBody,
  signal: AbortSignal
): Promise<TPreparedDocumentImport | null> => {
  const upload = await openSurveyImportUpload(new TextEncoder().encode(body.text), { signal });
  try {
    if (upload.type !== "csv") return null;
    // The document read is typed for both its kinds ("csv" | "docx"), so name the pair, not "csv" alone.
    const read = await readSurveyImportUploadAs<"csv" | "docx">(upload, "csv", draftFileName(body.name));
    return read.prepared;
  } finally {
    upload.close();
  }
};

type TFailureContext = {
  timedOut: boolean;
  /** The caller left (the MCP request's signal): nobody reads the answer, and it is no failure. */
  callerLeft: boolean;
  deadlineMs: number;
  log: ReturnType<typeof logger.withContext>;
  errorContext: TV3AIErrorContext & { instance: string };
};

/** The answer to a failed import. Never the error's message: it can quote the text. */
const failureResponse = (
  error: unknown,
  { timedOut, callerLeft, deadlineMs, log, errorContext }: TFailureContext
): Response => {
  const { requestId, instance } = errorContext;
  if (callerLeft && !timedOut) {
    log.info("Survey text import stopped: the caller left");
    return problemUnprocessableContent(requestId, "The caller left before the import finished.", {
      instance,
    });
  }
  if (timedOut || error instanceof SurveyImportTimeoutError) {
    log.warn({ deadlineMs }, "Survey text import hit its deadline");
    return problemUnprocessableContent(requestId, timedOutDetail(deadlineMs), { instance });
  }
  const failedDetail = error instanceof SurveyImportFailedError ? FAILED_DETAILS[error.reason] : undefined;
  if (failedDetail) {
    log.warn({ reason: (error as SurveyImportFailedError).reason }, "Survey text import refused the text");
    return problemUnprocessableContent(requestId, failedDetail, { instance });
  }
  if (error instanceof SurveyImportUnsupportedFileError) return notTextResponse(requestId, instance);
  const known =
    toRefusalResponse(nameRefusalForText(error), requestId, instance) ?? mapV3AIError(error, errorContext);
  if (known) return known;
  // Not through mapV3ThrownError, which logs the error whole.
  log.error({ ...loggableAIError(error), statusCode: 500 }, "Survey text import failed");
  return problemInternalError(requestId, undefined, instance);
};

/**
 * MCP's `import_survey_text` (ENG-7264 C): a questionnaire as Markdown or CSV text in, a survey draft, its
 * import report and the create's verdict on it out. A fallback for an agent that cannot write the survey
 * document itself; it runs the editor's document import (`modules/survey/import/document`) and saves
 * nothing, like `generate_survey`: the caller saves the draft with `create_survey`.
 *
 * In `generate_survey`'s order, every check before any AI spend: Create with AI's rate bucket (shared
 * with `generate_survey` and the upload's AI lanes), write access to the workspace, the organization's AI
 * gate, then a slot in the per-process import pool the upload uses. The text is read in the upload's own
 * worker thread under the same limits, so a crafted text cannot hold the server's thread.
 *
 * The text is untrusted. The lane copies every survey text from the source word for word and never from
 * the model's output (`document/prompt.ts`), so an instruction hidden in it can at most mistype or
 * misplace a question, which the create's checks or the caller's review catch.
 *
 * No REST twin: a public import endpoint would be a contract of its own, and the editor already has its
 * internal upload route. Returns a `Response` for every outcome and never throws.
 */
export async function importV3SurveyText({
  authentication,
  body,
  requestId,
  instance,
  signal,
}: {
  authentication: TV3Authentication;
  body: TV3SurveyImportTextBody;
  requestId: string;
  instance: string;
  /** The MCP request's signal: a client that leaves stops the spend. */
  signal?: AbortSignal;
}): Promise<Response> {
  const limited = await applyV3OperationRateLimit({
    config: rateLimitConfigs.api.v3SurveyGenerate,
    authentication,
    requestId,
    instance,
  });
  if (limited) return limited;

  const workspaceAccess = await requireV3WorkspaceAccess(
    authentication,
    body.workspaceId,
    "readWrite",
    requestId,
    instance
  );
  if (workspaceAccess instanceof Response) return workspaceAccess;
  const { organizationId, workspaceId } = workspaceAccess;
  const log = logger.withContext({ requestId, workspaceId, organizationId, operation: OPERATION });
  const errorContext = { requestId, instance, workspaceId, organizationId, operation: OPERATION };

  try {
    await assertOrganizationAIConfigured(organizationId);
  } catch (error) {
    return (
      mapV3AIError(error, errorContext) ??
      mapV3ThrownError(error, { log, requestId, instance, operation: OPERATION })
    );
  }

  // A signed-in caller holds a per-user share, the same key the editor's upload route uses, so one
  // person cannot import twice over. An API key's share is its organization's, not the key's own: a
  // principal that mints several keys would otherwise take every slot in the pool the editor's uploads
  // share and starve other tenants on this pod (ENG-7264 security review).
  // Read before the slot is taken: nothing between taking it and the `try` below may throw.
  const deadlineMs = getAITimeoutMs(V3_SURVEY_IMPORT_TEXT_DEADLINE_MS);
  const signedIn = authentication && "user" in authentication && Boolean(authentication.user?.id);
  const slot = surveyImportConcurrency.tryAcquire(
    signedIn ? (getV3RateLimitPrincipal(authentication) ?? undefined) : `organization:${organizationId}`
  );
  if (!slot.ok) {
    return slot.reason === "per_key"
      ? problemConcurrencyLimitReached(requestId, SURVEY_IMPORT_RETRY_AFTER_SECONDS, instance)
      : problemCapacityReached(requestId, SURVEY_IMPORT_RETRY_AFTER_SECONDS, instance);
  }

  const abort = planAbort(signal, deadlineMs);
  const startedAt = performance.now();
  try {
    const prepared = await readText(body, abort.signal);
    if (!prepared) return notTextResponse(requestId, instance);

    // The planner's own deadline stops planning and returns what it planned; it has to end before the
    // outer abort, or that partial draft is lost to a timeout. So it gets what the read left, less the
    // time assembly needs (ENG-7264).
    const planDeadlineMs =
      deadlineMs - (performance.now() - startedAt) - V3_SURVEY_IMPORT_TEXT_ASSEMBLY_MARGIN_MS;
    if (planDeadlineMs <= 0) throw new SurveyImportTimeoutError();

    const userId = getSessionUserId(authentication);
    const result = await runDocumentImport({
      prepared,
      workspaceId,
      organizationId,
      userId,
      // Traced apart from the editor's imports, and to the organization when an API key calls: a key
      // has no user, and its spend must still be traced (ai-code.mdx, ENG-7264).
      aiTracing: {
        distinctId: userId ?? `organization:${organizationId}`,
        feature: AI_TRACING_FEATURE.SurveyTextImport,
        workspaceId,
      },
      signal: abort.signal,
      deadlineMs: planDeadlineMs,
      onProgress: () => undefined,
    });
    // The create's own parse of the whole draft is one synchronous block (~1 s on a 2 MB draft): let the
    // pod's other requests in first, as the import's own checks do between theirs.
    await yieldToOthers(abort.signal);
    log.info(
      {
        durationMs: Math.round(performance.now() - startedAt),
        textChars: body.text.length,
        questionCount: result.report.summary.questions,
        inputTokens: result.usage?.inputTokens,
        outputTokens: result.usage?.outputTokens,
      },
      "Survey text import finished"
    );
    const data: TV3SurveyImportTextResult = {
      payload: result.payload,
      report: result.report,
      validation: validationOf(result.payload),
    };
    return successResponse(data, { requestId });
  } catch (error) {
    return failureResponse(error, {
      timedOut: abort.timedOut(),
      callerLeft: signal?.aborted ?? false,
      deadlineMs,
      log,
      errorContext,
    });
  } finally {
    abort.dispose();
    slot.release();
  }
}

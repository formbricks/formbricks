import "server-only";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TSurvey as TInternalSurvey } from "@formbricks/types/surveys/types";
import { brandKitNotUsableToProblem } from "@/app/api/v3/brand-kits/lib/problems";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import {
  type TV3SurveyWriteReport,
  capCustomCssIssues,
  customCssErrorsToInvalidParams,
  mapV3CustomCssError,
  toV3WriteExtensions,
} from "@/app/api/v3/lib/custom-css";
import {
  applyV3CustomCssRateLimit,
  getV3CustomCssPrincipal,
  isCustomCssValidationRequest,
} from "@/app/api/v3/lib/custom-css-rate-limit";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { applyV3OperationRateLimit, rateLimitedResponse } from "@/app/api/v3/lib/operation-rate-limit";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemSurveyHasLinkedCreatives,
  problemUnprocessableContent,
  problemVisibilityChangeNotAllowed,
  problemVisibilityNotEnabled,
  problemWorkspaceSurveyLimit,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { recordSurveyListPredicateMismatch } from "@/lib/authorization/metrics";
import { filterReadableSurveyIds, filterWritableSurveyIds } from "@/lib/authorization/resource-list";
import { capturePostHogEvent } from "@/lib/posthog";
import { hasResponsesLockingDateFormats, patchSendsBlocks } from "@/lib/survey/date-format-lock";
import { getSurveysWithCustomCssAndOwnerName } from "@/lib/survey/service";
import { isSurveySharedWithActor } from "@/lib/survey/visibility/access";
import {
  SurveyCreationVisibilityNotAllowedError,
  SurveyCreationVisibilityNotEnabledError,
} from "@/lib/survey/visibility/creation";
import { WorkspaceSurveyLimitError } from "@/lib/survey/visibility/limit";
import { isAwaitingProjection } from "@/lib/survey/visibility/policy";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { SurveyWriteAfterCommitError } from "@/lib/survey/write-transaction";
import { loggableError } from "@/lib/utils/loggable-error";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { type TCustomCssPreview, previewCustomCss } from "@/modules/custom-css/lib/service";
import { getCreativeCssRoot } from "@/modules/ee/creatives/lib/custom-css";
import {
  SurveyLinkedCreativesError,
  toUnlinkedCreativeAuditEvents,
} from "@/modules/ee/creatives/lib/linked-creatives";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { archiveSurvey, deleteSurvey, restoreSurvey } from "@/modules/survey/lib/surveys";
import { getSurveyCount, getWorkspaceSurveyCount } from "@/modules/survey/list/lib/survey";
import { getSurveyListPage } from "@/modules/survey/list/lib/survey-page";
import { getAuthorizedV3Survey } from "../authorization";
import {
  type TV3PublicBlock,
  applySurveyBlockOperations,
  findDuplicateBlockId,
  readPublicBlocks,
  remapBlockInvalidParamPath,
  reorderSurveyBlocks,
} from "../blocks";
import {
  type TV3SurveyCreateOptions,
  V3SurveyCreatePermissionError,
  V3SurveyInputValidationError,
  createV3Survey,
} from "../create";
import { getV3SurveyCreateInputInvalidParamsForDocument } from "../create-input";
import { V3SurveyEmbeddedFieldsError } from "../embedded-fields";
import { resolveV3EmbeddedFieldLibraryKeys } from "../embedded-fields-library";
import { fillMissingBlockIds } from "../generated-ids";
import { type TV3SurveysListQueryParseResult, parseV3SurveysListQuery } from "../parse-v3-surveys-list-query";
import { patchV3Survey } from "../patch-entry";
import {
  type TV3SurveyWritePrecondition,
  V3SurveyArchivedError,
  V3SurveyBrandKitChangedError,
  V3SurveyStaleError,
  V3SurveyStoredDocumentError,
  assertV3SurveyPrecondition,
} from "../patch-write-outcomes";
import {
  type TV3SurveyPrepareResult,
  prepareV3SurveyCreateInput,
  prepareV3SurveyPatchInput,
} from "../prepare";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import {
  type TV3CreateSurveyBody,
  type TV3SurveyBlockOp,
  type TV3SurveyCreatedFrom,
  type TV3SurveyCustomCssValidationRequest,
  type TV3SurveyDocument,
  type TV3SurveyValidationRequestBody,
  ZV3CreateSurveyBody,
  ZV3EditSurveyBlocksBody,
  ZV3ExpectedUpdatedAt,
  ZV3SetSurveyBlockOrderBody,
  ZV3SurveyCustomCss,
  ZV3SurveyValidationRequestBody,
  formatV3ZodInvalidParams,
} from "../schemas";
import {
  type TV3SurveyListRecord,
  type TV3SurveyVisibilityContext,
  V3SurveyLanguageError,
  V3SurveyUnsupportedShapeError,
  serializeV3SurveyFullListItem,
  serializeV3SurveyListItem,
  serializeV3SurveyResource,
  serializeV3SurveyVisibilityFields,
} from "../serializers";
import { V3SurveyTargetingChangedError, V3SurveyTargetingRateLimitedError } from "../targeting";
import { resolveV3SurveyResourceVisibility, resolveV3SurveyVisibilityContext } from "../visibility-context";
import { type TV3SurveyWriteConfirmation, getV3SurveyWriteConfirmationRefusal } from "../write-confirmation";
import { V3SurveyWritePermissionError } from "../write-permissions";

type TListV3SurveysParams = {
  searchParams: URLSearchParams;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

type TCreateV3SurveyParams = {
  body: TV3CreateSurveyBody;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
  createdFrom?: TV3SurveyCreatedFrom;
  createOptions?: TV3SurveyCreateOptions;
  authResult?: V3WorkspaceContext;
};

type TRawCreateV3SurveyParams = Omit<TCreateV3SurveyParams, "body"> & {
  body: unknown;
};

type TGetV3SurveyParams = {
  surveyId: string;
  lang?: string[];
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

// Shared shape for the single-survey mutation operations (delete, archive, restore): all locate the
// survey by its globally-unique id and enforce readWrite access + audit.
type TV3SurveyMutationParams = {
  surveyId: string;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
  /**
   * ENG-6930: MCP only. When set, a survey that is not a draft and has responses is left untouched
   * unless `confirmed`, and the caller gets the editor's caution text (428). REST never sets it.
   */
  writeConfirmation?: TV3SurveyWriteConfirmation;
};

type TPatchV3SurveyParams = TV3SurveyMutationParams & {
  body: unknown;
};

type TValidateV3SurveyParams = {
  body: TV3SurveyValidationRequestBody;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

type TRawValidateV3SurveyParams = Omit<TValidateV3SurveyParams, "body"> & {
  body: unknown;
};

const createWorkspaceIdSchema = z.object({
  workspaceId: z.cuid2(),
});

export function getSessionUserId(authentication: TV3Authentication): string | null {
  if (authentication && "user" in authentication && authentication.user?.id) {
    return authentication.user.id;
  }

  return null;
}

function serializeValidationResult<TDocument extends TV3SurveyDocument>(
  operation: "create" | "patch",
  preparation: TV3SurveyPrepareResult<TDocument>,
  customCss?: TCustomCssPreview
) {
  if (!preparation.ok || customCss?.ok === false) {
    // ENG-3641: no compiled CSS on a failed validation; the processor's errors are additive.
    return {
      valid: false,
      operation,
      invalid_params: [
        ...(preparation.ok ? [] : preparation.validation.invalidParams),
        ...(customCss?.ok === false ? customCssErrorsToInvalidParams(customCss.errors) : []),
      ],
      ...(customCss?.ok === false ? { errors: capCustomCssIssues(customCss.errors) } : {}),
    };
  }

  return {
    valid: true,
    operation,
    invalid_params: [],
    languages: preparation.languageRequests.map((languageRequest) => ({
      ...languageRequest,
      writeBehavior: "connect_or_create" as const,
    })),
    // ENG-3641: additive, and only when the payload carried custom CSS.
    ...(customCss?.ok
      ? { customCss: customCss.compiled, warnings: capCustomCssIssues(customCss.warnings) }
      : {}),
  };
}

/**
 * Custom CSS in a create or patch dry run (ENG-3641): processed only when the payload itself carries a
 * `customCss` key, so an existing validation request gets exactly the response it always did.
 */
function previewPayloadCustomCss(data: unknown): TCustomCssPreview | undefined {
  if (!isPlainObjectBody(data) || !("customCss" in data)) {
    return undefined;
  }
  const parsed = ZV3SurveyCustomCss.safeParse(data.customCss);
  // A malformed value is the schema's to report through `invalid_params`; nothing to process.
  return parsed.success ? previewCustomCss("survey", parsed.data) : undefined;
}

/**
 * The CSS-only validation variant (ENG-3641). Read access to the workspace, and to the survey when one is
 * named, which must belong to that workspace. Never writes, versions, touches timestamps or caches, and
 * grants nothing: a valid result does not bypass the write path's own permission and plan checks.
 */
async function validateV3SurveyCustomCss({
  body,
  authentication,
  requestId,
  instance,
}: Omit<TValidateV3SurveyParams, "body"> & { body: TV3SurveyCustomCssValidationRequest }): Promise<Response> {
  const authResult = await requireV3WorkspaceAccess(
    authentication,
    body.workspaceId,
    "read",
    requestId,
    instance
  );
  if (authResult instanceof Response) {
    return authResult;
  }

  if (body.surveyId) {
    const { survey, response } = await getAuthorizedV3Survey({
      surveyId: body.surveyId,
      authentication,
      access: "read",
      requestId,
      instance,
    });
    if (response) {
      return response;
    }
    // Same answer as an unknown or unreadable survey, so a survey's workspace is not probeable.
    if (survey.workspaceId !== authResult.workspaceId) {
      logger
        .withContext({ requestId, workspaceId: authResult.workspaceId, surveyId: body.surveyId })
        .warn({ statusCode: 403 }, "Custom CSS validation named a survey from another workspace");
      return problemForbidden(requestId, "You are not authorized to access this resource", instance);
    }
  }

  const preview = previewCustomCss(
    body.scope,
    body.data.customCss,
    body.creativeType ? getCreativeCssRoot(body.creativeType) : undefined
  );
  return successResponse(
    preview.ok
      ? {
          valid: true,
          operation: "customCss" as const,
          invalid_params: [],
          customCss: preview.compiled,
          warnings: capCustomCssIssues(preview.warnings),
        }
      : {
          valid: false,
          operation: "customCss" as const,
          invalid_params: customCssErrorsToInvalidParams(preview.errors),
          errors: capCustomCssIssues(preview.errors),
        },
    { requestId, cache: "private, no-store" }
  );
}

type TV3SurveyListPageQuery = Extract<TV3SurveysListQueryParseResult, { ok: true }>;

/**
 * One page of the survey list and its counts, for a caller whose access to the workspace is already
 * checked: the `GET /api/v3/surveys` operation, and the Survey list page, which prefetches its first page
 * through here (ENG-1559). Both counts and the rows cover only what the caller can read.
 */
export async function getV3SurveyListPage({
  workspaceId,
  query,
  authentication,
  actorContext,
  log,
}: {
  workspaceId: string;
  query: TV3SurveyListPageQuery;
  authentication: TV3Authentication;
  actorContext: TV3SurveyVisibilityContext["actorContext"];
  log: ReturnType<typeof logger.withContext>;
}): Promise<{
  surveys: TV3SurveyListRecord[];
  meta: {
    limit: number;
    nextCursor: string | null;
    totalCount: number | null;
    workspaceSurveyCount: number | null;
  };
}> {
  const surveyPagePromise = getSurveyListPage(workspaceId, {
    limit: query.limit,
    cursor: query.cursor,
    sortBy: query.sortBy,
    filterCriteria: query.filterCriteria,
    actorContext,
    visibilityFilter: query.visibilityFilter,
  });
  // Both counts are gated on includeTotalCount alone. The list client sends it only on the first
  // page and reads them from pages[0].meta, but any caller can ask for them on a cursor request.
  // Both count only what this caller can read (contract §6).
  const totalCountPromise = query.includeTotalCount
    ? getSurveyCount(workspaceId, query.filterCriteria, actorContext, query.visibilityFilter)
    : Promise.resolve(null);
  const workspaceSurveyCountPromise = query.includeTotalCount
    ? getWorkspaceSurveyCount(workspaceId, actorContext)
    : Promise.resolve(null);
  const [surveyPage, totalCount, workspaceSurveyCount] = await Promise.all([
    surveyPagePromise,
    totalCountPromise,
    workspaceSurveyCountPromise,
  ]);

  // ENG-3282, defence in depth: the SQL predicate already scoped the page; the graph confirms it in
  // one bulk check. A row it denies is dropped and counted — a disagreement between PostgreSQL and
  // SpiceDB is a projection bug to alert on, and failing closed on it is the safe direction.
  //
  // Only settled rows are confirmed. One the graph does not hold yet (a change in flight, or the initial
  // projection of a survey created or copied a moment ago) is decided from PostgreSQL facts by every
  // read, which the predicate already applied.
  let surveys = surveyPage.surveys;
  const actor = getV3AuthorizationActor(authentication);
  if (actorContext.enforced && actor) {
    const settledIds = surveys.filter((survey) => !isAwaitingProjection(survey)).map(({ id }) => id);
    const readable = await filterReadableSurveyIds(actor, settledIds);
    const deniedIds = settledIds.filter((id) => !readable.has(id));
    if (deniedIds.length > 0) {
      recordSurveyListPredicateMismatch(deniedIds.length);
      log.warn(
        { deniedSurveyIds: deniedIds, workspaceId },
        "Survey list predicate admitted rows the graph denies"
      );
      const denied = new Set(deniedIds);
      surveys = surveys.filter(({ id }) => !denied.has(id));
    }
  }

  const meta = {
    limit: query.limit,
    nextCursor: surveyPage.nextCursor,
    totalCount,
    workspaceSurveyCount,
  };

  // ENG-8433: a collaborator's level on a survey can be lower than what they may do in the workspace, so
  // the list says it per survey. Only for shared ones: most pages hold none and ask nothing.
  const sharedIds = surveys
    .filter((survey) => isSurveySharedWithActor(survey, actorContext))
    .map(({ id }) => id);
  const writable =
    actor && sharedIds.length > 0 ? await filterWritableSurveyIds(actor, sharedIds) : new Set<string>();
  const shared = new Set(sharedIds);

  return {
    surveys: surveys.map((survey) =>
      shared.has(survey.id)
        ? { ...survey, collaboratorPermission: writable.has(survey.id) ? "write" : "read" }
        : survey
    ),
    meta,
  };
}

export async function listV3Surveys({
  searchParams,
  authentication,
  requestId,
  instance,
}: TListV3SurveysParams): Promise<Response> {
  const log = logger.withContext({ requestId });

  try {
    const parsed = parseV3SurveysListQuery(searchParams);
    if (!parsed.ok) {
      log.warn({ statusCode: 400, invalidParams: parsed.invalid_params }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: parsed.invalid_params,
        instance,
      });
    }

    const authResult = await requireV3WorkspaceAccess(
      authentication,
      parsed.workspaceId,
      "read",
      requestId,
      instance
    );
    if (authResult instanceof Response) {
      return authResult;
    }

    const { workspaceId } = authResult;

    if (parsed.view === "full") {
      // ENG-6861: a full page carries up to 50 documents, so it draws on its own budget too.
      const rateLimited = await applyV3OperationRateLimit({
        config: rateLimitConfigs.api.v3SurveysFullList,
        authentication,
        requestId,
        instance,
      });
      if (rateLimited) return rateLimited;
    }

    // ENG-3282: resolved once and shared by the page, both counts and every item's `access`.
    const visibilityContext = await resolveV3SurveyVisibilityContext(
      authentication,
      authResult.organizationId
    );
    const { actorContext } = visibilityContext;
    if (actorContext.kind === "apiKey" && parsed.visibilityFilter.owner?.length) {
      const invalidParams = [
        {
          name: "filter[owner][in]",
          reason: "Filtering by owner needs a signed-in user; API keys own no surveys.",
        },
      ];
      log.warn({ statusCode: 400, invalidParams }, "Validation failed");
      return problemBadRequest(requestId, "Invalid query parameters", {
        invalid_params: invalidParams,
        instance,
      });
    }

    const { surveys, meta } = await getV3SurveyListPage({
      workspaceId,
      query: parsed,
      authentication,
      actorContext,
      log,
    });

    if (parsed.view === "full") {
      const { items, unsupportedSurveyIds } = await serializeV3SurveyFullListPage(
        workspaceId,
        surveys,
        visibilityContext,
        log
      );
      return successListResponse(
        items,
        { ...meta, unsupportedSurveyIds },
        { requestId, cache: "private, no-store" }
      );
    }

    return successListResponse(
      surveys.map((survey) => serializeV3SurveyListItem(survey, visibilityContext)),
      meta,
      { requestId, cache: "private, no-store" }
    );
  } catch (err) {
    return mapV3ThrownError(err, { log, requestId, instance, operation: "surveys.list" });
  }
}

/**
 * ENG-6861: `view=full` reads the page's documents in one query, once the page query and the graph check
 * have settled which rows it holds, and serializes each one as the single-survey resource plus the summary
 * fields. The page is not a snapshot: a survey deleted or restricted between the two reads is dropped, as
 * the next page would drop it. A legacy question-based survey, which GET /surveys/{id} refuses, is reported by id in
 * `meta.unsupportedSurveyIds` rather than failing a page the cursor could never get past.
 */
async function serializeV3SurveyFullListPage(
  workspaceId: string,
  surveys: TV3SurveyListRecord[],
  visibilityContext: TV3SurveyVisibilityContext,
  log: ReturnType<typeof logger.withContext>
) {
  // The visibility clause again, so a survey restricted since the page was read is dropped like a
  // deleted one rather than served whole to a caller who just lost it.
  const documents = await getSurveysWithCustomCssAndOwnerName(
    workspaceId,
    surveys.map(({ id }) => id),
    buildVisibleSurveyWhere(visibilityContext.actorContext)
  );
  const documentsById = new Map(documents.map((document) => [document.survey.id, document]));

  const items: ReturnType<typeof serializeV3SurveyFullListItem>[] = [];
  const unsupportedSurveyIds: string[] = [];
  for (const survey of surveys) {
    const document = documentsById.get(survey.id);
    if (!document) continue;
    try {
      items.push(serializeV3SurveyFullListItem(survey, document, visibilityContext));
    } catch (error) {
      if (!(error instanceof V3SurveyUnsupportedShapeError)) throw error;
      unsupportedSurveyIds.push(survey.id);
    }
  }

  if (unsupportedSurveyIds.length > 0) {
    log.warn({ unsupportedSurveyIds, workspaceId }, "Full survey list skipped unsupported survey shapes");
  }
  return { items, unsupportedSurveyIds };
}

/**
 * ENG-6930: Embedded Data the body alone shows cannot be taken — formats that disagree, a library key
 * the workspace does not have, a field that could never be stored. 400, naming each path.
 */
function problemV3SurveyEmbeddedFields(
  err: V3SurveyEmbeddedFieldsError,
  {
    log,
    requestId,
    instance,
  }: { log: ReturnType<typeof logger.withContext>; requestId: string; instance: string }
): Response {
  log.warn({ statusCode: 400, invalidParams: err.invalidParams }, "Survey Embedded Data refused");
  return problemBadRequest(requestId, "The survey's Embedded Data fields are invalid", {
    invalid_params: err.invalidParams,
    instance,
  });
}

/**
 * Map an error thrown during survey creation to its problem+json Response. Extracted from
 * createV3SurveyResponse to keep that handler's cognitive complexity within bounds; the survey import's
 * create (ENG-6850) maps the same errors the same way.
 */
export function mapV3SurveyCreateError(
  err: unknown,
  {
    log,
    requestId,
    instance,
  }: { log: ReturnType<typeof logger.withContext>; requestId: string; instance: string }
): Response {
  const kitProblem = brandKitNotUsableToProblem(err, requestId, instance);
  if (kitProblem) {
    log.warn({ statusCode: kitProblem.status }, "Survey brand kit not usable in the workspace");
    return kitProblem;
  }
  const customCssProblem = mapV3CustomCssError(err, { requestId, instance });
  if (customCssProblem) {
    log.warn(
      { statusCode: customCssProblem.status, errorCode: (err as Error).name },
      "Survey custom CSS refused"
    );
    return customCssProblem;
  }
  if (err instanceof V3SurveyEmbeddedFieldsError) {
    return problemV3SurveyEmbeddedFields(err, { log, requestId, instance });
  }
  if (err instanceof WorkspaceSurveyLimitError) {
    log.warn({ statusCode: 422, limit: err.limit }, "Workspace survey limit reached");
    return problemWorkspaceSurveyLimit(requestId, err.limit, err.count, instance);
  }
  if (err instanceof V3SurveyReferenceValidationError) {
    // Well-formed JSON that fails semantic/reference validation (dangling refs, duplicate ids,
    // undeclared locales, invalid media, unknown action-class ids) → 422, not 400 (which is reserved
    // for malformed/unknown-field requests rejected at the schema layer).
    log.warn({ statusCode: 422, invalidParams: err.invalidParams }, "Survey document validation failed");
    return problemUnprocessableContent(requestId, "Survey document failed validation", {
      invalid_params: err.invalidParams,
      instance,
    });
  }
  if (err instanceof V3SurveyUnsupportedShapeError) {
    log.warn({ statusCode: 400, errorCode: err.name }, "Unsupported survey shape");
    return problemBadRequest(requestId, err.message, {
      invalid_params: [{ name: "body", reason: err.message }],
      instance,
    });
  }
  if (err instanceof V3SurveyCreatePermissionError) {
    log.warn({ statusCode: 403, errorCode: err.name }, "Survey create permission check failed");
    return problemForbidden(requestId, err.message, instance);
  }
  // ENG-7508: a create that asked for `restricted` and cannot have it. Both are decided before any
  // write, so neither leaves a survey behind. The 422's code is the visibility change's, with a
  // create-specific detail: there is no survey to duplicate yet.
  if (err instanceof SurveyCreationVisibilityNotEnabledError) {
    log.warn(
      { statusCode: 403, errorCode: err.name },
      "Survey create asked for a visibility the organization does not have"
    );
    return problemVisibilityNotEnabled(requestId, instance);
  }
  if (err instanceof SurveyCreationVisibilityNotAllowedError) {
    log.warn({ statusCode: 422, errorCode: err.name }, "Survey create asked for restricted without an owner");
    return problemVisibilityChangeNotAllowed(requestId, instance, "create");
  }
  if (err instanceof InvalidInputError) {
    log.warn({ statusCode: 400, errorCode: err.name }, "Invalid survey input");
    return problemBadRequest(requestId, err.message, {
      invalid_params: [{ name: "body", reason: err.message }],
      instance,
    });
  }
  if (err instanceof V3SurveyInputValidationError) {
    // The document passed `ZV3CreateSurveyBody` but failed the survey service's stricter write
    // schema, caught by an explicit pre-write parse in `executeV3SurveyCreate`. Semantic, not
    // malformed → 422, in line with the reference-validation branch above. Deliberately keyed on
    // this typed error rather than on `ValidationError`: the latter is also thrown from work
    // `createSurvey` does *after* its transaction commits, where a 4xx would wrongly tell the
    // caller nothing was written. Those arrive wrapped in `SurveyWriteAfterCommitError` and are
    // answered as created (`createdEvenIfAfterCommitFailed`).
    log.warn({ statusCode: 422, invalidParams: err.invalidParams }, "Survey input validation failed");
    return problemUnprocessableContent(requestId, "Survey document failed validation", {
      invalid_params: err.invalidParams,
      instance,
    });
  }
  return mapV3ThrownError(err, { log, requestId, instance, operation: "surveys.create" });
}

/**
 * The survey a create made, also when only the work after its commit failed (the creator's response
 * alerts, scheduling, caches): the survey exists, so it is answered as created, or a client retrying
 * the 500 would make a second one. The failure is logged; anything else the create throws propagates.
 */
async function createdEvenIfAfterCommitFailed(
  create: () => Promise<TInternalSurvey>,
  log: ReturnType<typeof logger.withContext>
): Promise<TInternalSurvey> {
  try {
    return await create();
  } catch (error) {
    if (!(error instanceof SurveyWriteAfterCommitError)) throw error;
    log.error(
      { ...loggableError(error.cause), operation: "surveys.create" },
      "Survey create's work after the commit failed"
    );
    return error.result as TInternalSurvey;
  }
}

export async function createV3SurveyResponse({
  body,
  authentication,
  requestId,
  instance,
  auditLog,
  createdFrom,
  createOptions,
  authResult: providedAuthResult,
}: TCreateV3SurveyParams): Promise<Response> {
  const log = logger.withContext({ requestId, workspaceId: body.workspaceId });

  try {
    const createBody = body;

    const authResult =
      providedAuthResult ??
      (await requireV3WorkspaceAccess(
        authentication,
        createBody.workspaceId,
        "readWrite",
        requestId,
        instance
      ));

    if (authResult instanceof Response) {
      return authResult;
    }

    const report: TV3SurveyWriteReport = {};
    const survey = await createdEvenIfAfterCommitFailed(
      () =>
        createV3Survey(
          {
            ...createBody,
            workspaceId: authResult.workspaceId,
          },
          authentication,
          requestId,
          authResult.organizationId,
          { ...createOptions, report }
        ),
      log
    );
    const resource = serializeV3SurveyResource(
      survey,
      await resolveV3SurveyResourceVisibility(survey, authentication, authResult.organizationId)
    );

    if (auditLog) {
      auditLog.organizationId = authResult.organizationId;
      auditLog.targetId = survey.id;
      auditLog.newObject = resource;
    }

    const sessionUserId = getSessionUserId(authentication);
    if (sessionUserId && createdFrom) {
      capturePostHogEvent(
        sessionUserId,
        "survey_created",
        {
          survey_id: survey.id,
          survey_type: survey.type,
          organization_id: authResult.organizationId,
          workspace_id: authResult.workspaceId,
          question_count: survey.questions?.length ?? 0,
          created_from: createdFrom,
        },
        { organizationId: authResult.organizationId, workspaceId: authResult.workspaceId }
      );
    }

    return createdResponse(resource, {
      requestId,
      location: `/api/v3/surveys/${survey.id}`,
      extensions: toV3WriteExtensions(report),
    });
  } catch (err) {
    return mapV3SurveyCreateError(err, { log, requestId, instance });
  }
}

export async function createV3SurveyResponseFromRawInput({
  body,
  authentication,
  requestId,
  instance,
  auditLog,
}: TRawCreateV3SurveyParams): Promise<Response> {
  const log = logger.withContext({ requestId });
  const parsedBody = ZV3CreateSurveyBody.safeParse(body);

  if (!parsedBody.success) {
    const invalidParams = formatV3ZodInvalidParams(parsedBody.error, "body");
    log.warn({ statusCode: 400, invalidParams }, "Survey document validation failed");
    return problemBadRequest(requestId, "Invalid survey document", {
      invalid_params: invalidParams,
      instance,
    });
  }

  return await createV3SurveyResponse({
    body: parsedBody.data,
    authentication,
    requestId,
    instance,
    auditLog,
  });
}

export async function getV3Survey({
  surveyId,
  lang,
  authentication,
  requestId,
  instance,
}: TGetV3SurveyParams): Promise<Response> {
  const log = logger.withContext({ requestId, surveyId });

  try {
    const { survey, response, visibility } = await getAuthorizedV3Survey({
      surveyId,
      authentication,
      access: "read",
      requestId,
      instance,
    });

    if (response) {
      log.warn({ statusCode: response.status }, "Survey not found or not accessible");
      return response;
    }

    try {
      return successResponse(serializeV3SurveyResource(survey, visibility, { lang }), {
        requestId,
        cache: "private, no-store",
      });
    } catch (error) {
      if (error instanceof V3SurveyLanguageError) {
        log.warn({ statusCode: 400, detail: loggableError(error), lang }, "Invalid survey language selector");
        return problemBadRequest(requestId, error.message, {
          instance,
          invalid_params: [
            {
              name: "lang",
              reason: error.message,
              ...(error.normalizedCode && { identifier: error.normalizedCode }),
            },
          ],
        });
      }

      if (error instanceof V3SurveyUnsupportedShapeError) {
        log.warn({ statusCode: 400, detail: loggableError(error) }, "Unsupported v3 survey shape");
        return problemBadRequest(requestId, error.message, {
          instance,
          invalid_params: [
            {
              name: "survey",
              reason: error.message,
            },
          ],
        });
      }

      throw error;
    }
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "surveys.get" });
  }
}

export async function deleteV3Survey({
  surveyId,
  authentication,
  requestId,
  instance,
  auditLog,
  writeConfirmation,
}: TV3SurveyMutationParams): Promise<Response> {
  const log = logger.withContext({ requestId, surveyId });

  try {
    const { survey, authResult, response } = await getAuthorizedV3Survey({
      surveyId,
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });

    if (response) {
      log.warn({ statusCode: 403 }, "Survey not found or not accessible");
      return response;
    }

    const refusal = await getV3SurveyWriteConfirmationRefusal(survey, writeConfirmation, {
      action: "delete",
      requestId,
      instance,
    });
    if (refusal) {
      log.warn({ statusCode: 428 }, "Survey delete awaits confirmation");
      return refusal;
    }

    if (auditLog) {
      auditLog.targetId = survey.id;
      auditLog.organizationId = authResult.organizationId;
      auditLog.oldObject = survey;
    }

    await deleteSurvey(surveyId, {
      // The archived creatives the delete unlinked: one event each, by the same caller.
      onCreativesUnlinked: async (creatives, { organizationId }) => {
        if (!auditLog) return;
        const events = toUnlinkedCreativeAuditEvents({ ...auditLog, organizationId }, surveyId, creatives);
        await Promise.all(events.map((event) => queueV3AuditLog(event, requestId, log)));
      },
    });

    return noContentResponse({ requestId });
  } catch (error) {
    if (error instanceof SurveyLinkedCreativesError) {
      log.warn(
        { statusCode: 409, creativeCount: error.creatives.length },
        "Survey delete blocked by creatives"
      );
      return problemSurveyHasLinkedCreatives(requestId, error.creatives, instance);
    }
    return mapV3ThrownError(error, { log, requestId, instance, operation: "surveys.delete" });
  }
}

// archive and restore share the exact same flow (authorize readWrite → run the lifecycle service →
// audit the locked previous row and the result → return a minimal lifecycle ack); only the service and
// log label differ.
type TV3SurveyLifecycleResult = Readonly<{
  id: string;
  status: string;
  archivedAt: Date | null;
  /** Whether the locked write actually changed anything; a no-op is not audited. */
  changed: boolean;
  /** The row as read under the write's lock, before it changed. */
  previous: Readonly<{ id: string; status: string; archivedAt: Date | null }>;
  /** The exemption a policy-archived restore made, when it made one. */
  retentionExemptionId?: string | null;
}>;

async function runV3SurveyLifecycleMutation(
  { surveyId, authentication, requestId, instance, auditLog }: TV3SurveyMutationParams,
  {
    operation,
    mutate,
  }: {
    operation: "archive" | "restore";
    mutate: (id: string, authentication: TV3Authentication) => Promise<TV3SurveyLifecycleResult>;
  }
): Promise<Response> {
  const log = logger.withContext({ requestId, surveyId });

  try {
    const { survey, authResult, response } = await getAuthorizedV3Survey({
      surveyId,
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });

    if (response) {
      log.warn({ statusCode: 403 }, "Survey not found or not accessible");
      return response;
    }

    if (auditLog) {
      auditLog.targetId = survey.id;
      auditLog.organizationId = authResult.organizationId;
    }

    const mutatedSurvey = await mutate(surveyId, authentication);

    // The write path decides whether anything changed, on the locked row. A concurrent lifecycle call
    // between the authorization read and the lock can make the pre-read disagree with what was written.
    if (auditLog) {
      auditLog.oldObject = mutatedSurvey.previous;
      auditLog.newObject = {
        id: mutatedSurvey.id,
        status: mutatedSurvey.status,
        archivedAt: mutatedSurvey.archivedAt,
        ...("retentionExemptionId" in mutatedSurvey
          ? { retentionExemptionId: mutatedSurvey.retentionExemptionId }
          : {}),
      };
    }
    if (!mutatedSurvey.changed) {
      skipV3AuditLog(auditLog);
    }

    // Intentional lifecycle ack, not the full document resource: archive/restore operate on any
    // survey (incl. legacy question-based ones that serializeV3SurveyResource rejects), so we return
    // an explicit minimal shape rather than leaking the raw Prisma object or blocking those surveys.
    const ack = {
      id: mutatedSurvey.id,
      status: mutatedSurvey.status,
      archivedAt: mutatedSurvey.archivedAt,
    };
    return successResponse(ack, { requestId, cache: "private, no-store" });
  } catch (error) {
    if (error instanceof SurveyPurgingError) {
      // Still the documented 403, but with a detail that says why: the caller is allowed to restore it,
      // so the generic "not authorized" would send them looking at their permissions.
      log.warn(
        { operation: `surveys.${operation}`, statusCode: 403, errorCode: error.name },
        "Survey restore refused: being purged"
      );
      return problemForbidden(requestId, error.message, instance);
    }
    return mapV3ThrownError(error, { log, requestId, instance, operation: `surveys.${operation}` });
  }
}

export async function archiveV3Survey(params: TV3SurveyMutationParams): Promise<Response> {
  return runV3SurveyLifecycleMutation(params, { operation: "archive", mutate: (id) => archiveSurvey(id) });
}

export async function restoreV3Survey(params: TV3SurveyMutationParams): Promise<Response> {
  // The restorer is recorded on any data retention exemption the restore makes; an API key has no user.
  return runV3SurveyLifecycleMutation(params, {
    operation: "restore",
    mutate: async (id, authentication) => {
      const restored = await restoreSurvey(id, { restoredById: getSessionUserId(authentication) });
      if (restored.retentionExemptionId) {
        await auditRestoreExemption(params, id, restored.retentionExemptionId);
      }
      return restored;
    },
  });
}

/**
 * The exemption a restore made gets its own audit event, as one made through the exemptions API does
 * (`created` on `retentionExemption`), so filtering the audit log by exemptions shows every hold. Same
 * actor and organisation as the restore's own event, which `runV3SurveyLifecycleMutation` has set by now.
 */
async function auditRestoreExemption(
  { auditLog, requestId }: TV3SurveyMutationParams,
  surveyId: string,
  exemptionId: string
): Promise<void> {
  if (!auditLog) return;
  await queueV3AuditLog(
    {
      ...auditLog,
      action: "created",
      targetType: "retentionExemption",
      targetId: exemptionId,
      status: "success",
      oldObject: undefined,
      newObject: { surveyId, policy: "surveys", source: "restore" },
    },
    requestId,
    logger.withContext({ requestId, surveyId })
  );
}

/** The 422 for an archived survey, shared by the pre-write guard and the write's own `archivedAt` check. */
function problemSurveyArchived(requestId: string, instance: string): Response {
  return problemUnprocessableContent(requestId, "Survey is archived", {
    instance,
    invalid_params: [
      {
        name: "archivedAt",
        reason: "This survey is archived. Restore it before editing.",
      },
    ],
  });
}

/**
 * Map an error thrown during survey patch to its problem+json Response. Extracted from
 * patchV3SurveyResponse to keep that handler's cognitive complexity within bounds.
 */
export function mapV3SurveyPatchError(
  err: unknown,
  {
    log,
    requestId,
    instance,
    workspaceId,
  }: {
    log: ReturnType<typeof logger.withContext>;
    requestId: string;
    instance: string;
    workspaceId: string | undefined;
  }
): Response {
  const kitProblem = brandKitNotUsableToProblem(err, requestId, instance);
  if (kitProblem) {
    log.warn({ statusCode: kitProblem.status, workspaceId }, "Survey brand kit not usable in the workspace");
    return kitProblem;
  }
  const customCssProblem = mapV3CustomCssError(err, { requestId, instance });
  if (customCssProblem) {
    log.warn(
      { statusCode: customCssProblem.status, workspaceId, errorCode: (err as Error).name },
      "Survey custom CSS refused"
    );
    return customCssProblem;
  }

  if (err instanceof V3SurveyEmbeddedFieldsError) {
    return problemV3SurveyEmbeddedFields(err, { log, requestId, instance });
  }

  if (err instanceof V3SurveyReferenceValidationError) {
    // Semantic/reference validation failure on a well-formed document → 422 (see create handler).
    log.warn(
      { statusCode: 422, workspaceId, invalidParamCount: err.invalidParams.length },
      "Survey document validation failed"
    );
    return problemUnprocessableContent(requestId, "Survey document failed validation", {
      invalid_params: err.invalidParams,
      instance,
    });
  }

  if (err instanceof V3SurveyUnsupportedShapeError) {
    log.warn({ statusCode: 400, workspaceId, errorCode: err.name }, "Unsupported v3 survey shape");
    return problemBadRequest(requestId, err.message, {
      instance,
      invalid_params: [{ name: "survey", reason: err.message }],
    });
  }

  if (err instanceof V3SurveyWritePermissionError) {
    log.warn({ statusCode: 403, workspaceId, errorCode: err.name }, "Survey patch permission check failed");
    return problemForbidden(requestId, err.message, instance);
  }

  if (err instanceof V3SurveyStoredDocumentError) {
    log.warn(
      { statusCode: 422, workspaceId, invalidParamCount: err.invalidParams.length },
      "Stored survey does not satisfy the v3 document contract"
    );
    return problemUnprocessableContent(
      requestId,
      "The stored survey does not satisfy the v3 survey document contract. The reported paths are into the stored survey, not your request; a patch that includes corrected values for those fields is accepted, or repair them in the editor.",
      {
        code: "stored_survey_invalid",
        invalid_params: err.invalidParams,
        instance,
      }
    );
  }

  if (err instanceof V3SurveyArchivedError) {
    log.warn({ statusCode: 422, workspaceId }, "Survey was archived while the request was in flight");
    return problemSurveyArchived(requestId, instance);
  }

  if (err instanceof V3SurveyTargetingRateLimitedError) {
    // The workspace's segment-write budget (ENG-7746): the limiter's own message says when to retry.
    log.warn({ statusCode: 429, workspaceId }, "Survey segment write rate limited");
    return rateLimitedResponse(err.refusal, { requestId, instance });
  }

  if (err instanceof V3SurveyTargetingChangedError) {
    log.warn({ statusCode: 409, workspaceId }, "Survey targeting changed while the request was in flight");
    return problemConflict(requestId, err.message, instance);
  }

  if (err instanceof V3SurveyBrandKitChangedError) {
    log.warn({ statusCode: 409, workspaceId }, "Survey brand kit changed while the request was in flight");
    return problemConflict(requestId, err.message, instance);
  }

  if (err instanceof V3SurveyStaleError) {
    const currentUpdatedAt = err.currentUpdatedAt.toISOString();
    log.warn(
      {
        statusCode: 409,
        workspaceId,
        expectedUpdatedAt: err.expectedUpdatedAt.toISOString(),
        currentUpdatedAt,
        // "read" means the pre-flight caught it; "write" means the compare-and-set did, i.e. a real
        // race inside the request. Worth being able to tell apart in production.
        staleDetectedAt: err.detectedAt,
      },
      "Survey precondition failed"
    );
    return problemConflict(
      requestId,
      `Survey was modified since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the survey and retry.`,
      instance,
      {
        details: {
          expectedUpdatedAt: err.expectedUpdatedAt.toISOString(),
          currentUpdatedAt,
        },
      }
    );
  }

  if (err instanceof InvalidInputError) {
    log.warn({ errorCode: err.name, workspaceId, statusCode: 400 }, "Invalid survey input");
    return problemBadRequest(requestId, err.message, {
      invalid_params: [{ name: "body", reason: err.message }],
      instance,
    });
  }

  return mapV3ThrownError(err, {
    log,
    requestId,
    instance,
    operation: "surveys.patch",
    logFields: { workspaceId },
  });
}

/**
 * What a document mutation wants written, decided against the authorized survey (ENG-3069).
 *
 * `unchanged` exists so an idempotent no-op — reordering blocks into the order they are already in —
 * can skip the write entirely. Otherwise it would bump `updatedAt` and spuriously invalidate every
 * other caller's precondition, which would make the reorder endpoint's idempotence a lie.
 */
type TV3SurveyDocumentMutationInput =
  | {
      ok: true;
      input: unknown;
      logFields?: Record<string, unknown>;
      remapInvalidParam?: (param: InvalidParam) => InvalidParam;
    }
  | { ok: true; unchanged: true; logFields?: Record<string, unknown> }
  | {
      ok: false;
      detail: string;
      invalidParams: InvalidParam[];
      /**
       * Defaults to `unprocessable_content`. Set it when the rejection is a statement about the
       * *stored* survey rather than the request, so a client can tell "repair your survey" from
       * "fix your ops" — the same distinction the legacy guard makes.
       */
      code?: "stored_survey_invalid";
      logFields?: Record<string, unknown>;
    };

/** The 422 for a `buildInput` rejection, carrying its code only when one was set. */
function documentMutationRejection(
  built: Extract<TV3SurveyDocumentMutationInput, { ok: false }>,
  requestId: string,
  instance: string
): Response {
  return problemUnprocessableContent(requestId, built.detail, {
    instance,
    invalid_params: built.invalidParams,
    ...(built.code ? { code: built.code } : {}),
  });
}

/**
 * How a document write was guarded, for the log. "matched": the caller supplied one and it held.
 * "implicit": the block endpoints' own read-time token. "none": a PATCH with no `updatedAt`, i.e.
 * last-write-wins.
 */
const describePrecondition = (
  precondition: TV3SurveyWritePrecondition | undefined,
  effectivePrecondition: TV3SurveyWritePrecondition | undefined
): "matched" | "implicit" | "none" => {
  if (precondition) return "matched";
  if (effectivePrecondition) return "implicit";
  return "none";
};

type TV3SurveyDocumentMutationParams = TPatchV3SurveyParams & {
  operation: "patch" | "blocks.edit" | "blocks.reorder";
  precondition?: TV3SurveyWritePrecondition;
  buildInput: (ctx: {
    survey: TInternalSurvey;
    getResource: () => ReturnType<typeof serializeV3SurveyResource>;
  }) => TV3SurveyDocumentMutationInput;
};

/** Why the stored survey cannot take a v3 document write: archived, or legacy question-based. */
const getStoredSurveyRefusal = (
  survey: TInternalSurvey,
  {
    log,
    workspaceId,
    requestId,
    instance,
  }: { log: ReturnType<typeof logger.withContext>; workspaceId: string; requestId: string; instance: string }
): Response | null => {
  // Archived surveys are read-only. Editing (esp. flipping status back to inProgress) would let an
  // archived survey collect responses while it is queued for permanent deletion. Require restore first.
  // archivedAt is already loaded on `survey` (selectSurvey includes it), so no extra query — and reading
  // it from the same fetch the auth check used avoids a restore-between-reads TOCTOU.
  if (survey.archivedAt) {
    log.warn({ statusCode: 422, workspaceId }, "Attempted to patch an archived survey");
    return problemSurveyArchived(requestId, instance);
  }

  // Legacy question-based surveys have no v3 block list. Without this the block endpoints would
  // reach the serializer, throw V3SurveyUnsupportedShapeError and answer 400 — attributing a
  // property of the stored survey to the caller's request, and contradicting the 422
  // `stored_survey_invalid` the contract documents. PATCH already reports it that way via prepare.
  if (Array.isArray(survey.questions) && survey.questions.length > 0) {
    log.warn({ statusCode: 422, workspaceId }, "Legacy question-based survey is not v3-editable");
    return problemUnprocessableContent(
      requestId,
      "The stored survey does not satisfy the v3 survey document contract, so this request was not evaluated. Legacy question-based surveys are not supported by the v3 survey management API.",
      {
        code: "stored_survey_invalid",
        instance,
        invalid_params: [
          {
            name: "survey",
            reason: "Legacy question-based surveys are not supported by the v3 survey management API",
          },
        ],
      }
    );
  }

  return null;
};

/** Records the write on the audit log, when the request keeps one. */
const recordMutationAudit = (
  auditLog: TV3SurveyDocumentMutationParams["auditLog"],
  targetId: string,
  organizationId: string,
  oldObject: ReturnType<typeof serializeV3SurveyResource>,
  newObject: ReturnType<typeof serializeV3SurveyResource>
): void => {
  if (!auditLog) return;
  auditLog.targetId = targetId;
  auditLog.organizationId = organizationId;
  auditLog.oldObject = oldObject;
  auditLog.newObject = newObject;
};

/** The problem response for a failed document mutation, in the caller's coordinates. */
const mapDocumentMutationError = (
  error: unknown,
  remapInvalidParam: ((param: InvalidParam) => InvalidParam) | undefined,
  context: Parameters<typeof mapV3SurveyPatchError>[1]
): Response => {
  // A block op or reorder produced this document, so every `blocks.<i>` path is indexed against an
  // array the caller never sent. Rewrite them into the caller's coordinates — the op that produced
  // the block, or its stored index — before the error leaves the building. Both attributions carry
  // such paths: a stored-survey problem sits in a block whose index the ops may have shifted.
  if (remapInvalidParam && error instanceof V3SurveyReferenceValidationError) {
    return mapV3SurveyPatchError(
      new V3SurveyReferenceValidationError(error.invalidParams.map(remapInvalidParam)),
      context
    );
  }
  if (remapInvalidParam && error instanceof V3SurveyStoredDocumentError) {
    return mapV3SurveyPatchError(
      new V3SurveyStoredDocumentError(error.invalidParams.map(remapInvalidParam)),
      context
    );
  }
  return mapV3SurveyPatchError(error, context);
};

/**
 * The one write path for every v3 survey-document mutation: PATCH, block edits and block reorder.
 *
 * They differ only in how they turn the stored survey into a patch payload, which is what
 * `buildInput` supplies. Everything security-relevant — authorization, the archived and legacy
 * guards, entitlement checks inside patchV3Survey, audit enrichment, error mapping — happens here
 * once, so a new operation cannot accidentally ship without it.
 */
async function runV3SurveyDocumentMutation({
  surveyId,
  authentication,
  requestId,
  instance,
  auditLog,
  operation,
  precondition,
  buildInput,
  writeConfirmation,
}: TV3SurveyDocumentMutationParams): Promise<Response> {
  const log = logger.withContext({ requestId, surveyId, operation });
  let workspaceId: string | undefined;
  let remapInvalidParam: ((param: InvalidParam) => InvalidParam) | undefined;

  try {
    const { survey, authResult, response, visibility } = await getAuthorizedV3Survey({
      surveyId,
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });

    if (response) {
      log.warn({ statusCode: response.status }, "Survey not found or not accessible");
      return response;
    }

    workspaceId = survey.workspaceId;

    const storedSurveyRefusal = getStoredSurveyRefusal(survey, { log, workspaceId, requestId, instance });
    if (storedSurveyRefusal) return storedSurveyRefusal;

    // Serialized lazily: PATCH must not pay for it, and a legacy question-based survey would throw
    // out of the serializer as a 400 here instead of the 422 the prepare step already gives it.
    let cachedResource: ReturnType<typeof serializeV3SurveyResource> | undefined;
    const getResource = (): ReturnType<typeof serializeV3SurveyResource> => {
      cachedResource ??= serializeV3SurveyResource(survey, visibility);
      return cachedResource;
    };

    // The block endpoints write a whole `blocks` array built from *this* read. Without a precondition a
    // concurrent write — another agent's insert, the editor's autosave — is silently overwritten and
    // both callers see 200: the exact block loss these endpoints exist to prevent. So a caller that
    // sends none still gets one, the survey as this request read it, and a race answers 409 instead of
    // dropping a block. PATCH keeps its documented last-write-wins when the body carries no
    // `updatedAt`: a whole-array PATCH caller knows it is replacing everything.
    const effectivePrecondition =
      precondition ?? (operation === "patch" ? undefined : { expectedUpdatedAt: survey.updatedAt });

    // RFC 9110 evaluates a precondition *before* the method, so it goes ahead of `buildInput` and not
    // only on the paths that reach the write. Block ops resolve against live server state, which
    // means the commonest reason one fails to apply is exactly that the survey moved on — and the one
    // caller who supplied `expectedUpdatedAt` would otherwise get a 422 blaming its request when the
    // honest answer is 409, re-read and retry. `patchV3Survey` re-checks the same value as a cheap
    // pre-flight; the compare-and-set in its UPDATE remains the guarantee.
    assertV3SurveyPrecondition(survey, effectivePrecondition);

    const refusal = await getV3SurveyWriteConfirmationRefusal(survey, writeConfirmation, {
      action: "change",
      requestId,
      instance,
    });
    if (refusal) {
      log.warn({ statusCode: 428, workspaceId }, "Survey change awaits confirmation");
      return refusal;
    }

    const built = buildInput({ survey, getResource });

    if (!built.ok) {
      log.warn(
        { statusCode: 422, workspaceId, invalidParamCount: built.invalidParams.length, ...built.logFields },
        "Survey document mutation rejected"
      );
      return documentMutationRejection(built, requestId, instance);
    }

    if ("unchanged" in built) {
      // Already precondition-checked above: a reorder into the order the survey already holds must
      // still refuse a stale caller, or a 200 here reads as "your view is current" when it is not.
      const resource = getResource();
      recordMutationAudit(auditLog, survey.id, authResult.organizationId, resource, resource);
      log.info(
        { statusCode: 200, workspaceId, wrote: false, ...built.logFields },
        "Survey document unchanged"
      );
      return successResponse(resource, { requestId, cache: "private, no-store" });
    }

    remapInvalidParam = built.remapInvalidParam;
    const oldResource = getResource();

    const report: TV3SurveyWriteReport = {};
    const updatedSurvey = await patchV3Survey(survey, built.input, {
      requestId,
      organizationId: authResult.organizationId,
      precondition: effectivePrecondition,
      reportedVisibility: oldResource,
      visibleSurveyWhere: buildVisibleSurveyWhere(visibility.actorContext),
      targetingActor: visibility.actorContext,
      report,
      customCssPrincipal: getV3CustomCssPrincipal(authentication),
      actor: getV3AuthorizationActor(authentication) ?? undefined,
    });
    // Visibility is unchanged by a document write (it is never writable through one), so the
    // request's context still describes the updated survey.
    const resource = serializeV3SurveyResource(updatedSurvey, visibility);

    recordMutationAudit(auditLog, updatedSurvey.id, authResult.organizationId, oldResource, resource);

    log.info(
      {
        statusCode: 200,
        workspaceId,
        wrote: true,
        precondition: describePrecondition(precondition, effectivePrecondition),
        ...built.logFields,
      },
      "Survey document updated"
    );

    return successResponse(resource, {
      requestId,
      cache: "private, no-store",
      extensions: toV3WriteExtensions(report),
    });
  } catch (error) {
    return mapDocumentMutationError(error, remapInvalidParam, { log, requestId, instance, workspaceId });
  }
}

/**
 * A round-tripped `updatedAt` is the PATCH caller's precondition. Read here as well as in prepare so
 * the pipeline evaluates it *before* the body is validated: a stale echo whose blocks no longer fit the
 * survey — a language was added since the read — must answer 409, not a 422 blaming the request.
 * A malformed value is left for prepare to report as `read_only_field`.
 */
function readBodyPrecondition(body: unknown): TV3SurveyWritePrecondition | undefined {
  if (!isPlainObjectBody(body)) {
    return undefined;
  }
  const parsed = ZV3ExpectedUpdatedAt.safeParse(body.updatedAt);
  return parsed.success ? { expectedUpdatedAt: new Date(parsed.data) } : undefined;
}

export async function patchV3SurveyResponse({ body, ...params }: TPatchV3SurveyParams): Promise<Response> {
  return runV3SurveyDocumentMutation({
    ...params,
    body,
    operation: "patch",
    precondition: readBodyPrecondition(body),
    buildInput: () => ({
      ok: true,
      input: body,
      logFields: {
        patchedFields: isPlainObjectBody(body) ? Object.keys(body) : undefined,
      },
    }),
  });
}

function isPlainObjectBody(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Mint every id an inserted block leaves out — the block's, and its elements', options', rules' and
 * conditions' (ENG-7264) — exactly as `create_survey` does for a new survey. An inserted block is new
 * by construction, so nothing stored can be keyed by an id it lacks. An explicit id is still honoured:
 * it is the only way for a later op in the same request to anchor `position.after` on a block this
 * one inserts, or for a condition to name an element. An `update` gets only the structural ids
 * (logic, conditions, actions, validation rules) from the PATCH normalizer: see `generated-ids.ts`.
 *
 * Done here rather than in the Zod body so the schema stays a plain object: the MCP input schema
 * extends it with `surveyId`, and wrapping it in a preprocess pipe breaks `.extend()`. Idempotent: a
 * second pass over a filled block changes nothing.
 */
export function withGeneratedInsertIds(ops: TV3SurveyBlockOp[]): TV3SurveyBlockOp[] {
  return ops.map((op) => (op.op === "insert" ? { ...op, block: fillMissingBlockIds(op.block, "new") } : op));
}

type TEditableBlocksRead =
  | { ok: true; blocks: TV3PublicBlock[] }
  | { ok: false; rejection: Extract<TV3SurveyDocumentMutationInput, { ok: false }> };

/**
 * The stored blocks as the id-addressed endpoints need them, or the `stored_survey_invalid` that
 * explains why they cannot be used.
 *
 * Two stored-survey states defeat addressing by id, and both have to be refused *before* any op or
 * reorder is applied rather than left to document validation afterwards:
 *
 * - no v3 block list at all (a shape the serializer could not narrow);
 * - a block id that occurs more than once. `reorderSurveyBlocks` builds a `Map` by id, so a
 *   duplicate collapses and the survey comes back one block shorter — and because the *result* has
 *   unique ids, the validation that would have caught the duplicate never sees it. Silent loss of a
 *   block is the exact failure whole-array replacement has and these endpoints exist to prevent.
 *   `applySurveyBlockOperations` would instead act on whichever copy `findIndex` finds first, which
 *   is a guess. Nothing in the write path produces such a survey; the lenient draft-save path can.
 */
function readEditableBlocks(
  resource: ReturnType<typeof serializeV3SurveyResource>,
  verb: "edited" | "reordered"
): TEditableBlocksRead {
  const detail = `This survey's blocks cannot be ${verb} through the v3 API`;
  const name = verb === "edited" ? "blocks" : "order";

  const blocks = readPublicBlocks(resource);
  if (!blocks) {
    return {
      ok: false,
      rejection: {
        ok: false,
        code: "stored_survey_invalid",
        detail,
        invalidParams: [{ name, reason: "The stored survey does not expose a v3 block list." }],
      },
    };
  }

  const duplicate = findDuplicateBlockId(blocks);
  if (duplicate) {
    return {
      ok: false,
      rejection: {
        ok: false,
        code: "stored_survey_invalid",
        detail,
        invalidParams: [
          {
            name: `blocks.${duplicate.index}.id`,
            reason: `Block id '${duplicate.id}' occurs more than once in the stored survey, so blocks cannot be addressed by id; repair it in the editor`,
            code: "duplicate_identifier",
            identifier: duplicate.id,
            referenceType: "block",
            firstUsedAt: `blocks.${duplicate.firstIndex}.id`,
          },
        ],
      },
    };
  }

  return { ok: true, blocks };
}

export async function editV3SurveyBlocksResponse({
  body,
  ...params
}: TPatchV3SurveyParams): Promise<Response> {
  // The body schema bounds `ops` on length before parsing elements (see `lengthBoundedArray`), so an
  // oversized array is one issue here and one issue on the MCP tool that shares the schema.
  const parsed = ZV3EditSurveyBlocksBody.safeParse(body);
  if (!parsed.success) {
    return problemBadRequest(params.requestId, "Invalid request body", {
      instance: params.instance,
      invalid_params: formatV3ZodInvalidParams(parsed.error, "body"),
    });
  }

  const { ops, expectedUpdatedAt, unlockedOptionTexts } = parsed.data;

  return runV3SurveyDocumentMutation({
    ...params,
    body,
    operation: "blocks.edit",
    ...(expectedUpdatedAt ? { precondition: { expectedUpdatedAt: new Date(expectedUpdatedAt) } } : {}),
    buildInput: ({ getResource }) => {
      const current = readEditableBlocks(getResource(), "edited");
      if (!current.ok) {
        return current.rejection;
      }

      const result = applySurveyBlockOperations(current.blocks, withGeneratedInsertIds(ops));
      if (!result.ok) {
        return {
          ok: false,
          detail: "Block operations could not be applied",
          invalidParams: result.invalidParams,
          logFields: { ...result.summary, failedOpIndex: result.failedOpIndex },
        };
      }

      return {
        ok: true,
        input: { blocks: result.blocks, ...(unlockedOptionTexts ? { unlockedOptionTexts } : {}) },
        logFields: { ...result.summary, blockCount: result.blocks.length },
        remapInvalidParam: (param) => remapBlockInvalidParamPath(param, result.blockPathByIndex),
      };
    },
  });
}

export async function setV3SurveyBlockOrderResponse({
  body,
  ...params
}: TPatchV3SurveyParams): Promise<Response> {
  const parsed = ZV3SetSurveyBlockOrderBody.safeParse(body);
  if (!parsed.success) {
    return problemBadRequest(params.requestId, "Invalid request body", {
      instance: params.instance,
      invalid_params: formatV3ZodInvalidParams(parsed.error, "body"),
    });
  }

  const { order, expectedUpdatedAt } = parsed.data;

  return runV3SurveyDocumentMutation({
    ...params,
    body,
    operation: "blocks.reorder",
    ...(expectedUpdatedAt ? { precondition: { expectedUpdatedAt: new Date(expectedUpdatedAt) } } : {}),
    buildInput: ({ getResource }) => {
      const current = readEditableBlocks(getResource(), "reordered");
      if (!current.ok) {
        return current.rejection;
      }

      const result = reorderSurveyBlocks(current.blocks, order);
      if (!result.ok) {
        return {
          ok: false,
          detail: "Block order must list every block exactly once",
          invalidParams: result.invalidParams,
          logFields: { blockCount: current.blocks.length },
        };
      }

      if (result.unchanged) {
        return { ok: true, unchanged: true, logFields: { blockCount: result.blocks.length } };
      }

      return {
        ok: true,
        input: { blocks: result.blocks },
        logFields: { blockCount: result.blocks.length },
        // Validation sees the *reordered* array, so a `blocks.<i>` it reports names the block's new slot;
        // the caller knows blocks by the index GET showed them at.
        remapInvalidParam: (param) => remapBlockInvalidParamPath(param, result.blockPathByIndex),
      };
    },
  });
}

type TV3SurveyCreateValidationData = Extract<
  TValidateV3SurveyParams["body"],
  { operation: "create" }
>["data"];

/**
 * ENG-7508: what the create would still refuse after the v3 document checks pass — the survey
 * service's write schema (`ZSurveyCreateInput` + `surveyRefinement`), on the input the create builds.
 * The create runs this same check right before writing, so without it here a document with duplicate
 * choice labels came back valid from `validate_survey` and then answered 422 from the create.
 */
function withV3SurveyCreateInputIssues(
  preparation: TV3SurveyPrepareResult<TV3CreateSurveyBody>
): TV3SurveyPrepareResult<TV3CreateSurveyBody> {
  if (!preparation.ok) {
    return preparation;
  }

  const invalidParams = getV3SurveyCreateInputInvalidParamsForDocument(preparation.document);
  return invalidParams.length > 0 ? { ok: false, validation: { valid: false, invalidParams } } : preparation;
}

/**
 * The create branch of {@link validateV3Survey}: read access to the workspace the body names, when it
 * names one, the create's own preparation, and — from the prepared document — the write-schema check
 * the create runs on top of it. Writes nothing.
 */
async function validateV3SurveyCreatePayload(
  data: TV3SurveyCreateValidationData,
  {
    authentication,
    requestId,
    instance,
    onWorkspace,
  }: Pick<TValidateV3SurveyParams, "authentication" | "requestId" | "instance"> & {
    /** Called with the workspace the body names, before it is authorized, for the request's log. */
    onWorkspace: (workspaceId: string) => void;
  }
): Promise<Response> {
  const workspaceResult = createWorkspaceIdSchema.safeParse(data);
  if (workspaceResult.success) {
    onWorkspace(workspaceResult.data.workspaceId);
    const authResult = await requireV3WorkspaceAccess(
      authentication,
      workspaceResult.data.workspaceId,
      "read",
      requestId,
      instance
    );
    if (authResult instanceof Response) {
      return authResult;
    }
  }

  // ENG-6930: library fields linked by key are filled in first, as the create itself does — only in a
  // workspace the caller was just authorized for; without one the schema refuses the body.
  const resolved = workspaceResult.success
    ? await resolveV3EmbeddedFieldLibraryKeys(workspaceResult.data.workspaceId, data)
    : { ok: true as const, input: data };

  const preparation: TV3SurveyPrepareResult<TV3CreateSurveyBody> = resolved.ok
    ? prepareV3SurveyCreateInput(resolved.input)
    : { ok: false, validation: { valid: false, invalidParams: resolved.invalidParams } };

  return successResponse(
    serializeValidationResult(
      "create",
      withV3SurveyCreateInputIssues(preparation),
      previewPayloadCustomCss(data)
    ),
    {
      requestId,
      cache: "private, no-store",
    }
  );
}

/**
 * Dry-run validation of a create or patch payload. Neither branch writes: the create branch is a
 * pure function of the input, and the patch branch merges the payload into the loaded survey in
 * memory. Both are therefore gated at `read`, not `readWrite`.
 *
 * That level is load-bearing for the MCP `validate_survey` tool, which is registered `surveys:read`
 * (and annotated `readOnlyHint`). Requiring write here made a read-scoped agent 403 on a tool that
 * mutates nothing (ENG-2179). If this is ever raised back to `readWrite`, that tool's declared scope
 * has to move with it.
 */
export async function validateV3Survey({
  body,
  authentication,
  requestId,
  instance,
}: TValidateV3SurveyParams): Promise<Response> {
  let log = logger.withContext({
    requestId,
    ...(body.operation === "patch" ? { surveyId: body.surveyId } : {}),
  });

  try {
    const validationBody = body;
    if (isCustomCssValidationRequest(validationBody)) {
      const rateLimited = await applyV3CustomCssRateLimit({ authentication, requestId, instance });
      if (rateLimited) return rateLimited;
    }

    if (validationBody.operation === "customCss") {
      return await validateV3SurveyCustomCss({ body: validationBody, authentication, requestId, instance });
    }

    if (validationBody.operation === "create") {
      return await validateV3SurveyCreatePayload(validationBody.data, {
        authentication,
        requestId,
        instance,
        onWorkspace: (workspaceId) => {
          log = logger.withContext({ requestId, workspaceId });
        },
      });
    }

    const { survey, response, visibility } = await getAuthorizedV3Survey({
      surveyId: validationBody.surveyId,
      authentication,
      access: "read",
      requestId,
      instance,
    });

    if (response) {
      log.warn(
        { statusCode: response.status, surveyId: validationBody.surveyId },
        "Survey not found or not accessible"
      );
      return response;
    }

    log = logger.withContext({
      requestId,
      surveyId: validationBody.surveyId,
      workspaceId: survey.workspaceId,
    });

    const resolved = await resolveV3EmbeddedFieldLibraryKeys(
      survey.workspaceId,
      validationBody.data,
      survey.embeddedFields
    );

    return successResponse(
      serializeValidationResult(
        "patch",
        resolved.ok
          ? prepareV3SurveyPatchInput(survey, resolved.input, {
              reportedVisibility: serializeV3SurveyVisibilityFields(survey, visibility.ownerName, visibility),
              hasResponses:
                patchSendsBlocks(resolved.input) && (await hasResponsesLockingDateFormats(survey)),
            })
          : { ok: false, validation: { valid: false, invalidParams: resolved.invalidParams } },
        previewPayloadCustomCss(validationBody.data)
      ),
      {
        requestId,
        cache: "private, no-store",
      }
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "surveys.validate" });
  }
}

export async function validateV3SurveyFromRawInput({
  body,
  authentication,
  requestId,
  instance,
}: TRawValidateV3SurveyParams): Promise<Response> {
  const log = logger.withContext({ requestId });
  const parsedBody = ZV3SurveyValidationRequestBody.safeParse(body);

  if (!parsedBody.success) {
    const invalidParams = formatV3ZodInvalidParams(parsedBody.error, "body");
    log.warn({ statusCode: 400, invalidParams }, "Survey validation request failed");
    return problemBadRequest(requestId, "Invalid survey validation request", {
      invalid_params: invalidParams,
      instance,
    });
  }

  return await validateV3Survey({
    body: parsedBody.data,
    authentication,
    requestId,
    instance,
  });
}

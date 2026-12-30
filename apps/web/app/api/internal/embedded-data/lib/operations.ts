import "server-only";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { getV3AuthorizationActor, requireSessionWorkspaceAccess } from "@/app/api/v3/lib/auth";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import {
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemServiceUnavailable,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TTeamPermission } from "@/modules/ee/teams/workspace-teams/types/team";
import {
  createSharedEmbeddedData,
  deleteSharedEmbeddedData,
  getEmbeddedDataUsage,
  getEmbeddedDataWorkspaceId,
  getLocalEmbeddedDataById,
  getSharedEmbeddedData,
  getSharedEmbeddedDataById,
  getSharedEmbeddedDataWithUsage,
  getSurveyEmbeddedField,
  promoteEmbeddedDataToShared,
  updateSharedEmbeddedData,
} from "@/modules/embedded-data/lib/library";
import { bulkCreateSharedEmbeddedData } from "@/modules/embedded-data/lib/library-bulk-create";
import { EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS } from "@/modules/embedded-data/limits";
import {
  EmbeddedDataInUseError,
  EmbeddedDataKeyConflictError,
  EmbeddedDataLibraryFullError,
  type TResolveVisibleSurveyWhere,
} from "@/modules/embedded-data/types";
import type {
  TEmbeddedDataBulkCreateBody,
  TEmbeddedDataCreateBody,
  TEmbeddedDataPromoteBody,
  TEmbeddedDataUpdateBody,
} from "../schemas";
import {
  type TEmbeddedDataConflictDetails,
  type TEmbeddedDataListItemResource,
  serializeEmbeddedData,
  serializeEmbeddedDataBulkCreate,
  serializeEmbeddedDataListItem,
  serializeEmbeddedDataWithUsage,
} from "../serializers";

/**
 * The shared Embedded Data library, for the manager page, the survey editor and the MCP tools
 * (`modules/mcp/tools/embedded-data.ts`). The MCP tools' inputs and results are a published contract even
 * though the HTTP routes are internal, so a change to what an operation answers changes those tools too.
 *
 * Thin on purpose: every invariant lives in the library service, and these operations only add what a
 * service call cannot do for itself — authorize the caller against the right workspace, bound the write
 * rate, record what happened, and turn the service's refusals into HTTP answers. Embedded Data is core,
 * so there is no entitlement gate.
 */

export const EMBEDDED_DATA_BASE_PATH = "/api/internal/embedded-data";

const authorizeWorkspace = (context: TRequestContext, workspaceId: string, permission: TTeamPermission) =>
  requireSessionWorkspaceAccess(
    context.authentication,
    workspaceId,
    permission,
    context.requestId,
    context.instance
  );

type TFieldAccess = {
  workspaceId: string;
  resolveVisibleSurveyWhere: TResolveVisibleSurveyWhere;
};

/**
 * Authorize against the workspace that owns a field, read off the row: single-field routes take a globally
 * unique id and never a workspace, so the scope cannot be supplied by the caller.
 *
 * A missing row gets the same 403, byte for byte, as a row in a workspace the caller can't reach, so the
 * route can't be used to walk ids. A write names its target in the audit entry before the check, so a
 * refused probe still says which field and organization it aimed at.
 */
async function authorizeField(
  context: TRequestContext,
  id: string,
  permission: TTeamPermission
): Promise<Response | TFieldAccess> {
  const workspaceId = await getEmbeddedDataWorkspaceId(id);
  if (!workspaceId) {
    return problemForbidden(
      context.requestId,
      "You are not authorized to access this resource",
      context.instance
    );
  }
  if (context.auditLog) {
    context.auditLog.targetId = id;
    context.auditLog.organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  }
  const access = await authorizeWorkspace(context, workspaceId, permission);
  if (access instanceof Response) return access;
  // A session passed the check above, so the actor is that session's user.
  const userId = getV3AuthorizationActor(context.authentication)?.id ?? "";
  return {
    workspaceId,
    // The caller's survey visibility, resolved only on the paths that name surveys (ENG-6811).
    resolveVisibleSurveyWhere: () => getUserVisibleSurveyWhere(userId, access.organizationId),
  };
}

/**
 * Run a library write and answer its refusals. The two an author has to act on are 409s carrying what
 * they collided with in `details` (see `TEmbeddedDataConflictDetails`), and record no audit event:
 * nothing was written. The service's other messages are written for the author and pass through.
 */
async function runWrite<TResult extends object>(
  context: TRequestContext,
  write: () => Promise<TResult>,
  /** The input a full library's refusal names. */
  limitParam: "key" | "fields" = "key"
): Promise<Response | TResult> {
  const { requestId, instance, auditLog } = context;
  const conflict = (detail: string, details: TEmbeddedDataConflictDetails) => {
    skipV3AuditLog(auditLog);
    return problemConflict(requestId, detail, instance, { details });
  };

  try {
    return await write();
  } catch (error) {
    // Before `InvalidInputError` and `OperationNotAllowedError`: each subclasses one of them.
    if (error instanceof EmbeddedDataKeyConflictError) {
      return conflict(error.message, { reason: "key_conflict", existingId: error.existingId });
    }
    if (error instanceof EmbeddedDataInUseError) {
      return conflict(error.message, { reason: "in_use", usage: error.usage });
    }
    if (error instanceof EmbeddedDataLibraryFullError) {
      return problemUnprocessableContent(requestId, error.message, {
        invalid_params: [{ name: limitParam, reason: error.message, code: "limit_exceeded" }],
        instance,
      });
    }
    if (error instanceof InvalidInputError) {
      return problemBadRequest(requestId, error.message, { instance });
    }
    // The id names a row of the other kind (a survey's own field where a library one is needed, or the
    // reverse), or the row went away after the access check: answered like an id that doesn't exist.
    if (error instanceof ResourceNotFoundError) return problemForbidden(requestId, undefined, instance);
    // The library's only other refusal: writes wait while an online upgrade is in progress.
    if (error instanceof OperationNotAllowedError) {
      return problemServiceUnavailable(requestId, error.message, instance);
    }
    throw error;
  }
}

/** The workspace's library, each row with the number of surveys linking it. */
export async function listEmbeddedDataForWorkspace(
  workspaceId: string
): Promise<TEmbeddedDataListItemResource[]> {
  return (await getSharedEmbeddedData(workspaceId)).map(serializeEmbeddedDataListItem);
}

/** `GET /api/internal/embedded-data?workspaceId=`: the library, for anyone who can read the workspace. */
export async function listEmbeddedDataOperation({
  workspaceId,
  ...context
}: TRequestContext & { workspaceId: string }): Promise<Response> {
  const access = await authorizeWorkspace(context, workspaceId, "read");
  if (access instanceof Response) return access;
  return successResponse(await listEmbeddedDataForWorkspace(access.workspaceId), {
    requestId: context.requestId,
  });
}

/**
 * The library with each field's usage, for `list_embedded_data_fields`: the app reads the list and one
 * field's usage apart, an agent would need a call per field. Surveys the caller may not see are counted,
 * never named (ENG-6811).
 */
export async function listEmbeddedDataWithUsageOperation({
  workspaceId,
  ...context
}: TRequestContext & { workspaceId: string }): Promise<Response> {
  const access = await authorizeWorkspace(context, workspaceId, "read");
  if (access instanceof Response) return access;
  const userId = getV3AuthorizationActor(context.authentication)?.id ?? "";
  const visibleSurveyWhere = await getUserVisibleSurveyWhere(userId, access.organizationId);
  const fields = await getSharedEmbeddedDataWithUsage(access.workspaceId, visibleSurveyWhere);
  return successResponse(fields.map(serializeEmbeddedDataWithUsage), { requestId: context.requestId });
}

/** `POST /api/internal/embedded-data?workspaceId=`: add a field to the library. */
export async function createEmbeddedDataOperation({
  workspaceId,
  body,
  ...context
}: TRequestContext & { workspaceId: string; body: TEmbeddedDataCreateBody }): Promise<Response> {
  // Authorized before anything is read about the workspace: an unauthorized caller learns nothing.
  const access = await authorizeWorkspace(context, workspaceId, "readWrite");
  if (access instanceof Response) return access;
  const limited = await applyRateLimitOrRespond(
    rateLimitConfigs.actions.stateMutation,
    access.workspaceId,
    context
  );
  if (limited) return limited;
  if (context.auditLog) context.auditLog.organizationId = access.organizationId;

  const result = await runWrite(context, () => createSharedEmbeddedData(access.workspaceId, body));
  if (result instanceof Response) return result;

  if (context.auditLog) {
    context.auditLog.targetId = result.id;
    context.auditLog.newObject = result;
  }
  return createdResponse(serializeEmbeddedData(result), {
    requestId: context.requestId,
    location: `${EMBEDDED_DATA_BASE_PATH}/${result.id}`,
  });
}

/**
 * Add several fields to the library in one call, for `create_embedded_data_fields`. A request with any
 * invalid field is a 422 naming every one, and writes nothing. A key the library already has is reported on
 * its row and never overwritten, so the call can be repeated. Charged to the write budget and audited once,
 * with the fields it created; a call that created none records no event.
 */
export async function bulkCreateEmbeddedDataOperation({
  workspaceId,
  body,
  ...context
}: TRequestContext & { workspaceId: string; body: TEmbeddedDataBulkCreateBody }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const access = await authorizeWorkspace(context, workspaceId, "readWrite");
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;
  const limited = await applyRateLimitOrRespond(
    rateLimitConfigs.actions.stateMutation,
    access.workspaceId,
    context
  );
  if (limited) return limited;

  if (body.fields.length > EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS) {
    return problemUnprocessableContent(requestId, "Too many fields in one request", {
      invalid_params: [
        {
          name: "fields",
          reason: `At most ${EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS} fields; send the rest in another request`,
          code: "limit_exceeded",
        },
      ],
      instance,
    });
  }

  const result = await runWrite(
    context,
    () => bulkCreateSharedEmbeddedData(access.workspaceId, body.fields),
    "fields"
  );
  if (result instanceof Response) return result;
  if (!result.ok) {
    return problemUnprocessableContent(requestId, "Some fields are invalid; nothing was created", {
      invalid_params: result.issues.map(({ index, field, message, code }) => ({
        name: `fields.${index}.${field}`,
        reason: message,
        ...(code ? { code } : {}),
      })),
      instance,
    });
  }

  const created = result.rows.filter(({ status }) => status === "created").map(({ field }) => field);
  if (created.length === 0) {
    skipV3AuditLog(auditLog);
  } else if (auditLog) {
    if (created.length === 1) auditLog.targetId = created[0].id;
    auditLog.newObject = { workspaceId: access.workspaceId, fields: created };
  }
  return successResponse(serializeEmbeddedDataBulkCreate(result.rows), {
    requestId,
    status: created.length > 0 ? 201 : 200,
  });
}

/**
 * `GET /api/internal/embedded-data/{id}/usage`: the surveys linking a field, for the "used in" popover. The
 * ones the caller may not see are counted, never named (ENG-6811).
 */
export async function getEmbeddedDataUsageOperation({
  embeddedDataId,
  ...context
}: TRequestContext & { embeddedDataId: string }): Promise<Response> {
  const access = await authorizeField(context, embeddedDataId, "read");
  if (access instanceof Response) return access;
  const visibleSurveyWhere = await access.resolveVisibleSurveyWhere();
  return successResponse(await getEmbeddedDataUsage(embeddedDataId, access.workspaceId, visibleSurveyWhere), {
    requestId: context.requestId,
  });
}

/** `PATCH /api/internal/embedded-data/{id}`: change a library field, for every survey linking it. */
export async function updateEmbeddedDataOperation({
  embeddedDataId,
  body,
  ...context
}: TRequestContext & { embeddedDataId: string; body: TEmbeddedDataUpdateBody }): Promise<Response> {
  const access = await authorizeField(context, embeddedDataId, "readWrite");
  if (access instanceof Response) return access;
  const limited = await applyRateLimitOrRespond(
    rateLimitConfigs.actions.stateMutation,
    access.workspaceId,
    context
  );
  if (limited) return limited;

  const { acknowledgeExistingResponses, ...patch } = body;
  const before = await getSharedEmbeddedDataById(embeddedDataId, access.workspaceId);
  const result = await runWrite(context, () =>
    updateSharedEmbeddedData(embeddedDataId, access.workspaceId, patch, {
      resolveVisibleSurveyWhere: access.resolveVisibleSurveyWhere,
      acknowledgeExistingResponses,
    })
  );
  if (result instanceof Response) return result;

  if (context.auditLog) {
    context.auditLog.oldObject = before;
    context.auditLog.newObject = result;
  }
  return successResponse(serializeEmbeddedData(result), { requestId: context.requestId });
}

/** `DELETE /api/internal/embedded-data/{id}`: remove a library field no survey links. */
export async function deleteEmbeddedDataOperation({
  embeddedDataId,
  ...context
}: TRequestContext & { embeddedDataId: string }): Promise<Response> {
  const access = await authorizeField(context, embeddedDataId, "readWrite");
  if (access instanceof Response) return access;
  const limited = await applyRateLimitOrRespond(
    rateLimitConfigs.actions.stateMutation,
    access.workspaceId,
    context
  );
  if (limited) return limited;

  const result = await runWrite(context, () =>
    deleteSharedEmbeddedData(embeddedDataId, access.workspaceId, access.resolveVisibleSurveyWhere)
  );
  if (result instanceof Response) return result;

  // A delete has no "after", so the removed row is the whole record of what happened.
  if (context.auditLog) context.auditLog.oldObject = result;
  return noContentResponse({ requestId: context.requestId });
}

/**
 * `POST /api/internal/embedded-data/{id}/promotion`: file a survey's local field in the library. The
 * survey keeps its link to the row, which is shared from then on. Audited as an update: it edits the
 * ownership columns of a row that already exists.
 */
export async function promoteEmbeddedDataOperation({
  embeddedDataId,
  body,
  ...context
}: TRequestContext & { embeddedDataId: string; body: TEmbeddedDataPromoteBody }): Promise<Response> {
  const access = await authorizeField(context, embeddedDataId, "readWrite");
  if (access instanceof Response) return access;
  return promoteField(context, embeddedDataId, access.workspaceId, body);
}

/** The promote itself, once the caller is authorized: charged, audited and answered the same either way in. */
async function promoteField(
  context: TRequestContext,
  embeddedDataId: string,
  workspaceId: string,
  body: TEmbeddedDataPromoteBody
): Promise<Response> {
  const limited = await applyRateLimitOrRespond(rateLimitConfigs.actions.stateMutation, workspaceId, context);
  if (limited) return limited;

  // Read before the write, and local-scoped: once promote lands the row is shared, so this is the last
  // moment the "before" side exists to be read at all.
  const before = await getLocalEmbeddedDataById(embeddedDataId, workspaceId);
  const result = await runWrite(context, () =>
    promoteEmbeddedDataToShared(embeddedDataId, workspaceId, body)
  );
  if (result instanceof Response) return result;

  if (context.auditLog) {
    context.auditLog.oldObject = before;
    context.auditLog.newObject = result;
  }
  return successResponse(serializeEmbeddedData(result), { requestId: context.requestId });
}

/**
 * Promote the field a survey keeps under a storage key, for `promote_survey_embedded_field`: a survey read
 * gives an agent storage keys, never row ids. Needs write on the survey as well as on its workspace, since
 * the field stops being the survey's own. An unknown survey and one the caller may not change get the same
 * 403.
 */
export async function promoteSurveyEmbeddedFieldOperation({
  surveyId,
  storageKey,
  body,
  ...context
}: TRequestContext & {
  surveyId: string;
  storageKey: string;
  body: TEmbeddedDataPromoteBody;
}): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  // Before the check, so a refused probe still says what it aimed at; a promote that lands replaces it.
  if (auditLog) auditLog.newObject = { surveyId, storageKey };
  const surveyAccess = await requireSurveyActionAccess({ ...context, surveyId, action: "survey.write" });
  if (surveyAccess instanceof Response) return surveyAccess;
  const survey = await getSurveyEmbeddedField(surveyId, storageKey);
  if (!survey) return problemForbidden(requestId, undefined, instance);
  const access = await authorizeWorkspace(context, survey.workspaceId, "readWrite");
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  const { field } = survey;
  if (!field) {
    return problemUnprocessableContent(requestId, "The survey has no Embedded Data field under this key", {
      invalid_params: [
        {
          name: "storageKey",
          reason: "Not the storageKey of one of the survey's embeddedFields",
          code: "dangling_reference",
        },
      ],
      instance,
    });
  }
  if (auditLog) auditLog.targetId = field.id;
  if (field.libraryKey !== null) {
    skipV3AuditLog(auditLog);
    return problemConflict(requestId, "This field is already in the workspace's library", instance, {
      details: { reason: "already_shared", existingId: field.id, key: field.libraryKey },
    });
  }
  return promoteField(context, field.id, access.workspaceId, body);
}

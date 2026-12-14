import "server-only";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import {
  problemBadRequest,
  problemForbidden,
  problemInternalError,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveV3ResponsesActorContext } from "@/app/api/v3/responses/lib/visibility";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { getTag, getTagInWorkspace, getTagsByWorkspaceId } from "@/lib/tag/service";
import { getTagsOnResponsesCount } from "@/lib/tagOnResponse/service";
import { deleteTag, mergeTags, updateTagName } from "@/modules/workspaces/settings/lib/tag";
import { serializeCountedTag } from "../serializers";

type TBaseParams = {
  authentication: TV3Authentication;
  requestId: string;
  instance?: string;
};

/**
 * Every mutation resolves the workspace from the tag itself rather than trusting a client-supplied
 * `workspaceId`. That keeps the scope unforgeable: a caller cannot pair someone else's tag id with a
 * workspace they happen to have access to. It also reproduces what the server actions did via
 * `getWorkspaceIdFromTagId`, so the authorization matrix is unchanged — organization owners and managers,
 * or a workspace team member with `readWrite`.
 *
 * An unknown tag answers 403, not 404, matching `/api/v3/surveys/{surveyId}` and
 * `/api/v3/workflows/{workflowId}`: a 404 here would let any signed-in user probe tag ids across the
 * whole instance and learn which exist.
 */
async function authorizeTagMutation(
  tagId: string,
  { authentication, requestId, instance }: TBaseParams
): Promise<Response | { tag: NonNullable<Awaited<ReturnType<typeof getTag>>>; organizationId: string }> {
  const tag = await getTag(tagId);
  if (!tag) {
    return problemForbidden(requestId, "You are not authorized to access this resource", instance);
  }

  const access = await requireV3WorkspaceAccess(
    authentication,
    tag.workspaceId,
    "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  return { tag, organizationId: access.organizationId };
}

/** A tag's count only covers responses the caller may read (ENG-3282). */
const getVisibleTagCounts = async (
  authentication: TV3Authentication,
  workspaceId: string,
  organizationId: string
) =>
  getTagsOnResponsesCount(
    workspaceId,
    buildVisibleSurveyWhere(await resolveV3ResponsesActorContext(authentication, organizationId))
  );

export async function listTagsOperation(params: TBaseParams & { workspaceId: string }): Promise<Response> {
  const { authentication, workspaceId, requestId, instance } = params;

  const access = await requireV3WorkspaceAccess(authentication, workspaceId, "read", requestId, instance);
  if (access instanceof Response) return access;

  const [tags, counts] = await Promise.all([
    getTagsByWorkspaceId(access.workspaceId),
    getVisibleTagCounts(authentication, access.workspaceId, access.organizationId),
  ]);

  const countByTagId = new Map(counts.map((entry) => [entry.tagId, entry.count]));

  return successResponse(
    tags.map((tag) => serializeCountedTag(tag, countByTagId.get(tag.id) ?? 0)),
    { requestId }
  );
}

export async function renameTagOperation(
  params: TBaseParams & { tagId: string; name: string; auditLog?: TV3AuditLog }
): Promise<Response> {
  const { tagId, name, auditLog, requestId, instance } = params;

  const authorized = await authorizeTagMutation(tagId, params);
  if (authorized instanceof Response) return authorized;

  if (auditLog) {
    auditLog.organizationId = authorized.organizationId;
    auditLog.targetId = tagId;
    auditLog.oldObject = authorized.tag;
  }

  const result = await updateTagName(tagId, name);
  if (!result.ok) {
    // A duplicate name is the caller's problem, not a server fault: the component surfaces it inline.
    return problemUnprocessableContent(requestId, "Unable to update tag", {
      instance,
      invalid_params: [{ name: "name", reason: result.error.code ?? "invalid" }],
    });
  }

  if (auditLog) auditLog.newObject = result.data;

  // `count` is part of every tag the settings page shows, so a rename cannot answer 0 for a tag that is in
  // use — that would be false data, not merely an omission. A rename does not change the count, so this
  // reads the current one. `getTagsOnResponsesCount` is workspace-wide and `reactCache`d, the same call
  // the list route makes.
  const counts = await getVisibleTagCounts(
    params.authentication,
    authorized.tag.workspaceId,
    authorized.organizationId
  );
  const count = counts.find((entry) => entry.tagId === tagId)?.count ?? 0;

  return successResponse(serializeCountedTag(result.data, count), { requestId });
}

export async function deleteTagOperation(
  params: TBaseParams & { tagId: string; auditLog?: TV3AuditLog }
): Promise<Response> {
  const { tagId, auditLog, requestId, instance } = params;

  const authorized = await authorizeTagMutation(tagId, params);
  if (authorized instanceof Response) return authorized;

  if (auditLog) {
    auditLog.organizationId = authorized.organizationId;
    auditLog.targetId = tagId;
  }

  const result = await deleteTag(tagId);
  if (!result.ok) {
    return problemInternalError(requestId, "Unable to delete tag", instance);
  }

  if (auditLog) auditLog.oldObject = result.data;

  return successResponse({ id: tagId }, { requestId });
}

export async function mergeTagsOperation(
  params: TBaseParams & { tagId: string; newTagId: string; auditLog?: TV3AuditLog }
): Promise<Response> {
  const { tagId, newTagId, auditLog, requestId, instance } = params;

  const authorized = await authorizeTagMutation(tagId, params);
  if (authorized instanceof Response) return authorized;

  // Merging a tag into itself is a malformed request, not a server fault. `mergeTags` does reject it
  // with `MERGE_SAME_TAG`, but every service failure below maps to 500, so without this check the
  // caller would get a 500 for their own bad input. 400 is what the OpenAPI document already promises.
  if (tagId === newTagId) {
    return problemBadRequest(requestId, "A tag cannot be merged into itself", {
      instance,
      invalid_params: [{ name: "newTagId", reason: "must differ from the tag being merged away" }],
    });
  }

  // Both tags must live in the same workspace, or merging would move responses across a tenant
  // boundary. The target is looked up only inside the source's workspace, so one in another workspace
  // gets the same answer as an id that names no tag, and can't be probed for (ENG-2858).
  const target = await getTagInWorkspace(newTagId, authorized.tag.workspaceId);
  if (!target) {
    return problemForbidden(requestId, "You are not authorized to access this resource", instance);
  }

  if (auditLog) {
    auditLog.organizationId = authorized.organizationId;
    auditLog.targetId = `${tagId}-${newTagId}`;
    auditLog.oldObject = authorized.tag;
  }

  const result = await mergeTags(tagId, newTagId);
  if (!result.ok) {
    return problemInternalError(requestId, "Unable to merge tags", instance);
  }

  if (auditLog) auditLog.newObject = result.data;

  return successResponse({ id: newTagId }, { requestId });
}

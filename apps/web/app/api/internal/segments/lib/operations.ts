import "server-only";
import { isDeepStrictEqual } from "node:util";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { type TBaseFilters, type TSegment, type TSegmentUpdateInput } from "@formbricks/types/segment";
import { forbidOnRefusal, refusalResponse } from "@/app/api/internal/lib/refusal";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { type TWorkspaceAction, requireWorkspaceActionAccess } from "@/app/api/internal/lib/workspace-access";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import {
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { can } from "@/lib/authorization";
import { capturePostHogEvent } from "@/lib/posthog";
import { loadNewSegmentInSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere, resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  getOrganizationIdFromSurveyId,
  getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromSurveyId,
} from "@/lib/utils/helper";
import { retryOnDeadlock } from "@/lib/utils/prisma-deadlock";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getDistinctAttributeValues } from "@/modules/ee/contacts/lib/contact-attributes";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  ContactDirectoryMissingError,
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  assertCanTargetWithSegment,
  checkAdvancedTargetingPermission,
} from "@/modules/ee/contacts/segments/lib/access";
import {
  assertNoAddedPrivateSegmentReferences,
  assertNoAddedRestrictedSurveyReferences,
  assertSegmentSurveyFiltersVisible,
  checkForRecursiveSegmentFilter,
  isPrivateSegmentOfHiddenSurvey,
  lockSegmentForFilterEdit,
  restoreHiddenSegmentSurveyIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentRuleRefusedError,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE,
  assertNewSegmentFilters,
  hasUnwritableTargetedSurveys,
  prepareEditedSegmentFilters,
} from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import {
  type TSegmentUpdateOptions,
  type TSegmentWithDirectory,
  cloneSegment,
  createSegment,
  deleteSegment,
  getOtherWorkspaceSurveyIds,
  getPrivateSegmentFilters,
  getSegmentInWorkspace,
  getSurveyIdsTargetedThroughNesting,
  getSurveyRefsForWorkspace,
  getSurveyWorkspaceIdMap,
  getVisibleFilterSurveyIds,
  redactSegmentsForViewer,
  resetSegmentInSurvey,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import type { TSegmentCreateBody, TSegmentUpdateBody } from "../schemas";
import {
  type TSegmentFilterSurveysResource,
  type TSegmentResource,
  type TSurveySegmentResource,
  serializeSegment,
} from "../serializers";

/**
 * Segments, for the segments page and the survey editor's targeting card, with the checks of the server
 * actions they replace, in their order: write (or read) access to the workspace, the workspace's
 * state-mutation budget for a write, then the advanced-targeting licence (403 with its reason). A survey a
 * write targets — every survey a stored segment is connected to, or reaches through a segment that nests
 * it, included (ENG-7269) — also needs `survey.write` (ENG-3282), and every survey the segment's filters
 * read must be visible to the caller (ENG-6870). The services' refusals answer 422 with their reason (filters that read a
 * survey the caller can't see, a survey from another workspace, a recursive filter), and a segment or
 * survey that is gone the uniform 403.
 *
 * A segment belongs to its contact directory and every workspace on it may use it (decision 24): a shared
 * one, or a private one of the workspace's own surveys. So the workspace always comes from the request (the
 * page's, or the survey's), never from the segment, whose own `workspaceId` only records where it was made.
 * A segment the workspace can't use answers the uniform 403, the same as one that doesn't exist.
 */

const SAME_WORKSPACE_MESSAGE = "Survey and segment are not in the same workspace";

/** A service's refusal as its 403 or 422 (see `refusalResponse`); any other error is rethrown. */
export const SEGMENT_TITLE_TAKEN = "A segment with this title already exists in this contact directory.";

/**
 * Whether a failed create or rename lost to the directory's unique title, which the service refuses with
 * its own message. A conflict with existing state, so a 409 rather than the 422 of other invalid input.
 */
const isSegmentTitleTaken = (error: unknown): boolean =>
  error instanceof InvalidInputError && error.message === SEGMENT_TITLE_TAKEN_ERROR_MESSAGE;

const segmentTitleTaken = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, SEGMENT_TITLE_TAKEN, instance);

const refusalOrThrow = (error: unknown, { requestId, instance }: TRequestContext): Response => {
  // A workspace with no contact directory has no segments: 403 with the reason, as the caller was authorized.
  if (error instanceof ContactDirectoryMissingError)
    return problemForbidden(requestId, error.message, instance);
  // ENG-7539: a filter rule the app refuses (a new Restricted survey, or a locked rule changed) is a bad
  // request, answered with its reason.
  if (error instanceof SegmentRuleRefusedError) {
    return problemBadRequest(requestId, error.message, {
      instance,
      invalid_params: [{ name: "filters", reason: error.message }],
    });
  }
  const refused = refusalResponse(error, requestId, instance);
  if (refused) return refused;
  throw error;
};

/**
 * The segment as the caller's workspace may see it: a shared segment can target surveys of every workspace on
 * its directory, and the ids of another workspace's surveys never leave the server.
 */
const scopeSegmentToWorkspace = async (
  segment: TSegment,
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<TSegment> => {
  if (segment.surveys.length === 0) return segment;
  // ENG-7539: and only the surveys the caller may see, as the Segments page list reads them
  // (`selectSegmentForWorkspaces`): a Restricted survey's id never reaches a viewer who can't see it.
  const visibleSurveyIds = await getVisibleFilterSurveyIds(segment.surveys, {
    workspaceIds: [workspaceId],
    directoryId: null,
    visibleSurveyWhere,
  });
  return { ...segment, surveys: segment.surveys.filter((surveyId) => visibleSurveyIds.has(surveyId)) };
};

/**
 * ENG-7539: a segment as a read or write answers it to the caller acting from `workspaceId`: its surveys
 * scoped to that workspace and to those the caller may see (`scopeSegmentToWorkspace`), and its filters
 * naming only the surveys the caller sees, a rule that lost some saying how many
 * (`redactSegmentsForViewer`). The stored tree keeps them; an edit restores them.
 */
const serializeSegmentForViewer = async (
  segment: TSegment,
  { userId, organizationId, workspaceId }: { userId: string; organizationId: string; workspaceId: string }
): Promise<TSegmentResource> => {
  const visibleSurveyWhere = await getUserVisibleSurveyWhere(userId, organizationId);
  const scoped = await scopeSegmentToWorkspace(segment, workspaceId, visibleSurveyWhere);
  const [redacted] = await redactSegmentsForViewer([scoped], { workspaceId, visibleSurveyWhere });
  return serializeSegment(redacted);
};

/** ENG-7539: the survey a create may name even when Restricted: a private segment's own survey. */
const ownSurveyIdsOfCreate = (body: TSegmentCreateBody): string[] =>
  body.isPrivate && body.surveyId ? [body.surveyId] : [];

/**
 * ENG-7539: a private create's filters as stored. With no stored private segment, or for a caller who sees
 * every survey, they are stored as sent; otherwise the stored tree's hidden survey ids are restored
 * (`restoreHiddenSegmentSurveyIds`, which refuses a changed locked rule).
 */
const restoreHiddenOnPrivateUpsert = async (
  filters: TBaseFilters,
  storedFilters: TBaseFilters | undefined,
  { workspaceId, visibleSurveyWhere }: { workspaceId: string; visibleSurveyWhere: Prisma.SurveyWhereInput }
): Promise<TBaseFilters> =>
  storedFilters && Object.keys(visibleSurveyWhere).length > 0
    ? restoreHiddenSegmentSurveyIds(filters, storedFilters, workspaceId, visibleSurveyWhere)
    : filters;

/**
 * `prepareEditedSegmentFilters` for the app's edit, which then refuses a new reference to a Restricted
 * survey (ENG-7539): after the edit's own checks, so an id that is no survey of the segment's scope gets
 * their answer whatever it names. A survey's private segment may name its own survey, judged by the
 * privacy the edit leaves it with: a segment the same edit makes shared gets no exemption.
 */
const prepareAppEditedSegmentFilters = async (
  filters: TBaseFilters,
  oldObject: TSegmentWithDirectory,
  isPrivate: boolean,
  options: Parameters<typeof prepareEditedSegmentFilters>[2] & { workspaceId: string }
): Promise<TBaseFilters> => {
  const { workspaceId, ...prepareOptions } = options;
  const prepared = await prepareEditedSegmentFilters(filters, oldObject, prepareOptions);
  await assertNoAddedRestrictedSurveyReferences(prepared, oldObject.filters, {
    ownSurveyIds: isPrivate ? oldObject.surveys : [],
    workspaceIds: [workspaceId],
    directoryId: oldObject.directoryId,
  });
  return prepared;
};

/**
 * ENG-7539: a private segment made shared ("Save as new segment") names its surveys anew, so its whole tree
 * may name no Restricted survey: the exemption for its own survey ends with its privacy, and the edit's
 * own check (`prepareAppEditedSegmentFilters`) judges only the references it adds. Returns whether the
 * update makes the segment shared, so its write is guarded on the filters this checked.
 */
const assertSharedSegmentNamesNoRestrictedSurvey = async (
  oldObject: TSegmentWithDirectory,
  data: TSegmentUpdateInput,
  workspaceId: string
): Promise<boolean> => {
  if (!oldObject.isPrivate || data.isPrivate !== false) return false;
  await assertNoAddedRestrictedSurveyReferences(data.filters ?? oldObject.filters, [], {
    workspaceIds: [workspaceId],
    directoryId: oldObject.directoryId,
  });
  return true;
};

/**
 * The guards an update's write lands under. A filter change, or any write that (re)connects surveys, was
 * checked against `oldObject.filters`: the write lands only while they are still stored. A survey sent again
 * from the read can have been disconnected, and the filters changed, since; reconnecting it then would skip
 * the visibility check. Making the segment shared was checked against them too. A filter change's
 * Restricted check was judged by the stored privacy (ENG-7539: a private segment may name its own survey),
 * so it lands only while that privacy is still stored: a segment made shared meanwhile refuses it (409)
 * rather than take the reference.
 */
const getUpdateWriteGuards = (
  oldObject: TSegmentWithDirectory,
  data: TSegmentUpdateInput,
  {
    connectedSurveyIds,
    reconnectsSurveys,
    becomesShared,
  }: { connectedSurveyIds: string[]; reconnectsSurveys: boolean; becomesShared: boolean }
): TSegmentUpdateOptions & { connectedSurveyIds: string[] } => ({
  connectedSurveyIds,
  ...((Boolean(data.filters) || reconnectsSurveys || becomesShared) && {
    expectedFilters: oldObject.filters,
  }),
  ...(data.filters && { expectedIsPrivate: oldObject.isPrivate }),
});

/**
 * An update's refusal: a title another segment holds, or connected surveys that changed since the caller was
 * authorized (ENG-7269), are conflicts (409); any other refusal is the service's 403 or 422.
 */
const updateRefusalOrThrow = (error: unknown, context: TRequestContext): Response => {
  if (isSegmentTitleTaken(error)) return segmentTitleTaken(context);
  if (error instanceof SegmentSurveysChangedError) {
    return problemConflict(context.requestId, error.message, context.instance);
  }
  return refusalOrThrow(error, context);
};

/**
 * Authorize `action` on the workspace, charge its state-mutation budget for a write, then check the
 * advanced-targeting licence ("Advanced targeting is not allowed for this organization", or the uniform 403
 * for an organization that is gone).
 */
async function requireSegmentAccess(
  context: TRequestContext,
  {
    workspaceId,
    organizationId,
    action,
  }: { workspaceId: string; organizationId: string; action: TWorkspaceAction }
): Promise<Response | { userId: string }> {
  const { authentication, requestId, instance } = context;
  const access = await requireWorkspaceActionAccess({
    authentication,
    workspaceId,
    action,
    requestId,
    instance,
  });
  if (access instanceof Response) return access;

  if (action === "workspace.write") {
    const limited = await applyRateLimitOrRespond(rateLimitConfigs.actions.stateMutation, workspaceId, {
      requestId,
      instance,
    });
    if (limited) return limited;
  }

  const notLicensed = await forbidOnRefusal(
    () => checkAdvancedTargetingPermission(organizationId),
    requestId,
    instance
  );
  if (notLicensed) return notLicensed;

  return { userId: access.userId };
}

/** `survey.write` on one survey a segment write targets (ENG-3282): the uniform 403 without it. */
const requireSurveyWrite = async (
  userId: string,
  surveyId: string,
  { requestId, instance }: TRequestContext
) =>
  (await can({ type: "user", id: userId }, "survey.write", { type: "survey", id: surveyId }))
    ? null
    : problemForbidden(requestId, undefined, instance);

/** The caller's survey-visibility clause (`getUserVisibleSurveyWhere`). */
type TVisibleSurveyWhere = Awaited<ReturnType<typeof getUserVisibleSurveyWhere>>;

/**
 * ENG-7269: `survey.write` on every survey of the caller's workspace a segment write targets, the ones it is
 * already connected to included — its stored filters are their targeting (`hasUnwritableTargetedSurveys`,
 * the rule the v3 segment writes share). The refusal names no survey.
 */
const requireTargetSurveyWrite = async (
  surveyIds: ReadonlyArray<string>,
  workspaceId: string,
  visibleSurveyWhere: TVisibleSurveyWhere,
  { requestId, instance }: TRequestContext
): Promise<Response | null> =>
  (await hasUnwritableTargetedSurveys(surveyIds, { workspaceScope: workspaceId, visibleSurveyWhere }))
    ? problemForbidden(requestId, TARGETS_UNWRITABLE_SURVEYS_MESSAGE, instance)
    : null;

/**
 * ENG-7756: the stored tree a private create is checked and written against, or `undefined` when there is
 * none to use: a shared create is a new row, a workspace with no directory may follow it into one (so its
 * tree is checked as new, against the guard's no-directory case, which counts every directory of the
 * organization), and a survey with no private row of its own has nothing to condition the write on.
 * The create that gets it is pinned to this directory (`expectedDirectoryId`), so it is the row written.
 */
const privateCreateBaseline = async (
  body: TSegmentCreateBody,
  workspaceId: string,
  directoryId: string | null
): Promise<TBaseFilters | undefined> =>
  body.isPrivate && directoryId
    ? await getPrivateSegmentFilters(workspaceId, directoryId, body.surveyId ?? "")
    : undefined;

/**
 * `POST /api/internal/segments`: create a segment, optionally for one survey (the survey editor's private
 * segment, or "save as new segment"). Audited as `created`, captured in PostHog as `segment_created`.
 */
export async function createSegmentOperation({
  body,
  ...context
}: TRequestContext & { body: TSegmentCreateBody }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const { workspaceId } = body;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  if (auditLog) auditLog.organizationId = organizationId;

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;
  const { userId } = access;

  // Compared only once the caller may write to both: before, a caller with no access learned whether the
  // two ids share a workspace from the 422.
  if (body.surveyId) {
    const refused = await requireSurveyWrite(userId, body.surveyId, context);
    if (refused) return refused;
    if ((await getWorkspaceIdFromSurveyId(body.surveyId)) !== workspaceId) {
      return problemUnprocessableContent(requestId, SAME_WORKSPACE_MESSAGE, { instance });
    }
  }

  let segment: TSegment;
  try {
    // ENG-7756: read once, before the private-segment guard, and handed to both the guard and the create:
    // the segment is written into the directory the guard checked, or refused if the workspace moved on.
    const directoryId = await getWorkspaceContactDirectoryId(workspaceId);

    // As for an edit, a survey id copied from a segment the workspace reaches may name another workspace's
    // survey on the directory ("Save as new segment"); every other id must be the caller's to see; the
    // surveys nested segment filters read must be visible (ENG-6870); no private segment is nested.
    // ENG-7756: a private create upserts the survey's existing private segment, so only the references it
    // adds are checked against that stored tree; a shared create is a new row. The same tree conditions the
    // private upsert while it is still stored, so a write that removed a reference meanwhile is a conflict.
    const [visibleSurveyWhere, actor, storedFilters] = await Promise.all([
      getUserVisibleSurveyWhere(userId, organizationId),
      resolveSurveyActorContext({ type: "user", id: userId }, organizationId),
      privateCreateBaseline(body, workspaceId, directoryId),
    ]);
    await assertNewSegmentFilters(body.filters, {
      workspaceScope: workspaceId,
      actor,
      visibleSurveyWhere,
      directoryId,
      storedFilters,
    });
    // ENG-7539: a private create upserting the survey's stored private segment is an edit of it: the
    // surveys the caller can't see are put back into the rules sent back unchanged, and a locked rule that
    // changed is refused, as `PATCH` does. Removing a whole rule stays allowed.
    const filters = await restoreHiddenOnPrivateUpsert(body.filters, storedFilters, {
      workspaceId,
      visibleSurveyWhere,
    });
    // ENG-7539: no new reference to a Restricted survey, except a private segment naming its own survey.
    await assertNoAddedRestrictedSurveyReferences(filters, storedFilters ?? [], {
      ownSurveyIds: ownSurveyIdsOfCreate(body),
      workspaceIds: [workspaceId],
      directoryId,
    });

    segment = await createSegment(
      { ...body, filters, surveyId: body.surveyId ?? "" },
      { expectedDirectoryId: directoryId, ...(storedFilters && { expectedFilters: storedFilters }) }
    );
  } catch (error) {
    if (isSegmentTitleTaken(error)) return segmentTitleTaken(context);
    if (error instanceof SegmentSurveysChangedError) {
      return problemConflict(requestId, error.message, context.instance);
    }
    return refusalOrThrow(error, context);
  }

  if (auditLog) {
    auditLog.targetId = segment.id;
    auditLog.newObject = segment;
  }

  capturePostHogEvent(
    userId,
    "segment_created",
    { organization_id: organizationId, workspace_id: workspaceId, is_private: body.isPrivate ?? false },
    { organizationId, workspaceId }
  );

  return successResponse(await serializeSegmentForViewer(segment, { userId, organizationId, workspaceId }), {
    requestId,
    status: 201,
  });
}

/**
 * ENG-7746: a filter change re-checks recursion under the locks a v3 edit takes, so an app edit and a v3
 * edit that would nest each other never both commit (the caller's check read before any lock).
 *
 * ENG-7797: under the same locks, which include the segments that directly nest this one, it checks the
 * surveys it targets again, as a v3 edit does: the connected ones and those it now reaches through
 * nesting, all read through `tx`. A survey attached to a parent after the caller's check needs
 * `survey.write` as well, or the write is refused as the check refuses it. A grandparent gaining its
 * nesting edge meanwhile is not covered (the v3 PATCH has the same residual).
 */
async function writeSegmentUpdate(
  segment: { id: string; workspaceId: string; directoryId: string | null },
  data: TSegmentUpdateInput,
  guards: TSegmentUpdateOptions & { connectedSurveyIds: ReadonlyArray<string> },
  visibleSurveyWhere: TVisibleSurveyWhere
): Promise<TSegment> {
  const { id: segmentId, workspaceId, directoryId } = segment;
  const { filters } = data;
  if (!filters) return updateSegment(segmentId, data, guards);
  return retryOnDeadlock(
    () =>
      prisma.$transaction(async (tx) => {
        await lockSegmentForFilterEdit(tx, { segmentId, scopeId: directoryId ?? workspaceId, filters });
        await checkForRecursiveSegmentFilter(filters, segmentId, workspaceId, tx);
        const nestingSurveyIds = await getSurveyIdsTargetedThroughNesting(segmentId, tx);
        const targetedSurveyIds = [...new Set([...guards.connectedSurveyIds, ...nestingSurveyIds])];
        if (
          await hasUnwritableTargetedSurveys(
            targetedSurveyIds,
            { workspaceScope: workspaceId, visibleSurveyWhere },
            tx
          )
        ) {
          throw new OperationNotAllowedError(TARGETS_UNWRITABLE_SURVEYS_MESSAGE);
        }
        return updateSegment(segmentId, data, guards, tx);
      }),
    { operation: "updateSegment", segmentId }
  );
}

/**
 * `GET /api/internal/segments/{segmentId}?workspaceId=`: a segment the workspace can use, as the edit modal
 * opens it (ENG-7539): read when it opens, so it never edits a stale title or tree, and with its filters
 * redacted for the caller, a rule that hides surveys saying how many (`serializeSegmentForViewer`). A private
 * segment of a survey the caller can't see answers the uniform 403, the same as one that doesn't exist
 * (ENG-7556).
 */
export async function getSegmentOperation({
  segmentId,
  workspaceId,
  ...context
}: TRequestContext & { segmentId: string; workspaceId: string }): Promise<Response> {
  const { requestId } = context;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.read",
  });
  if (access instanceof Response) return access;
  const { userId } = access;

  try {
    const [segment, actor] = await Promise.all([
      getSegmentInWorkspace(segmentId, workspaceId),
      resolveSurveyActorContext({ type: "user", id: userId }, organizationId),
    ]);
    if (await isPrivateSegmentOfHiddenSurvey(segment, actor)) {
      throw new ResourceNotFoundError("segment", segmentId);
    }
    // The editor receives only visible references. Check the original set against the same
    // rule as PATCH. Only a filter change needs the additional nesting check at save time.
    const [resource, canWriteWorkspace, hasUnwritableSurveys] = await Promise.all([
      serializeSegmentForViewer(segment, { userId, organizationId, workspaceId }),
      can({ type: "user", id: userId }, "workspace.write", { type: "workspace", id: workspaceId }),
      hasUnwritableTargetedSurveys(segment.surveys, {
        workspaceScope: workspaceId,
        visibleSurveyWhere: buildVisibleSurveyWhere(actor),
      }),
    ]);
    return successResponse(
      { ...resource, canEdit: canWriteWorkspace && !hasUnwritableSurveys },
      { requestId }
    );
  } catch (error) {
    return refusalOrThrow(error, context);
  }
}

/**
 * `PATCH /api/internal/segments/{segmentId}?workspaceId=`: change a segment the workspace can use, or connect
 * surveys to it. A survey the edit connects must be in the caller's workspace (ENG-1920). Every survey of the
 * caller's workspace the segment is, or becomes, connected to, or reaches through a segment that nests it,
 * needs `survey.write` (ENG-7269); another workspace's surveys on the directory don't (decision 24). Only the
 * survey ids the edit adds to the filters must be the caller's to see; the stored ones stay. The saved tree
 * is held to the filter bounds and may not refer to the segment itself. Audited as `updated`, from the
 * segment as it was to the segment as saved.
 */
export async function updateSegmentOperation({
  segmentId,
  workspaceId,
  body,
  ...context
}: TRequestContext & {
  segmentId: string;
  workspaceId: string;
  body: TSegmentUpdateBody;
}): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;
  const { userId } = access;

  let oldObject: TSegmentWithDirectory;
  try {
    oldObject = await getSegmentInWorkspace(segmentId, workspaceId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  // ENG-1920: the surveys are connected by id alone, so a survey the segment is not on yet must belong to
  // the caller's workspace — otherwise a caller could re-point another tenant's survey to their segment, or
  // a survey of another workspace on the directory they cannot write. One batched lookup; an unknown id is
  // absent from the map and refused the same way.
  const storedSurveyIds = new Set(oldObject.surveys);
  const addedSurveyIds = (body.surveys ?? []).filter((surveyId) => !storedSurveyIds.has(surveyId));
  if (addedSurveyIds.length > 0) {
    const surveyWorkspaceIdMap = await getSurveyWorkspaceIdMap(addedSurveyIds);
    if (!addedSurveyIds.every((surveyId) => surveyWorkspaceIdMap.get(surveyId) === workspaceId)) {
      return problemUnprocessableContent(requestId, SAME_WORKSPACE_MESSAGE, { instance });
    }
  }

  let updated: TSegment;
  try {
    const [visibleSurveyWhere, actor] = await Promise.all([
      getUserVisibleSurveyWhere(userId, organizationId),
      resolveSurveyActorContext({ type: "user", id: userId }, organizationId),
    ]);
    // ENG-7556: a private segment is its survey's targeting, and the answer carries its filters. Checked
    // before the write check below, so a hidden survey's segment gets the uniform 403, not the 403 naming
    // the surveys it targets.
    if (await isPrivateSegmentOfHiddenSurvey(oldObject, actor)) {
      throw new ResourceNotFoundError("segment", segmentId);
    }
    // Only a filter change reaches the surveys on segments nesting this one; the editor sends the filters
    // with every save, so compare. The sent tree lacks the ids the caller can't see, so a viewer missing
    // some always looks up the nesting surveys (fails closed).
    const changesFilters = body.filters !== undefined && !isDeepStrictEqual(body.filters, oldObject.filters);
    const nestingSurveyIds = changesFilters ? await getSurveyIdsTargetedThroughNesting(segmentId) : [];

    // ENG-7269: a segment's stored filters are the targeting of every survey it is connected to, and of
    // every survey on a segment that nests it, so a write needs `survey.write` on each — the ones this body
    // connects included. The write itself is conditional on the directly connected set.
    const connectedSurveyIds = [...new Set([...oldObject.surveys, ...(body.surveys ?? [])])];
    const refused = await requireTargetSurveyWrite(
      [...new Set([...connectedSurveyIds, ...nestingSurveyIds])],
      workspaceId,
      visibleSurveyWhere,
      context
    );
    if (refused) return refused;

    // Filters sent back unchanged are not written: a rename must not put back filters someone else changed
    // since this request read them, without the nesting check a filter change gets.
    const { filters: sentFilters, ...rest } = body;
    const data: TSegmentUpdateInput =
      changesFilters && sentFilters
        ? {
            ...rest,
            filters: await prepareAppEditedSegmentFilters(
              sentFilters,
              oldObject,
              rest.isPrivate ?? oldObject.isPrivate,
              {
                workspaceId,
                segmentId,
                workspaceScope: workspaceId,
                directoryId: oldObject.directoryId,
                actor,
                visibleSurveyWhere,
              }
            ),
          }
        : rest;

    const becomesShared = await assertSharedSegmentNamesNoRestrictedSurvey(oldObject, data, workspaceId);

    // ENG-6870: connecting a survey targets it with the whole stored tree, as attaching one does.
    if (addedSurveyIds.length > 0) {
      await assertSegmentSurveyFiltersVisible(
        data.filters ?? oldObject.filters,
        workspaceId,
        actor,
        segmentId
      );
    }

    const guards = getUpdateWriteGuards(oldObject, data, {
      connectedSurveyIds,
      reconnectsSurveys: Boolean(body.surveys?.length),
      becomesShared,
    });
    updated = await writeSegmentUpdate(
      { id: segmentId, workspaceId, directoryId: oldObject.directoryId },
      data,
      guards,
      visibleSurveyWhere
    );
  } catch (error) {
    return updateRefusalOrThrow(error, context);
  }

  if (auditLog) {
    auditLog.organizationId = organizationId;
    auditLog.targetId = segmentId;
    auditLog.oldObject = oldObject;
    auditLog.newObject = updated;
  }
  return successResponse(await serializeSegmentForViewer(updated, { userId, organizationId, workspaceId }), {
    requestId,
  });
}

/**
 * A survey-segment write: the caller needs write access to the survey's workspace, its budget and the
 * licence, and `survey.write` on the survey; only then must the survey's workspace be able to use the
 * segment (one of its contact directory, decision 24; any other gets the uniform 403, the same as one the
 * caller can't see); and sight of every survey the segment's filters read (ENG-6870). Answers with the
 * caller, the survey's organization and its workspace.
 */
async function requireSurveySegmentWrite(
  context: TRequestContext,
  { surveyId, segmentId }: { surveyId: string; segmentId: string }
): Promise<Response | { userId: string; organizationId: string; workspaceId: string }> {
  const { requestId, instance, auditLog } = context;
  const surveyWorkspaceId = await getWorkspaceIdFromSurveyId(surveyId);
  const organizationId = await getOrganizationIdFromSurveyId(surveyId);
  const access = await requireSegmentAccess(context, {
    workspaceId: surveyWorkspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;
  const { userId } = access;

  const surveyRefused = await requireSurveyWrite(userId, surveyId, context);
  if (surveyRefused) return surveyRefused;

  try {
    const segment = await getSegmentInWorkspace(segmentId, surveyWorkspaceId);
    await assertCanTargetWithSegment(userId, organizationId, segment, surveyWorkspaceId);
  } catch (error) {
    // No directory: no segment of it to use, the same 403 as one the caller can't see.
    if (error instanceof ContactDirectoryMissingError)
      return problemForbidden(requestId, undefined, instance);
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.organizationId = organizationId;
  return { userId, organizationId, workspaceId: surveyWorkspaceId };
}

/**
 * `POST /api/internal/segments/{segmentId}/copies`: copy a segment and attach the copy to a survey ("Clone
 * & edit" in the targeting card). Audited as `created`, on the segment copied, with the copy.
 */
export async function copySegmentOperation({
  segmentId,
  surveyId,
  ...context
}: TRequestContext & { segmentId: string; surveyId: string }): Promise<Response> {
  const { requestId, auditLog } = context;
  const access = await requireSurveySegmentWrite(context, { surveyId, segmentId });
  if (access instanceof Response) return access;

  if (auditLog) auditLog.targetId = segmentId;

  let copy: TSegment;
  try {
    // The copy writes the source's filters as a new tree, so a private segment they name is a reference it adds.
    const source = await getSegmentInWorkspace(segmentId, access.workspaceId);
    // ENG-7756: the copy lands in the source's directory, and `cloneSegment` refuses to write there once
    // the workspace has left it, so the guard checks the directory the copy would reach.
    await assertNoAddedPrivateSegmentReferences(source.filters, [], access.workspaceId, source.directoryId);
    // ENG-7539: every reference of the copy is new, so it may name no Restricted survey.
    await assertNoAddedRestrictedSurveyReferences(source.filters, [], {
      workspaceIds: [access.workspaceId],
      directoryId: source.directoryId,
    });
    copy = await cloneSegment(segmentId, surveyId, access.workspaceId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.newObject = copy;
  return successResponse(await serializeSegmentForViewer(copy, access), { requestId, status: 201 });
}

/**
 * `DELETE /api/internal/segments/{segmentId}?workspaceId=`: delete a segment the workspace can use. One still
 * connected to a survey, or nested in another segment's filters, is a 409 with the service's reason. Audited
 * as `deleted`, with the segment as it was.
 */
export async function deleteSegmentOperation({
  segmentId,
  workspaceId,
  ...context
}: TRequestContext & { segmentId: string; workspaceId: string }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;

  try {
    const existing = await getSegmentInWorkspace(segmentId, workspaceId);
    if (auditLog) {
      auditLog.targetId = segmentId;
      auditLog.oldObject = existing;
      auditLog.organizationId = organizationId;
    }
    await deleteSegment(segmentId);
  } catch (error) {
    // A survey still uses the segment, or another segment's filters nest it.
    if (error instanceof OperationNotAllowedError) return problemConflict(requestId, error.message, instance);
    return refusalOrThrow(error, context);
  }

  return noContentResponse({ requestId });
}

/**
 * `PUT /api/internal/surveys/{surveyId}/segment`: make a survey target a saved segment ("Load segment" in the
 * targeting card); the survey's own private segment is dropped. Audited as an update of the survey, with
 * the survey as saved.
 */
export async function attachSurveySegmentOperation({
  surveyId,
  segmentId,
  ...context
}: TRequestContext & { surveyId: string; segmentId: string }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const access = await requireSurveySegmentWrite(context, { surveyId, segmentId });
  if (access instanceof Response) return access;

  if (auditLog) auditLog.targetId = surveyId;

  let survey: Awaited<ReturnType<typeof loadNewSegmentInSurvey>>;
  try {
    // ENG-7798: the write repeats the caller's sight check on the segment's filters under its locks.
    const actor = await resolveSurveyActorContext({ type: "user", id: access.userId }, access.organizationId);
    survey = await loadNewSegmentInSurvey(surveyId, segmentId, actor);
  } catch (error) {
    if (error instanceof SegmentSurveysChangedError) {
      return problemConflict(requestId, error.message, instance);
    }
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.newObject = survey;
  // The survey keeps the segment just connected; none would mean it was changed meanwhile.
  if (!survey.segment) return problemForbidden(requestId, undefined, instance);
  const resource: TSurveySegmentResource = {
    surveyId,
    segment: await serializeSegmentForViewer(survey.segment, access),
  };
  return successResponse(resource, { requestId });
}

/**
 * `POST /api/internal/surveys/{surveyId}/segment/resets`: give the survey back its own private segment with
 * no filters ("Reset all filters" in the targeting card). Audited as an update of that segment.
 */
export async function resetSurveySegmentOperation({
  surveyId,
  ...context
}: TRequestContext & { surveyId: string }): Promise<Response> {
  const { requestId, auditLog } = context;
  const organizationId = await getOrganizationIdFromSurveyId(surveyId);
  const workspaceId = await getWorkspaceIdFromSurveyId(surveyId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;

  const surveyRefused = await requireSurveyWrite(access.userId, surveyId, context);
  if (surveyRefused) return surveyRefused;

  if (auditLog) auditLog.organizationId = organizationId;

  let segment: TSegment;
  try {
    segment = await resetSegmentInSurvey(surveyId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  if (auditLog) {
    auditLog.newObject = segment;
    auditLog.targetId = segment.id;
  }
  const resource: TSurveySegmentResource = {
    surveyId,
    segment: await serializeSegmentForViewer(segment, { userId: access.userId, organizationId, workspaceId }),
  };
  return successResponse(resource, { requestId });
}

/**
 * `GET /api/internal/contact-attribute-keys/{contactAttributeKeyId}/values?workspaceId=`: the first distinct
 * values an attribute has among the contacts of the workspace's directory, for the segment editor's value
 * picker. A key belongs to the directory and records only the workspace it was made from (none for a
 * directory's default keys), so the caller names the workspace they act from: read access to it and the
 * advanced-targeting licence. A key of another directory has no values here.
 */
export async function getContactAttributeKeyValuesOperation({
  contactAttributeKeyId,
  workspaceId,
  ...context
}: TRequestContext & { contactAttributeKeyId: string; workspaceId: string }): Promise<Response> {
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.read",
  });
  if (access instanceof Response) return access;

  const directory = await getWorkspaceContactDirectory(workspaceId);
  if (!directory) {
    return problemForbidden(context.requestId, CONTACT_DIRECTORY_MISSING_MESSAGE, context.instance);
  }

  const values: string[] = await getDistinctAttributeValues(contactAttributeKeyId, directory.id);
  return successResponse(values, { requestId: context.requestId });
}

/**
 * `GET /api/internal/workspaces/{workspaceId}/segment-filter-surveys`: the workspace's surveys a
 * survey-interaction filter can name, for the segment editor's survey picker: the ones the caller can see
 * (ENG-3282), most recently updated first, bounded. Also which of `surveyIds` (the ids the filter already
 * names) are surveys of another workspace on the directory, so the picker shows them as such (decision 24);
 * ids only, as the caller may not see those surveys. Read access and the advanced-targeting licence.
 */
export async function listSegmentFilterSurveysOperation({
  workspaceId,
  surveyIds,
  ...context
}: TRequestContext & { workspaceId: string; surveyIds: string[] }): Promise<Response> {
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.read",
  });
  if (access instanceof Response) return access;

  const [surveys, otherWorkspaceSurveyIds] = await Promise.all([
    getSurveyRefsForWorkspace(workspaceId, await getUserVisibleSurveyWhere(access.userId, organizationId)),
    getOtherWorkspaceSurveyIds(workspaceId, surveyIds),
  ]);
  const resource: TSegmentFilterSurveysResource = {
    surveys: surveys.map(({ id, name, status, visibility }) => ({
      id,
      name,
      status,
      restricted: visibility === "restricted",
    })),
    otherWorkspaceSurveyIds,
  };
  return successResponse(resource, { requestId: context.requestId });
}

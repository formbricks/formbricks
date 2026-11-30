import "server-only";
import { isDeepStrictEqual } from "node:util";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { type TSegment, type TSegmentUpdateInput, ZSegmentFilters } from "@formbricks/types/segment";
import { forbidOnRefusal, refusalResponse } from "@/app/api/internal/lib/refusal";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { type TWorkspaceAction, requireWorkspaceActionAccess } from "@/app/api/internal/lib/workspace-access";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import {
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { can } from "@/lib/authorization";
import { capturePostHogEvent } from "@/lib/posthog";
import { loadNewSegmentInSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere, resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  getOrganizationIdFromSegmentId,
  getOrganizationIdFromSurveyId,
  getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromContactAttributeKeyId,
  getWorkspaceIdFromSegmentId,
  getWorkspaceIdFromSurveyId,
} from "@/lib/utils/helper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getDistinctAttributeValues } from "@/modules/ee/contacts/lib/contact-attributes";
import {
  assertCanTargetWithSegment,
  checkAdvancedTargetingPermission,
} from "@/modules/ee/contacts/segments/lib/access";
import {
  assertAddedSegmentSurveyFiltersVisible,
  assertNoAddedPrivateSegmentReferences,
  assertSegmentSurveyFiltersVisible,
  assertSurveyInteractionSurveyIds,
  checkForRecursiveSegmentFilter,
  isPrivateSegmentOfHiddenSurvey,
  restoreHiddenSegmentSurveyIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  cloneSegment,
  createSegment,
  deleteSegment,
  getExistingWorkspaceSurveyIds,
  getSegment,
  getSurveyIdsTargetedThroughNesting,
  getSurveyRefsForWorkspace,
  getSurveyWorkspaceIdMap,
  resetSegmentInSurvey,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import type { TSegmentCreateBody, TSegmentUpdateBody } from "../schemas";
import {
  type TSegmentFilterSurveyResource,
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
 */

const SAME_WORKSPACE_MESSAGE = "Survey and segment are not in the same workspace";

/** ENG-7269: a segment edit refused for a survey it targets that the caller can't edit, which it never names. */
const TARGETS_UNWRITABLE_SURVEYS_MESSAGE =
  "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting.";

/** The message the server actions refused an invalid filter tree with: its first custom issue. */
const invalidFiltersMessage = (issues: { code: string; message: string }[]) =>
  issues.find((issue) => issue.code === "custom")?.message || "Invalid filters";

/** A service's refusal as its 403 or 422 (see `refusalResponse`); any other error is rethrown. */
export const SEGMENT_TITLE_TAKEN = "A segment with this title already exists in this workspace.";

/**
 * Whether a failed create or rename lost to the workspace's unique title, which the service refuses with
 * its own message. A conflict with existing state, so a 409 rather than the 422 of other invalid input.
 */
const isSegmentTitleTaken = (error: unknown): boolean =>
  error instanceof InvalidInputError && error.message === SEGMENT_TITLE_TAKEN_ERROR_MESSAGE;

const segmentTitleTaken = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, SEGMENT_TITLE_TAKEN, instance);

const refusalOrThrow = (error: unknown, { requestId, instance }: TRequestContext): Response => {
  const refused = refusalResponse(error, requestId, instance);
  if (refused) return refused;
  throw error;
};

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

/**
 * ENG-7269: `survey.write` on every survey a segment write targets, the ones it is already connected to
 * included — its stored filters are their targeting. One batched, visibility-scoped lookup; a survey the
 * caller cannot see, one that is gone, or a legacy link to another workspace answers 403 with a reason that
 * names no survey.
 * Given `workspace.write`, which the caller already passed, the visibility predicate admits exactly the
 * surveys `survey.write` allows (`write_v2` in `authzed/schema.zed`: workspace-visible, owned, or an admin's),
 * and fewer while a survey's visibility is pending, so it fails closed. A new grant on `write_v2` must be
 * mirrored in `buildVisibleSurveyWhere`, or this check would refuse it. The refusal names no survey.
 */
const requireTargetSurveyWrite = async (
  surveyIds: ReadonlyArray<string>,
  workspaceId: string,
  visibleSurveyWhere: Awaited<ReturnType<typeof getUserVisibleSurveyWhere>>,
  { requestId, instance }: TRequestContext
): Promise<Response | null> => {
  if (surveyIds.length === 0) return null;

  const writable = await getExistingWorkspaceSurveyIds(workspaceId, [...surveyIds], visibleSurveyWhere);
  return writable.size < surveyIds.length
    ? problemForbidden(requestId, TARGETS_UNWRITABLE_SURVEYS_MESSAGE, instance)
    : null;
};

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
    await assertSurveyInteractionSurveyIds(
      body.filters,
      workspaceId,
      await getUserVisibleSurveyWhere(userId, organizationId)
    );
    // ENG-6870: and the surveys nested segment filters read.
    await assertSegmentSurveyFiltersVisible(
      body.filters,
      workspaceId,
      await resolveSurveyActorContext({ type: "user", id: userId }, organizationId)
    );

    await assertNoAddedPrivateSegmentReferences(body.filters, [], workspaceId);

    segment = await createSegment({ ...body, surveyId: body.surveyId ?? "" });
  } catch (error) {
    if (isSegmentTitleTaken(error)) return segmentTitleTaken(context);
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

  return successResponse(serializeSegment(segment), { requestId, status: 201 });
}

/**
 * `PATCH /api/internal/segments/{segmentId}`: change a segment, or connect surveys to it. Every survey the
 * segment is, or becomes, connected to needs `survey.write` (ENG-7269) — a segment's stored filters are
 * the targeting of all of them — and must be in the segment's workspace (ENG-1920); the stored survey ids
 * the caller can't see are kept in its filters; the saved tree is held to the filter bounds and may not
 * refer to the segment itself. Audited as `updated`, from the segment as it was to the segment as saved.
 */
export async function updateSegmentOperation({
  segmentId,
  body,
  ...context
}: TRequestContext & { segmentId: string; body: TSegmentUpdateBody }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const organizationId = await getOrganizationIdFromSegmentId(segmentId);
  const workspaceId = await getWorkspaceIdFromSegmentId(segmentId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;
  const { userId } = access;

  // ENG-1920: the surveys are connected by id alone, so every one must belong to the segment's workspace,
  // in one batched lookup; an unknown id is absent from the map and refused the same way.
  if (body.surveys && body.surveys.length > 0) {
    const surveyWorkspaceIdMap = await getSurveyWorkspaceIdMap(body.surveys);
    if (!body.surveys.every((surveyId) => surveyWorkspaceIdMap.get(surveyId) === workspaceId)) {
      return problemUnprocessableContent(requestId, SAME_WORKSPACE_MESSAGE, { instance });
    }
  }

  let oldObject: TSegment;
  let updated: TSegment;
  try {
    const [visibleSurveyWhere, storedSegment, actor] = await Promise.all([
      getUserVisibleSurveyWhere(userId, organizationId),
      getSegment(segmentId),
      resolveSurveyActorContext({ type: "user", id: userId }, organizationId),
    ]);
    oldObject = storedSegment;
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
    const nestingSurveyIds = changesFilters
      ? await getSurveyIdsTargetedThroughNesting(workspaceId, segmentId)
      : [];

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
            filters: await prepareEditedFilters(sentFilters, oldObject, {
              segmentId,
              workspaceId,
              actor,
              visibleSurveyWhere,
            }),
          }
        : rest;

    // ENG-6870: connecting a survey targets it with the whole stored tree, as attaching one does.
    const storedSurveyIds = new Set(oldObject.surveys);
    const connectsSurveys = body.surveys?.some((surveyId) => !storedSurveyIds.has(surveyId)) ?? false;
    if (connectsSurveys) {
      await assertSegmentSurveyFiltersVisible(
        data.filters ?? oldObject.filters,
        workspaceId,
        actor,
        segmentId
      );
    }

    // A filter change, or any write that (re)connects surveys, was checked against `oldObject.filters`:
    // the write lands only while they are still stored. A survey sent again from the read can have been
    // disconnected, and the filters changed, since; reconnecting it then would skip the visibility check.
    updated = await updateSegment(segmentId, data, {
      connectedSurveyIds,
      ...(Boolean(data.filters || body.surveys?.length) && { expectedFilters: oldObject.filters }),
    });
  } catch (error) {
    return updateRefusalOrThrow(error, context);
  }

  if (auditLog) {
    auditLog.organizationId = organizationId;
    auditLog.targetId = segmentId;
    auditLog.oldObject = oldObject;
    auditLog.newObject = updated;
  }
  return successResponse(serializeSegment(updated), { requestId });
}

/**
 * The filter tree an edit stores. Only the ids the caller sent must be visible to them; the stored ones they
 * could not see are put back afterwards, since the editor never held them. The merged tree is what gets
 * stored, so it is the one held to the bounds and checked for recursion.
 */
async function prepareEditedFilters(
  filters: NonNullable<TSegmentUpdateBody["filters"]>,
  oldObject: TSegment,
  {
    segmentId,
    workspaceId,
    actor,
    visibleSurveyWhere,
  }: {
    segmentId: string;
    workspaceId: string;
    actor: Awaited<ReturnType<typeof resolveSurveyActorContext>>;
    visibleSurveyWhere: Awaited<ReturnType<typeof getUserVisibleSurveyWhere>>;
  }
): Promise<TSegment["filters"]> {
  await assertSurveyInteractionSurveyIds(filters, workspaceId, visibleSurveyWhere);
  // ENG-6870: and the surveys nested segment filters read, where the edit adds them.
  await assertAddedSegmentSurveyFiltersVisible(filters, oldObject.filters, workspaceId, actor, segmentId);
  const merged =
    Object.keys(visibleSurveyWhere).length > 0
      ? await restoreHiddenSegmentSurveyIds(filters, oldObject.filters, workspaceId, visibleSurveyWhere)
      : filters;

  const parsedFilters = ZSegmentFilters.safeParse(merged);
  if (!parsedFilters.success) {
    throw new InvalidInputError(invalidFiltersMessage(parsedFilters.error.issues));
  }
  await checkForRecursiveSegmentFilter(parsedFilters.data, segmentId, workspaceId);
  await assertNoAddedPrivateSegmentReferences(parsedFilters.data, oldObject.filters, workspaceId);
  return parsedFilters.data;
}

/**
 * A survey-segment write: the caller needs write access to the survey's workspace, its budget and the
 * licence, and `survey.write` on the survey; only then must the segment share the survey's workspace (a
 * segment from another one gets the uniform 403, the same as one the caller can't see: the targeting card
 * only offers its own workspace's segments); and sight of every survey the segment's filters read
 * (ENG-6870). Answers with the caller and the survey's organization.
 */
async function requireSurveySegmentWrite(
  context: TRequestContext,
  { surveyId, segmentId }: { surveyId: string; segmentId: string }
): Promise<Response | { userId: string; organizationId: string }> {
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

  if ((await getWorkspaceIdFromSegmentId(segmentId)) !== surveyWorkspaceId) {
    return problemForbidden(requestId, undefined, instance);
  }

  try {
    await assertCanTargetWithSegment(userId, organizationId, segmentId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.organizationId = organizationId;
  return { userId, organizationId };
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
    const source = await getSegment(segmentId);
    await assertNoAddedPrivateSegmentReferences(source.filters, [], source.workspaceId);
    copy = await cloneSegment(segmentId, surveyId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.newObject = copy;
  return successResponse(serializeSegment(copy), { requestId, status: 201 });
}

/**
 * `DELETE /api/internal/segments/{segmentId}`: delete a segment. One still connected to a survey, or nested
 * in another segment's filters, is a 409 with the service's reason. Audited as `deleted`, with the segment
 * as it was.
 */
export async function deleteSegmentOperation({
  segmentId,
  ...context
}: TRequestContext & { segmentId: string }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const organizationId = await getOrganizationIdFromSegmentId(segmentId);
  const workspaceId = await getWorkspaceIdFromSegmentId(segmentId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.write",
  });
  if (access instanceof Response) return access;

  try {
    const existing = await getSegment(segmentId);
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
    survey = await loadNewSegmentInSurvey(surveyId, segmentId);
  } catch (error) {
    return refusalOrThrow(error, context);
  }

  if (auditLog) auditLog.newObject = survey;
  // The survey keeps the segment just connected; none would mean it was changed meanwhile.
  if (!survey.segment) return problemForbidden(requestId, undefined, instance);
  const resource: TSurveySegmentResource = { surveyId, segment: serializeSegment(survey.segment) };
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
  const resource: TSurveySegmentResource = { surveyId, segment: serializeSegment(segment) };
  return successResponse(resource, { requestId });
}

/**
 * `GET /api/internal/contact-attribute-keys/{contactAttributeKeyId}/values`: the first distinct values an
 * attribute has, for the segment editor's value picker. Read access to the key's workspace and the
 * advanced-targeting licence.
 */
export async function getContactAttributeKeyValuesOperation({
  contactAttributeKeyId,
  ...context
}: TRequestContext & { contactAttributeKeyId: string }): Promise<Response> {
  const workspaceId = await getWorkspaceIdFromContactAttributeKeyId(contactAttributeKeyId);
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.read",
  });
  if (access instanceof Response) return access;

  const values: string[] = await getDistinctAttributeValues(contactAttributeKeyId);
  return successResponse(values, { requestId: context.requestId });
}

/**
 * `GET /api/internal/workspaces/{workspaceId}/segment-filter-surveys`: the workspace's surveys a
 * survey-interaction filter can name, for the segment editor's survey picker: the ones the caller can see
 * (ENG-3282), most recently updated first, bounded. Read access and the advanced-targeting licence.
 */
export async function listSegmentFilterSurveysOperation({
  workspaceId,
  ...context
}: TRequestContext & { workspaceId: string }): Promise<Response> {
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

  const access = await requireSegmentAccess(context, {
    workspaceId,
    organizationId,
    action: "workspace.read",
  });
  if (access instanceof Response) return access;

  const surveys = await getSurveyRefsForWorkspace(
    workspaceId,
    await getUserVisibleSurveyWhere(access.userId, organizationId)
  );
  const resource: TSegmentFilterSurveyResource[] = surveys.map(({ id, name, status }) => ({
    id,
    name,
    status,
  }));
  return successResponse(resource, { requestId: context.requestId });
}

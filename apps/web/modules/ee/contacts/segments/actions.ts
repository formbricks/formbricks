"use server";

import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { ZSegmentCreateInput, ZSegmentFilters, ZSegmentUpdateInput } from "@formbricks/types/segment";
import { assertCan } from "@/lib/authorization";
import { getOrganization } from "@/lib/organization/service";
import { capturePostHogEvent } from "@/lib/posthog";
import { loadNewSegmentInSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere, resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { authenticatedActionClient } from "@/lib/utils/action-client";
import {
  getOrganizationIdFromSegmentId,
  getOrganizationIdFromSurveyId,
  getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromContactAttributeKeyId,
  getWorkspaceIdFromSegmentId,
  getWorkspaceIdFromSurveyId,
} from "@/lib/utils/helper";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { withAuditLogging } from "@/modules/ee/audit-logs/lib/handler";
import { getDistinctAttributeValues } from "@/modules/ee/contacts/lib/contact-attributes";
import {
  assertAddedSegmentSurveyFiltersVisible,
  assertSegmentSurveyFiltersVisible,
  assertSurveyInteractionSurveyIds,
  assertSurveysInWorkspace,
  checkForRecursiveSegmentFilter,
  isPrivateSegmentOfHiddenSurvey,
  restoreHiddenSegmentSurveyIds,
} from "@/modules/ee/contacts/segments/lib/helper";
import {
  cloneSegment,
  createSegment,
  deleteSegment,
  getSegment,
  getSurveyRefsForWorkspace,
  getSurveyWorkspaceIdMap,
  resetSegmentInSurvey,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";

/**
 * ENG-3282: a segment targets surveys by id, and its survey-interaction filters read who answered them —
 * so every survey a mutation references needs `survey.write`, not just the workspace's. A single survey
 * is checked directly; an array goes through `assertSurveysInWorkspace`, one batched query with the
 * caller's visibility predicate (equivalent to `survey.write` once `workspace.write` has passed).
 */
const assertCanWriteSurvey = (userId: string, surveyId: string) =>
  assertCan({ type: "user", id: userId }, "survey.write", { type: "survey", id: surveyId });

/**
 * ENG-6870: attaching or copying a segment onto a survey targets that survey at whoever the segment's
 * survey-interaction filters match, and the survey's responses then show who they are. So the caller must
 * see every survey those filters read, as if they had written them. ENG-7556: a private segment is its
 * survey's targeting, so it is not found for a caller who can't see that survey. Throws `InvalidInputError`
 * when a filter reads a survey they can't see, and `ResourceNotFoundError` for a segment that is gone or
 * private to a hidden survey.
 */
const assertCanTargetWithSegment = async (userId: string, organizationId: string, segmentId: string) => {
  const segment = await getSegment(segmentId);
  const actor = await resolveSurveyActorContext({ type: "user", id: userId }, organizationId);
  if (await isPrivateSegmentOfHiddenSurvey(segment, actor)) {
    throw new ResourceNotFoundError("segment", segmentId);
  }
  await assertSegmentSurveyFiltersVisible(segment.filters, segment.workspaceId, actor, segment.id);
};

const checkAdvancedTargetingPermission = async (organizationId: string) => {
  const organization = await getOrganization(organizationId);

  if (!organization) {
    throw new ResourceNotFoundError("Organization", organizationId);
  }

  const isContactsEnabled = await getIsContactsEnabled(organizationId);

  if (!isContactsEnabled) {
    throw new OperationNotAllowedError("Advanced targeting is not allowed for this organization");
  }
};

export const createSegmentAction = authenticatedActionClient.inputSchema(ZSegmentCreateInput).action(
  withAuditLogging("created", "segment", async ({ ctx, parsedInput }) => {
    if (parsedInput.surveyId) {
      const surveyWorkspaceId = await getWorkspaceIdFromSurveyId(parsedInput.surveyId);

      if (surveyWorkspaceId !== parsedInput.workspaceId) {
        throw new InvalidInputError("Survey and segment are not in the same workspace");
      }
    }

    const workspaceId = parsedInput.workspaceId;
    const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

    // Set the organizationId in the context to be used in the audit log
    ctx.auditLoggingCtx.organizationId = organizationId;

    await assertCan({ type: "user", id: ctx.user?.id ?? "" }, "workspace.write", {
      type: "workspace",
      id: workspaceId,
    });
    await applyRateLimit(rateLimitConfigs.actions.stateMutation, workspaceId);

    await checkAdvancedTargetingPermission(organizationId);

    const parsedFilters = ZSegmentFilters.safeParse(parsedInput.filters);

    if (!parsedFilters.success) {
      const errMsg =
        parsedFilters.error.issues.find((issue) => issue.code === "custom")?.message || "Invalid filters";
      throw new InvalidInputError(errMsg);
    }

    const userId = ctx.user?.id ?? "";
    if (parsedInput.surveyId) await assertCanWriteSurvey(userId, parsedInput.surveyId);
    await assertSurveyInteractionSurveyIds(
      parsedFilters.data,
      workspaceId,
      await getUserVisibleSurveyWhere(userId, organizationId)
    );
    // ENG-6870: and the surveys nested segment filters read.
    await assertSegmentSurveyFiltersVisible(
      parsedFilters.data,
      workspaceId,
      await resolveSurveyActorContext({ type: "user", id: userId }, organizationId)
    );

    const segment = await createSegment(parsedInput);

    // Set the segmentId in the context to be used in the audit log
    ctx.auditLoggingCtx.segmentId = segment.id;
    ctx.auditLoggingCtx.newObject = segment;

    capturePostHogEvent(
      ctx.user?.id ?? "",
      "segment_created",
      {
        organization_id: organizationId,
        workspace_id: workspaceId,
        is_private: parsedInput.isPrivate ?? false,
      },
      { organizationId, workspaceId }
    );

    return segment;
  })
);

const ZUpdateSegmentAction = z.object({
  segmentId: ZId,
  data: ZSegmentUpdateInput,
});

export const updateSegmentAction = authenticatedActionClient.inputSchema(ZUpdateSegmentAction).action(
  withAuditLogging("updated", "segment", async ({ ctx, parsedInput }) => {
    const organizationId = await getOrganizationIdFromSegmentId(parsedInput.segmentId);
    const segmentWorkspaceId = await getWorkspaceIdFromSegmentId(parsedInput.segmentId);
    await assertCan({ type: "user", id: ctx.user.id }, "workspace.write", {
      type: "workspace",
      id: segmentWorkspaceId,
    });
    await applyRateLimit(rateLimitConfigs.actions.stateMutation, segmentWorkspaceId);

    await checkAdvancedTargetingPermission(organizationId);

    // ENG-1920: the surveys are connected to the segment by id alone, so ensure every survey
    // belongs to the segment's workspace — otherwise a caller could re-point another tenant's
    // survey to their segment. A single batched lookup avoids fanning out a query per survey id
    // over the caller-controlled array; an unknown id is absent from the map and thus rejected.
    if (parsedInput.data.surveys && parsedInput.data.surveys.length > 0) {
      const surveyWorkspaceIdMap = await getSurveyWorkspaceIdMap(parsedInput.data.surveys);
      const allInSegmentWorkspace = parsedInput.data.surveys.every(
        (surveyId) => surveyWorkspaceIdMap.get(surveyId) === segmentWorkspaceId
      );
      if (!allInSegmentWorkspace) {
        throw new InvalidInputError("Survey and segment are not in the same workspace");
      }
    }
    const visibleSurveyWhere = await getUserVisibleSurveyWhere(ctx.user.id, organizationId);
    if (parsedInput.data.surveys?.length && Object.keys(visibleSurveyWhere).length > 0) {
      await assertSurveysInWorkspace(parsedInput.data.surveys, segmentWorkspaceId, visibleSurveyWhere);
    }

    const oldObject = await getSegment(parsedInput.segmentId);
    const actor = await resolveSurveyActorContext({ type: "user", id: ctx.user.id }, organizationId);
    // ENG-7556: a private segment is its survey's targeting, and the answer carries its filters.
    if (await isPrivateSegmentOfHiddenSurvey(oldObject, actor)) {
      throw new ResourceNotFoundError("segment", parsedInput.segmentId);
    }
    let data = parsedInput.data;
    const { filters } = parsedInput.data;
    if (filters) {
      // Only the ids the caller sent must be visible to them; the stored ones they could not see are
      // put back afterwards, since the editor never held them.
      await assertSurveyInteractionSurveyIds(filters, segmentWorkspaceId, visibleSurveyWhere);
      // ENG-6870: and the surveys nested segment filters read, where the edit adds them.
      await assertAddedSegmentSurveyFiltersVisible(
        filters,
        oldObject.filters,
        segmentWorkspaceId,
        actor,
        parsedInput.segmentId
      );
      const merged =
        Object.keys(visibleSurveyWhere).length > 0
          ? await restoreHiddenSegmentSurveyIds(
              filters,
              oldObject.filters,
              segmentWorkspaceId,
              visibleSurveyWhere
            )
          : filters;

      // The merged tree is what gets stored, so it is the one held to the bounds (at most 100 surveys
      // per filter, and so on).
      const parsedFilters = ZSegmentFilters.safeParse(merged);
      if (!parsedFilters.success) {
        const errMsg =
          parsedFilters.error.issues.find((issue) => issue.code === "custom")?.message || "Invalid filters";
        throw new InvalidInputError(errMsg);
      }

      await checkForRecursiveSegmentFilter(parsedFilters.data, parsedInput.segmentId);
      data = { ...parsedInput.data, filters: parsedFilters.data };
    }

    // ENG-6870: connecting a survey to the segment targets it with the whole tree, as attaching one
    // does (`assertCanTargetWithSegment`), so every survey the stored tree reads must be visible too.
    const connectedSurveyIds = new Set(oldObject.surveys);
    if (parsedInput.data.surveys?.some((surveyId) => !connectedSurveyIds.has(surveyId))) {
      await assertSegmentSurveyFiltersVisible(
        data.filters ?? oldObject.filters,
        segmentWorkspaceId,
        actor,
        parsedInput.segmentId
      );
    }

    const updated = await updateSegment(parsedInput.segmentId, data);

    ctx.auditLoggingCtx.segmentId = parsedInput.segmentId;
    ctx.auditLoggingCtx.organizationId = organizationId;
    ctx.auditLoggingCtx.oldObject = oldObject;
    ctx.auditLoggingCtx.newObject = updated;

    return updated;
  })
);

const ZLoadNewSegmentAction = z.object({
  surveyId: ZId,
  segmentId: ZId,
});

export const loadNewSegmentAction = authenticatedActionClient.inputSchema(ZLoadNewSegmentAction).action(
  withAuditLogging("updated", "survey", async ({ ctx, parsedInput }) => {
    const surveyWorkspaceId = await getWorkspaceIdFromSurveyId(parsedInput.surveyId);
    const segmentWorkspaceId = await getWorkspaceIdFromSegmentId(parsedInput.segmentId);

    if (surveyWorkspaceId !== segmentWorkspaceId) {
      throw new InvalidInputError("Segment and survey are not in the same workspace");
    }

    const organizationId = await getOrganizationIdFromSurveyId(parsedInput.surveyId);
    await assertCan({ type: "user", id: ctx.user.id }, "workspace.write", {
      type: "workspace",
      id: surveyWorkspaceId,
    });
    await applyRateLimit(rateLimitConfigs.actions.stateMutation, surveyWorkspaceId);

    await checkAdvancedTargetingPermission(organizationId);
    await assertCanWriteSurvey(ctx.user.id, parsedInput.surveyId);
    await assertCanTargetWithSegment(ctx.user.id, organizationId, parsedInput.segmentId);

    ctx.auditLoggingCtx.organizationId = organizationId;
    ctx.auditLoggingCtx.surveyId = parsedInput.surveyId;
    const result = await loadNewSegmentInSurvey(parsedInput.surveyId, parsedInput.segmentId);
    ctx.auditLoggingCtx.newObject = result;
    return result;
  })
);

const ZCloneSegmentAction = z.object({
  segmentId: ZId,
  surveyId: ZId,
});

export const cloneSegmentAction = authenticatedActionClient.inputSchema(ZCloneSegmentAction).action(
  withAuditLogging("created", "segment", async ({ ctx, parsedInput }) => {
    const surveyWorkspaceId = await getWorkspaceIdFromSurveyId(parsedInput.surveyId);
    const segmentWorkspaceId = await getWorkspaceIdFromSegmentId(parsedInput.segmentId);

    if (surveyWorkspaceId !== segmentWorkspaceId) {
      throw new Error("Segment and survey are not in the same workspace");
    }

    const organizationId = await getOrganizationIdFromSurveyId(parsedInput.surveyId);

    await assertCan({ type: "user", id: ctx.user.id }, "workspace.write", {
      type: "workspace",
      id: surveyWorkspaceId,
    });
    await applyRateLimit(rateLimitConfigs.actions.stateMutation, surveyWorkspaceId);

    await checkAdvancedTargetingPermission(organizationId);
    await assertCanWriteSurvey(ctx.user.id, parsedInput.surveyId);
    await assertCanTargetWithSegment(ctx.user.id, organizationId, parsedInput.segmentId);

    ctx.auditLoggingCtx.organizationId = organizationId;
    ctx.auditLoggingCtx.segmentId = parsedInput.segmentId;

    const result = await cloneSegment(parsedInput.segmentId, parsedInput.surveyId);
    ctx.auditLoggingCtx.newObject = result;
    return result;
  })
);

const ZDeleteSegmentAction = z.object({
  segmentId: ZId,
});

export const deleteSegmentAction = authenticatedActionClient.inputSchema(ZDeleteSegmentAction).action(
  withAuditLogging("deleted", "segment", async ({ ctx, parsedInput }) => {
    const organizationId = await getOrganizationIdFromSegmentId(parsedInput.segmentId);
    const workspaceId = await getWorkspaceIdFromSegmentId(parsedInput.segmentId);

    await assertCan({ type: "user", id: ctx.user?.id ?? "" }, "workspace.write", {
      type: "workspace",
      id: workspaceId,
    });
    await applyRateLimit(rateLimitConfigs.actions.stateMutation, workspaceId);

    await checkAdvancedTargetingPermission(organizationId);

    ctx.auditLoggingCtx.segmentId = parsedInput.segmentId;
    ctx.auditLoggingCtx.oldObject = await getSegment(parsedInput.segmentId);
    ctx.auditLoggingCtx.organizationId = organizationId;

    return await deleteSegment(parsedInput.segmentId);
  })
);

const ZResetSegmentFiltersAction = z.object({
  surveyId: ZId,
});

export const resetSegmentFiltersAction = authenticatedActionClient
  .inputSchema(ZResetSegmentFiltersAction)
  .action(
    withAuditLogging("updated", "segment", async ({ ctx, parsedInput }) => {
      const organizationId = await getOrganizationIdFromSurveyId(parsedInput.surveyId);
      const workspaceId = await getWorkspaceIdFromSurveyId(parsedInput.surveyId);

      await assertCan({ type: "user", id: ctx.user.id }, "workspace.write", {
        type: "workspace",
        id: workspaceId,
      });
      await applyRateLimit(rateLimitConfigs.actions.stateMutation, workspaceId);

      await checkAdvancedTargetingPermission(organizationId);
      await assertCanWriteSurvey(ctx.user.id, parsedInput.surveyId);

      ctx.auditLoggingCtx.organizationId = organizationId;

      const result = await resetSegmentInSurvey(parsedInput.surveyId);

      ctx.auditLoggingCtx.newObject = result;
      ctx.auditLoggingCtx.segmentId = result.id;

      return result;
    })
  );

const ZGetDistinctAttributeValuesAction = z.object({
  attributeKeyId: ZId,
});

export const getDistinctAttributeValuesAction = authenticatedActionClient
  .inputSchema(ZGetDistinctAttributeValuesAction)
  .action(async ({ ctx, parsedInput }) => {
    const workspaceId = await getWorkspaceIdFromContactAttributeKeyId(parsedInput.attributeKeyId);
    const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);

    await assertCan({ type: "user", id: ctx.user.id }, "workspace.read", {
      type: "workspace",
      id: workspaceId,
    });

    await checkAdvancedTargetingPermission(organizationId);

    return await getDistinctAttributeValues(parsedInput.attributeKeyId);
  });

const ZGetSurveysForSegmentFilterAction = z.object({
  workspaceId: ZId,
});

export const getSurveysForSegmentFilterAction = authenticatedActionClient
  .inputSchema(ZGetSurveysForSegmentFilterAction)
  .action(async ({ ctx, parsedInput }) => {
    const organizationId = await getOrganizationIdFromWorkspaceId(parsedInput.workspaceId);

    await assertCan({ type: "user", id: ctx.user.id }, "workspace.read", {
      type: "workspace",
      id: parsedInput.workspaceId,
    });

    await checkAdvancedTargetingPermission(organizationId);

    return await getSurveyRefsForWorkspace(
      parsedInput.workspaceId,
      await getUserVisibleSurveyWhere(ctx.user.id, organizationId)
    );
  });

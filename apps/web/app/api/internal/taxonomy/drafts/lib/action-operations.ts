import "server-only";
import type { z } from "zod";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TTopicDirectoryParams } from "@/app/api/v3/taxonomy/lib/topic-operations";
import { ZPrivateTopicJob } from "@/modules/ee/unify-feedback/topics-subtopics/lib/draft-contract";
import { requireTopicOrganizationAI } from "@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai";
import { decideTaxonomyDraft, getTaxonomyDraftReview } from "@/modules/hub/topic-drafts";
import { resumeTaxonomyJob } from "@/modules/hub/topic-jobs";
import type { ZDraftAction, ZResumeDraft } from "../schemas";
import { requireTopicDraftAccess } from "./access";
import { draftOperationError } from "./operations";

type TDraftActionParams = TTopicDirectoryParams & { draftId: string; body: z.infer<typeof ZDraftAction> };

export async function decideV3TaxonomyDraft(
  params: TDraftActionParams,
  decision: "apply" | "discard"
): Promise<Response> {
  try {
    const access = await requireTopicDraftAccess(params);
    if (!access.ok) return access.response;
    if (decision === "apply") {
      const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
      if (aiRefusal) return aiRefusal;
    }
    recordDraftDecisionAudit(params, access.organizationId, access.tenantId);
    const result = await decideTaxonomyDraft({
      tenantId: access.tenantId,
      actorId: access.actorId,
      draftId: params.draftId,
      decision,
      mutationId: params.body.mutationId,
      requestId: params.requestId,
    });
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic draft", resourceId: params.draftId },
      });
    return successResponse(result.data, {
      requestId: params.requestId,
      status: decision === "apply" ? 202 : 200,
    });
  } catch (error) {
    return draftOperationError(error, params, `taxonomy.drafts.${decision}`);
  }
}

export async function resumeV3TaxonomyDraft(
  params: Omit<TDraftActionParams, "body"> & { body: z.infer<typeof ZResumeDraft> }
): Promise<Response> {
  try {
    const access = await requireTopicDraftAccess(params);
    if (!access.ok) return access.response;
    const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
    if (aiRefusal) return aiRefusal;
    recordDraftDecisionAudit(params, access.organizationId, access.tenantId);
    // Derive the private job from its authoritative review; the caller cannot supply a job ID.
    const review = await getTaxonomyDraftReview(access.tenantId, params.draftId, params.requestId);
    if (review.error || !review.data)
      return hubErrorToProblemResponse(review.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic draft", resourceId: params.draftId },
      });
    const result = await resumeTaxonomyJob(
      access.tenantId,
      access.actorId,
      review.data.job.id,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    const { tenant_id: _tenant, ...job } = result.data;
    return successResponse(ZPrivateTopicJob.parse(job), { requestId: params.requestId, status: 202 });
  } catch (error) {
    return draftOperationError(error, params, "taxonomy.drafts.resume");
  }
}

const recordDraftDecisionAudit = (params: TDraftActionParams, organizationId: string, datasetId: string) => {
  if (!params.auditLog) return;
  params.auditLog.organizationId = organizationId;
  params.auditLog.targetId = params.draftId;
  params.auditLog.newObject = { datasetId, draftId: params.draftId, mutationId: params.body.mutationId };
};

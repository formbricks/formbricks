import "server-only";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import {
  type TTopicDraft,
  type TTopicDraftReview,
  ZTopicDraft,
  ZTopicDraftReview,
} from "@/modules/ee/unify-feedback/topics-subtopics/lib/draft-contract";
import { getHubClient } from "./hub-client";
import { ZHubTopicJob } from "./topic-jobs";
import { projectTopicTree } from "./topic-tree";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

const ZHubDraft = ZTopicDraft.extend({ tenant_id: z.string() });
const ZHubReview = z.strictObject({
  requires_rebuild: z.boolean(),
  draft: ZHubDraft,
  job: ZHubTopicJob,
  tree: z
    .object({
      run: z.object({ id: z.uuid(), curation_revision: z.number().int().positive() }),
      root: z.unknown(),
    })
    .nullable(),
});

const readDraft = (input: unknown, tenantId: string): TTopicDraft => {
  const { tenant_id, ...draft } = ZHubDraft.parse(input);
  if (tenant_id !== tenantId) throw new Error("Hub returned another dataset's draft");
  return ZTopicDraft.parse(draft);
};

const readReview = (input: unknown, tenantId: string): TTopicDraftReview => {
  const wire = ZHubReview.parse(input);
  const draft = readDraft(wire.draft, tenantId);
  const { tenant_id, ...job } = wire.job;
  if (
    tenant_id !== tenantId ||
    job.id !== draft.job_id ||
    job.run_id !== draft.run_id ||
    (wire.tree && wire.tree.run.id !== draft.run_id)
  )
    throw new Error("Hub returned an inconsistent draft review");
  return ZTopicDraftReview.parse({
    requires_rebuild: wire.requires_rebuild,
    draft,
    job,
    tree: wire.tree
      ? projectTopicTree({
          tree_id: job.tree_id,
          run_id: draft.run_id,
          revision: wire.tree.run.curation_revision,
          root: wire.tree.root,
        })
      : null,
  });
};

export async function getCurrentTaxonomyDraft(
  tenantId: string,
  requestId: string
): Promise<HubResult<TTopicDraftReview | null>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: "/v1/taxonomy/drafts",
      query: { tenant_id: tenantId },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    return { data: readReview(data, tenantId), error: null };
  } catch (error) {
    if (getErrorStatus(error) === 404) return { data: null, error: null };
    logger.error(
      { requestId, tenantId, operation: "taxonomy.drafts.current", ...loggableError(error) },
      "Hub draft recovery failed"
    );
    return createHubResultFromError(error);
  }
}

export async function createTaxonomyDraft(
  tenantId: string,
  actorId: string,
  input: { treeId: string; expectedRevision: number; mutationId: string },
  requestId: string
): Promise<HubResult<TTopicDraft>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/drafts",
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        tree_id: input.treeId,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    return { data: readDraft(data, tenantId), error: null };
  } catch (error) {
    logger.error(
      { requestId, tenantId, operation: "taxonomy.drafts.create", ...loggableError(error) },
      "Hub Start over failed"
    );
    return createHubResultFromError(error);
  }
}

export async function getTaxonomyDraftReview(
  tenantId: string,
  draftId: string,
  requestId: string
): Promise<HubResult<TTopicDraftReview>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: "/v1/taxonomy/drafts/{draft_id}",
      path: { draft_id: draftId },
      query: { tenant_id: tenantId },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const review = readReview(data, tenantId);
    if (review.draft.id !== draftId) throw new Error("Hub returned another draft identity");
    return { data: review, error: null };
  } catch (error) {
    logger.error(
      { requestId, tenantId, draftId, operation: "taxonomy.drafts.review", ...loggableError(error) },
      "Hub draft review failed"
    );
    return createHubResultFromError(error);
  }
}

export async function decideTaxonomyDraft(input: {
  tenantId: string;
  actorId: string;
  draftId: string;
  decision: "apply" | "discard";
  mutationId: string;
  requestId: string;
}): Promise<HubResult<TTopicDraft>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url:
        input.decision === "apply"
          ? "/v1/taxonomy/drafts/{draft_id}/apply"
          : "/v1/taxonomy/drafts/{draft_id}/discard",
      path: { draft_id: input.draftId },
      body: { tenant_id: input.tenantId, actor_id: input.actorId, mutation_id: input.mutationId },
      headers: { "X-Request-ID": input.requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const draft = readDraft(data, input.tenantId);
    if (draft.id !== input.draftId) throw new Error("Hub returned another draft identity");
    return { data: draft, error: null };
  } catch (error) {
    logger.error(
      {
        requestId: input.requestId,
        tenantId: input.tenantId,
        draftId: input.draftId,
        operation: `taxonomy.drafts.${input.decision}`,
        ...loggableError(error),
      },
      "Hub draft decision failed"
    );
    return createHubResultFromError(error);
  }
}

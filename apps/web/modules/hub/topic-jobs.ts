import "server-only";
import { z } from "zod";
import {
  type RefreshTaxonomyRequestZodType,
  type ResumeTaxonomyRequestZodType,
  zTopicProcessingJob,
} from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

export const ZHubTopicJob = zTopicProcessingJob.extend({
  tenant_id: z.string(),
  kind: z.enum(["initial", "incoming", "refresh", "weekly", "draft", "draft_catchup"]),
});
export type THubTopicJob = z.infer<typeof ZHubTopicJob>;

/** Fixed operation; tenant and actor come from the application's current authorization. */
export async function refreshTaxonomy(
  tenantId: string,
  actorId: string,
  input: RefreshTaxonomyRequestZodType,
  requestId: string
): Promise<HubResult<THubTopicJob>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/refresh",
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
    const job = ZHubTopicJob.parse(data);
    if (job.tenant_id !== tenantId) throw new Error("Hub returned another dataset's job");
    return { data: job, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.refresh",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic Refresh failed"
    );
    return createHubResultFromError(error);
  }
}

export async function getTaxonomyJob(
  tenantId: string,
  jobId: string,
  requestId: string
): Promise<HubResult<THubTopicJob>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: "/v1/taxonomy/jobs/{job_id}",
      path: { job_id: jobId },
      query: { tenant_id: tenantId },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const job = ZHubTopicJob.parse(data);
    if (job.tenant_id !== tenantId || job.id !== jobId)
      throw new Error("Hub returned an inconsistent job identity");
    return { data: job, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        jobId,
        operation: "taxonomy.jobs.read",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic job read failed"
    );
    return createHubResultFromError(error);
  }
}

export async function resumeTaxonomyJob(
  tenantId: string,
  actorId: string,
  jobId: string,
  input: ResumeTaxonomyRequestZodType,
  requestId: string
): Promise<HubResult<THubTopicJob>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/jobs/{job_id}/resume",
      path: { job_id: jobId },
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const job = ZHubTopicJob.parse(data);
    if (job.tenant_id !== tenantId || job.id !== jobId)
      throw new Error("Hub returned an inconsistent job identity");
    return { data: job, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        jobId,
        operation: "taxonomy.jobs.resume",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic Resume failed"
    );
    return createHubResultFromError(error);
  }
}

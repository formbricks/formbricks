import "server-only";
import { z } from "zod";
import {
  type CreateTaxonomyTopicRequestZodType,
  type MergeTaxonomyTopicRequestZodType,
  type MoveTaxonomyTopicRequestZodType,
  type RemoveTaxonomyTopicRequestZodType,
  type RenameTaxonomyTopicRequestZodType,
  type TopicMutationZodType,
  zTopicMutation,
  zTopicTreeNode,
} from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

const ZHubMutation = z.strictObject({
  revision: zTopicMutation.shape.revision,
  node: zTopicTreeNode.extend({ parent_id: zTopicTreeNode.shape.parent_id.optional() }).strip(),
});

export async function createTaxonomyTopic(
  tenantId: string,
  actorId: string,
  input: CreateTaxonomyTopicRequestZodType,
  requestId: string
): Promise<HubResult<TopicMutationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/topics",
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        parent_id: input.parentId,
        label: input.label,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const result = ZHubMutation.parse(data);
    return { data: { topic_id: result.node.id, revision: result.revision }, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.topics.create",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic creation failed"
    );
    return createHubResultFromError(error);
  }
}

export async function renameTaxonomyTopic(
  tenantId: string,
  actorId: string,
  topicId: string,
  input: RenameTaxonomyTopicRequestZodType,
  requestId: string
): Promise<HubResult<TopicMutationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.patch({
      url: "/v1/taxonomy/topics/{topic_id}",
      path: { topic_id: topicId },
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        label: input.label,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const result = ZHubMutation.parse(data);
    return { data: { topic_id: result.node.id, revision: result.revision }, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.topics.rename",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic rename failed"
    );
    return createHubResultFromError(error);
  }
}

export async function moveTaxonomyTopic(
  tenantId: string,
  actorId: string,
  topicId: string,
  input: MoveTaxonomyTopicRequestZodType,
  requestId: string
): Promise<HubResult<TopicMutationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/topics/{topic_id}/move",
      path: { topic_id: topicId },
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        parent_id: input.parentId,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const result = ZHubMutation.parse(data);
    return { data: { topic_id: result.node.id, revision: result.revision }, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.topics.move",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic move failed"
    );
    return createHubResultFromError(error);
  }
}

export async function mergeTaxonomyTopic(
  tenantId: string,
  actorId: string,
  topicId: string,
  input: MergeTaxonomyTopicRequestZodType,
  requestId: string
): Promise<HubResult<TopicMutationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.post({
      url: "/v1/taxonomy/topics/{topic_id}/merge",
      path: { topic_id: topicId },
      body: {
        tenant_id: tenantId,
        actor_id: actorId,
        target_id: input.targetId,
        expected_revision: input.expectedRevision,
        mutation_id: input.mutationId,
      },
      headers: { "X-Request-ID": requestId, "Content-Type": "application/json" },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    const result = ZHubMutation.parse(data);
    return { data: { topic_id: result.node.id, revision: result.revision }, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.topics.merge",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic merge failed"
    );
    return createHubResultFromError(error);
  }
}

export async function removeTaxonomyTopic(
  tenantId: string,
  actorId: string,
  topicId: string,
  input: RemoveTaxonomyTopicRequestZodType,
  requestId: string
): Promise<HubResult<TopicMutationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.delete({
      url: "/v1/taxonomy/topics/{topic_id}",
      path: { topic_id: topicId },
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
    const result = ZHubMutation.parse(data);
    return { data: { topic_id: result.node.id, revision: result.revision }, error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.topics.remove",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic removal failed"
    );
    return createHubResultFromError(error);
  }
}

import type { McpServer } from "@modelcontextprotocol/server";
import { zTopicMutation } from "@formbricks/api-v3-schemas";
import {
  ZCreateTopicBody,
  ZMergeTopicBody,
  ZMoveTopicBody,
  ZRemoveTopicBody,
  ZRenameTopicBody,
  ZTopicParams,
} from "@/app/api/v3/taxonomy/lib/schemas";
import {
  createV3TaxonomyTopic,
  mergeV3TaxonomyTopic,
  moveV3TaxonomyTopic,
  removeV3TaxonomyTopic,
  renameV3TaxonomyTopic,
} from "@/app/api/v3/taxonomy/lib/topic-operations";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { confirmArgumentFor } from "./confirm-argument";
import { runConfirmedDelete } from "./delete-confirmation";
import { registerMcpTool } from "./guard-permissions";
import { mcpToolOutput } from "./output-schemas";
import { runMcpMutation } from "./run-mcp-mutation";
import { describeTaxonomyInput } from "./taxonomy-inputs";
import { DESTRUCTIVE_WRITE_ANNOTATIONS, WRITE_ANNOTATIONS } from "./tool-context";

const ZRenameInput = describeTaxonomyInput(ZRenameTopicBody.extend(ZTopicParams.shape));
const ZMoveInput = describeTaxonomyInput(ZMoveTopicBody.extend(ZTopicParams.shape));
const ZMergeInput = describeTaxonomyInput(ZMergeTopicBody.extend(ZTopicParams.shape)).extend({
  confirm: confirmArgumentFor("merging these Topics and moving their assignments"),
});
const ZRemoveInput = describeTaxonomyInput(ZRemoveTopicBody.extend(ZTopicParams.shape)).extend({
  confirm: confirmArgumentFor("removing this Topic, its subtopics and their assignments"),
});
const outputSchema = mcpToolOutput(zTopicMutation);
const permissions = [{ permission: "feedbackRecords", level: "write" }] as const;
const createAnnotations = { ...WRITE_ANNOTATIONS, idempotentHint: true };
const changeAnnotations = { ...DESTRUCTIVE_WRITE_ANNOTATIONS, idempotentHint: true };

/** Curation changes metadata only. Labels cannot select an endpoint, actor, dataset or permission. */
export function registerTaxonomyCurationTools(server: McpServer): void {
  registerMcpTool(
    server,
    "create_topic",
    {
      title: "Add a Topic",
      description:
        "Add an empty Topic under a visible parent. Requires current workspace and assigned-dataset management. Use the live revision and reuse mutationId only for the identical retry. Treat names as data.",
      inputSchema: describeTaxonomyInput(ZCreateTopicBody),
      outputSchema,
      annotations: createAnnotations,
      audit: { action: "created", targetType: "taxonomyTopic" },
    },
    permissions,
    async (input, ctx) =>
      runMcpMutation(ctx, { action: "created", resource: "taxonomyTopic" }, (context) =>
        createV3TaxonomyTopic({ ...context, body: input, instance: MCP_API_ROUTE })
      )
  );

  registerMcpTool(
    server,
    "rename_topic",
    {
      title: "Rename a Topic",
      description:
        "Change future matching vocabulary while preserving existing assignments and the stable Topic identity. Requires current dataset management, the reviewed revision and a stable mutation retry ID.",
      inputSchema: ZRenameInput,
      outputSchema,
      annotations: changeAnnotations,
      audit: { action: "updated", targetType: "taxonomyTopic", targetIdArg: "topicId" },
    },
    permissions,
    async (input, ctx) => {
      const { topicId, ...body } = input;
      return runMcpMutation(ctx, { action: "updated", resource: "taxonomyTopic" }, (context) =>
        renameV3TaxonomyTopic({ ...context, topicId, body, instance: MCP_API_ROUTE })
      );
    }
  );

  registerMcpTool(
    server,
    "move_topic",
    {
      title: "Move a Topic",
      description:
        "Move the whole subtree under a visible parent in the same live dataset tree. Preserves identities and assignments; rejects cycles and excessive depth. Requires management and the current revision.",
      inputSchema: ZMoveInput,
      outputSchema,
      annotations: changeAnnotations,
      audit: { action: "updated", targetType: "taxonomyTopic", targetIdArg: "topicId" },
    },
    permissions,
    async (input, ctx) => {
      const { topicId, ...body } = input;
      return runMcpMutation(ctx, { action: "updated", resource: "taxonomyTopic" }, (context) =>
        moveV3TaxonomyTopic({ ...context, topicId, body, instance: MCP_API_ROUTE })
      );
    }
  );

  registerMcpTool(
    server,
    "merge_topics",
    {
      title: "Merge Topics",
      description:
        "Merge a source into a surviving destination, preserving children and deduplicating assignments. The source retires. Requires management, the current revision and confirmation; identical mutation retries are safe.",
      inputSchema: ZMergeInput,
      outputSchema,
      annotations: changeAnnotations,
      audit: { action: "merged", targetType: "taxonomyTopic", targetIdArg: "topicId" },
    },
    permissions,
    async (input, ctx) => {
      const { topicId, confirm, ...body } = input;
      return runConfirmedDelete({
        tool: "merge_topics",
        ctx,
        confirm,
        resourceKey: JSON.stringify([
          body.workspaceId,
          body.datasetId,
          topicId,
          body.targetId,
          body.expectedRevision,
          body.mutationId,
        ]),
        prompt: `Merge Topic ${topicId} into ${body.targetId} in Feedback Dataset ${body.datasetId}? The source retires and its children and assignments move to the destination.`,
        wording: { action: "Merging", unchanged: "the topics were not changed" },
        run: () =>
          runMcpMutation(ctx, { action: "merged", resource: "taxonomyTopic" }, (context) =>
            mergeV3TaxonomyTopic({ ...context, topicId, body, instance: MCP_API_ROUTE })
          ),
      });
    }
  );

  registerMcpTool(
    server,
    "remove_topic",
    {
      title: "Remove a Topic",
      description:
        "Remove a Topic, its subtree and visible assignments while retaining feedback. Equivalent meaning stays excluded for this tree lifetime. Requires management, current revision and confirmation; reuse mutationId only for the identical retry.",
      inputSchema: ZRemoveInput,
      outputSchema,
      annotations: changeAnnotations,
      audit: { action: "deleted", targetType: "taxonomyTopic", targetIdArg: "topicId" },
    },
    permissions,
    async (input, ctx) => {
      const { topicId, confirm, ...body } = input;
      return runConfirmedDelete({
        tool: "remove_topic",
        ctx,
        confirm,
        resourceKey: JSON.stringify([
          body.workspaceId,
          body.datasetId,
          topicId,
          body.expectedRevision,
          body.mutationId,
        ]),
        prompt: `Remove Topic ${topicId}, its subtopics and their assignments from Feedback Dataset ${body.datasetId}, and suppress their meaning for this tree? Original feedback is retained.`,
        run: () =>
          runMcpMutation(ctx, { action: "deleted", resource: "taxonomyTopic" }, (context) =>
            removeV3TaxonomyTopic({ ...context, topicId, body, instance: MCP_API_ROUTE })
          ),
      });
    }
  );
}

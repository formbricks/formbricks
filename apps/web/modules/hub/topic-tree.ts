import "server-only";
import { z } from "zod";
import { type TopicTreeZodType, zTopicTree, zTopicTreeNode } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

// Hub owns the recursive wire shape. Public metadata types and limits come from the generated contract.
const ZHubTree = z.strictObject({
  tree_id: zTopicTree.shape.tree_id,
  run_id: zTopicTree.shape.run_id,
  revision: zTopicTree.shape.revision,
  root: z.unknown(),
});
const ZHubNode = zTopicTreeNode
  .extend({
    parent_id: zTopicTreeNode.shape.parent_id.optional(),
    run_id: zTopicTree.shape.run_id,
    children: z.array(z.unknown()).optional(),
  })
  .strip();

type TTreeEntry = { value: unknown; parentId: string | null; level: number };

/** Preserve every visible node while rejecting mixed-run, duplicate or inconsistent hierarchies. */
export const projectTopicTree = (input: unknown): TopicTreeZodType => {
  const tree = ZHubTree.parse(input);
  const nodes: TopicTreeZodType["nodes"] = [];
  const pending: TTreeEntry[] = [{ value: tree.root, parentId: null, level: 0 }];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (!entry) break;
    const node = ZHubNode.parse(entry.value);
    const parentId = node.parent_id ?? null;
    if (
      seen.has(node.id) ||
      node.run_id !== tree.run_id ||
      parentId !== entry.parentId ||
      node.level !== entry.level ||
      (entry.level === 0 ? node.id !== tree.tree_id || node.node_type !== "root" : node.node_type === "root")
    ) {
      throw new Error("Hub returned an inconsistent Topic tree");
    }
    seen.add(node.id);
    nodes.push({
      id: node.id,
      parent_id: parentId,
      label: node.label,
      node_type: node.node_type,
      level: node.level,
      sort_order: node.sort_order,
    });
    for (const child of (node.children ?? []).toReversed()) {
      pending.push({ value: child, parentId: node.id, level: node.level + 1 });
    }
  }
  return zTopicTree.parse({ tree_id: tree.tree_id, run_id: tree.run_id, revision: tree.revision, nodes });
};

/** The released SDK supplies authentication, bounded retries and timeouts for the fixed Hub operation. */
export async function getTaxonomyTopicTree(
  tenantId: string,
  requestId: string
): Promise<HubResult<TopicTreeZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: "/v1/taxonomy/topics",
      query: { tenant_id: tenantId },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    return { data: projectTopicTree(data), error: null };
  } catch (error) {
    const hubStatus = getErrorStatus(error);
    const fields = {
      requestId,
      tenantId,
      operation: "taxonomy.topics.read",
      hubStatus,
      ...loggableError(error),
    };
    if (hubStatus === 404) logger.debug(fields, "Hub Topic tree not found");
    else logger.error(fields, "Hub Topic tree read failed");
    return createHubResultFromError(error);
  }
}

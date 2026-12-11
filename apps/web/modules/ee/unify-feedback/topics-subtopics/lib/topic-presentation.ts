import type { TopicTreeNodeZodType, TopicTreeZodType } from "@formbricks/api-v3-schemas";
import type { TTopicAction } from "./topics-api-client";

export const MAX_TOPIC_LEVEL = 4;

/** Current paths come from the complete current roster, never historical matching labels. */
export const topicPaths = (tree: TopicTreeZodType) => {
  const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
  return new Map(
    tree.nodes.map((node) => {
      const labels: string[] = [];
      let current: TopicTreeNodeZodType | undefined = node;
      while (current && current.node_type !== "root") {
        labels.unshift(current.label);
        current = current.parent_id ? nodes.get(current.parent_id) : undefined;
      }
      return [node.id, labels.join(" / ")];
    })
  );
};

export const topicDestinations = (
  tree: TopicTreeZodType,
  selection: { action: TTopicAction; topicId: string }
) => {
  const nodes = new Map(tree.nodes.map((item) => [item.id, item]));
  const source = nodes.get(selection.topicId);
  const blocked = new Set([selection.topicId]);
  let subtreeHeight = 0;
  if (selection.action !== "add")
    for (const item of tree.nodes) {
      let parent = item.parent_id;
      while (parent) {
        if (parent === selection.topicId) {
          blocked.add(item.id);
          subtreeHeight = Math.max(subtreeHeight, item.level - (source?.level ?? 0));
          break;
        }
        parent = nodes.get(parent)?.parent_id ?? null;
      }
    }
  return tree.nodes.filter((item) => {
    if (selection.action !== "add" && blocked.has(item.id)) return false;
    if (selection.action === "merge")
      return item.node_type !== "root" && item.level + subtreeHeight <= MAX_TOPIC_LEVEL;
    return item.level + 1 + (selection.action === "move" ? subtreeHeight : 0) <= MAX_TOPIC_LEVEL;
  });
};

export const buildTopicTreeView = (tree: TopicTreeZodType, search: string) => {
  const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
  const children = new Map<string, string[]>();
  for (const node of tree.nodes)
    if (node.parent_id) {
      const siblings = children.get(node.parent_id) ?? [];
      siblings.push(node.id);
      children.set(node.parent_id, siblings);
    }
  const visible = new Set<string>();
  const query = search.trim().toLocaleLowerCase();
  for (const node of tree.nodes) {
    if (!query || node.node_type === "root" || !node.label.toLocaleLowerCase().includes(query)) continue;
    let current: TopicTreeNodeZodType | undefined = node;
    while (current) {
      visible.add(current.id);
      current = current.parent_id ? nodes.get(current.parent_id) : undefined;
    }
  }
  return { nodes, children, visible, searching: Boolean(query), paths: topicPaths(tree) };
};
export type TTopicTreeView = ReturnType<typeof buildTopicTreeView>;

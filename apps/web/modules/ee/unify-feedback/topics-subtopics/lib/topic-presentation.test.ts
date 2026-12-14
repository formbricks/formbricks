import { describe, expect, test } from "vitest";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { topicDestinations } from "./topic-presentation";

const tree = {
  run_id: "10000000-0000-4000-8000-000000000001",
  tree_id: "root",
  revision: 1,
  nodes: [
    { id: "root", parent_id: null, label: "Root", node_type: "root", level: 0, sort_order: 0 },
    { id: "source", parent_id: "root", label: "Source", node_type: "branch", level: 1, sort_order: 0 },
    { id: "child", parent_id: "source", label: "Child", node_type: "branch", level: 2, sort_order: 0 },
    { id: "grandchild", parent_id: "child", label: "Grandchild", node_type: "leaf", level: 3, sort_order: 0 },
    { id: "p1", parent_id: "root", label: "Parent one", node_type: "branch", level: 1, sort_order: 1 },
    { id: "p2", parent_id: "p1", label: "Parent two", node_type: "branch", level: 2, sort_order: 0 },
    { id: "p3", parent_id: "p2", label: "Parent three", node_type: "leaf", level: 3, sort_order: 0 },
  ],
} satisfies TopicTreeZodType;

describe("Topic destination depth", () => {
  test("moves the whole subtree within four visible levels", () => {
    const ids = topicDestinations(tree, { action: "move", topicId: "source" }).map(({ id }) => id);
    expect(ids).toContain("p1");
    expect(ids).toContain("root");
    expect(ids).not.toContain("p2");
    expect(ids).not.toContain("p3");
    expect(ids).not.toContain("source");
    expect(ids).not.toContain("grandchild");
  });

  test("merges children at the destination's depth without exceeding four levels", () => {
    const ids = topicDestinations(tree, { action: "merge", topicId: "source" }).map(({ id }) => id);
    expect(ids).toContain("p2");
    expect(ids).not.toContain("p3");
    expect(ids).not.toContain("root");
    expect(ids).not.toContain("child");
  });

  test("a former terminal Topic can gain children when depth permits", () => {
    const ids = topicDestinations(tree, { action: "add", topicId: "p3" }).map(({ id }) => id);
    expect(ids).toContain("p3");
  });
});

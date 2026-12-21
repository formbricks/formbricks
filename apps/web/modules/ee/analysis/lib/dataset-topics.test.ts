import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TaxonomyNode } from "@/modules/hub/types";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { collectTopicLabels, getDatasetTopics, invalidateDatasetTopics } from "./dataset-topics";

const mocks = vi.hoisted(() => ({
  getIsTopicLabelingEnabled: vi.fn(),
  getActiveTaxonomyTree: vi.fn(),
  withCache: vi.fn(),
  del: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement", () => ({
  getIsTopicLabelingEnabled: mocks.getIsTopicLabelingEnabled,
}));
vi.mock("@/modules/hub/service", () => ({ getActiveTaxonomyTree: mocks.getActiveTaxonomyTree }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: mocks.withCache, del: mocks.del } }));
vi.mock("@formbricks/logger", () => ({ logger: { warn: mocks.warn } }));

let nextId = 0;
const node = (
  nodeType: TaxonomyNode["node_type"],
  label: string,
  children: TaxonomyNode[] = [],
  extra: Partial<TaxonomyNode> = {}
): TaxonomyNode => ({
  id: `node-${String(nextId++)}`,
  run_id: "run-1",
  node_type: nodeType,
  label,
  level: 0,
  sort_order: 0,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  children,
  ...extra,
});
const leaf = (label: string, extra: Partial<TaxonomyNode> = {}) => node("leaf", label, [], extra);
/** A topic with its subtopics, each holding one level-3 node and the given leaves. */
const topic = (label: string, subtopics: Record<string, TaxonomyNode[]>, extra: Partial<TaxonomyNode> = {}) =>
  node(
    "branch",
    label,
    Object.entries(subtopics).map(([subtopic, leaves]) =>
      node("branch", subtopic, [node("branch", `${subtopic} detail`, leaves)])
    ),
    extra
  );
const removed = { removed_at: "2026-11-02T00:00:00Z" };

const SCOPE = { datasetId: "dir-1", organizationId: "org-1" };

describe("collectTopicLabels", () => {
  test("lists level-1 topics and level-2 subtopics, written 'Topic › Subtopic', sorted", () => {
    const root = node("root", "Feedback", [
      topic("Login", { "Password reset": [leaf("Reset email")] }),
      topic("Billing", { Refunds: [leaf("Late refund")], Invoices: [leaf("Wrong VAT")] }),
    ]);

    expect(collectTopicLabels(root)).toEqual({
      topics: ["Billing", "Login"],
      subtopics: ["Billing › Invoices", "Billing › Refunds", "Login › Password reset"],
    });
  });

  test("leaves out removed nodes, and everything under them", () => {
    const root = node("root", "Feedback", [
      topic("Billing", { Refunds: [leaf("Late refund")] }, removed),
      node("branch", "Login", [
        node("branch", "Password reset", [leaf("Reset email")]),
        node("branch", "Lockout", [leaf("Locked")], removed),
      ]),
      topic("Shipping", { Delays: [leaf("Late parcel")] }),
    ]);

    expect(collectTopicLabels(root)).toEqual({
      topics: ["Login", "Shipping"],
      subtopics: ["Login › Password reset", "Shipping › Delays"],
    });
  });

  test("lists a topic or subtopic that is a leaf, or has nothing below it: Hub assigns records to any topic", () => {
    const root = node("root", "Feedback", [
      leaf("Pricing"),
      node("branch", "Billing", [leaf("Refunds"), node("branch", "Invoices")]),
      node("branch", "Made by hand"),
    ]);

    expect(collectTopicLabels(root)).toEqual({
      topics: ["Billing", "Made by hand", "Pricing"],
      subtopics: ["Billing › Invoices", "Billing › Refunds"],
    });
  });

  test("leaves out the outlier leaf, even after it was renamed, but keeps every branch", () => {
    const root = node("root", "Feedback", [
      topic("Uncategorized", { "Uncategorized Feedback": [leaf("Uncategorized Feedback")] }),
      leaf("Uncategorized Feedback"),
      topic("Other", {
        Misc: [leaf("Odds and ends", { original_label: "Uncategorized Feedback" })],
        Shipping: [leaf("Late parcel"), leaf("Uncategorized Feedback")],
      }),
    ]);

    // A record assigned to a branch is no outlier and shows the branch, so the branches stay, those the
    // taxonomy service made for the outliers included (here a level-2 branch named like the leaf). Only the
    // outlier leaves go.
    expect(collectTopicLabels(root)).toEqual({
      topics: ["Other", "Uncategorized"],
      subtopics: ["Other › Misc", "Other › Shipping", "Uncategorized › Uncategorized Feedback"],
    });
  });

  test("has no labels without a tree", () => {
    expect(collectTopicLabels(null)).toEqual({ topics: [], subtopics: [] });
  });
});

describe("getDatasetTopics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getIsTopicLabelingEnabled.mockResolvedValue(true);
    mocks.withCache.mockImplementation((fn: () => Promise<unknown>) => fn());
  });

  test("answers the active directory taxonomy's labels, cached per directory for a minute", async () => {
    mocks.getActiveTaxonomyTree.mockResolvedValue({
      data: { run: {}, root: node("root", "Feedback", [topic("Billing", { Refunds: [leaf("x")] })]) },
      error: null,
    });

    await expect(getDatasetTopics(SCOPE)).resolves.toEqual({
      status: "active",
      labels: { topics: ["Billing"], subtopics: ["Billing › Refunds"] },
    });
    expect(mocks.getActiveTaxonomyTree).toHaveBeenCalledWith({ tenant_id: "dir-1", scope_type: "directory" });
    expect(mocks.withCache).toHaveBeenCalledWith(
      expect.any(Function),
      "fb:hub:dir-1:directory_topic_labels",
      60_000
    );
  });

  test("is forbidden without the Topics entitlement, the gate every taxonomy read uses, and does not ask Hub", async () => {
    mocks.getIsTopicLabelingEnabled.mockResolvedValue(false);

    await expect(getDatasetTopics(SCOPE)).resolves.toEqual({ status: "forbidden" });
    expect(mocks.getActiveTaxonomyTree).not.toHaveBeenCalled();
  });

  test.each([
    ["no active taxonomy", { status: 404, message: "404 not found" }],
    ["Hub not set up on this deployment", { ...NO_CONFIG_ERROR }],
  ])("is inactive with %s", async (_label, error) => {
    mocks.getActiveTaxonomyTree.mockResolvedValue({ data: null, error });

    await expect(getDatasetTopics(SCOPE)).resolves.toEqual({ status: "inactive" });
  });

  test.each([
    ["a Hub error", { status: 500, message: "500 boom" }],
    // No status, like a missing config, but a dead socket rather than a switched-off Hub.
    ["an unreachable Hub", { status: 0, message: "fetch failed" }],
  ])("is unavailable on %s, which is not cached", async (_label, error) => {
    let cachedValue: unknown;
    mocks.withCache.mockImplementation(async (fn: () => Promise<unknown>) => {
      cachedValue = await fn();
      return cachedValue;
    });
    mocks.getActiveTaxonomyTree.mockResolvedValue({ data: null, error });

    await expect(getDatasetTopics(SCOPE)).resolves.toEqual({ status: "unavailable" });
    expect(cachedValue).toBeUndefined();
  });
});

describe("invalidateDatasetTopics", () => {
  test("drops the directory's cached labels", async () => {
    mocks.del.mockResolvedValue({ ok: true, data: undefined });

    await invalidateDatasetTopics("dir-1");
    expect(mocks.del).toHaveBeenCalledWith(["fb:hub:dir-1:directory_topic_labels"]);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  test.each([
    ["reports a failure", () => mocks.del.mockResolvedValue({ ok: false, error: { code: "redis_error" } })],
    ["throws", () => mocks.del.mockRejectedValue(new Error("connection reset"))],
  ])("logs, and does not throw, when the cache %s", async (_label, arrange) => {
    mocks.warn.mockClear();
    arrange();

    await expect(invalidateDatasetTopics("dir-1")).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ datasetId: "dir-1" }),
      expect.stringContaining("cached topic labels")
    );
  });
});

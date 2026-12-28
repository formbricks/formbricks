import { beforeEach, describe, expect, test, vi } from "vitest";
import { invalidateDatasetTopics } from "@/modules/ee/analysis/lib/dataset-topics";
import {
  createTaxonomyTopic,
  mergeTaxonomyTopic,
  moveTaxonomyTopic,
  removeTaxonomyTopic,
  renameTaxonomyTopic,
} from "@/modules/hub/topic-mutations";
import {
  createV3TaxonomyTopic,
  mergeV3TaxonomyTopic,
  moveV3TaxonomyTopic,
  removeV3TaxonomyTopic,
  renameV3TaxonomyTopic,
} from "./topic-operations";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({
  requireTopicDirectoryAccess: vi.fn(() =>
    Promise.resolve({ ok: true, tenantId: "dir-1", organizationId: "org-1" })
  ),
}));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: () => ({ type: "user", id: "user-1" }) }));
vi.mock("@/modules/ee/analysis/lib/dataset-topics", () => ({ invalidateDatasetTopics: vi.fn() }));
vi.mock("@/modules/hub/topic-mutations", () => ({
  createTaxonomyTopic: vi.fn(),
  renameTaxonomyTopic: vi.fn(),
  moveTaxonomyTopic: vi.fn(),
  mergeTaxonomyTopic: vi.fn(),
  removeTaxonomyTopic: vi.fn(),
}));
vi.mock("@/modules/hub/topic-tree", () => ({ getTaxonomyTopicTree: vi.fn() }));

const base = {
  authentication: { type: "apiKey" },
  requestId: "req-1",
  instance: "/api/v3/taxonomy/topics",
  topicId: "topic-1",
  body: { expectedRevision: 3, mutationId: "mutation-1" },
} as never;

// Each public topic change, with the Hub call it makes.
const CHANGES = [
  { name: "create", run: createV3TaxonomyTopic, hub: vi.mocked(createTaxonomyTopic) },
  { name: "rename", run: renameV3TaxonomyTopic, hub: vi.mocked(renameTaxonomyTopic) },
  { name: "move", run: moveV3TaxonomyTopic, hub: vi.mocked(moveTaxonomyTopic) },
  { name: "merge", run: mergeV3TaxonomyTopic, hub: vi.mocked(mergeTaxonomyTopic) },
  { name: "remove", run: removeV3TaxonomyTopic, hub: vi.mocked(removeTaxonomyTopic) },
];

describe("topic changes and the chart topic labels (ENG-6989)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test.each(CHANGES)("$name clears the dataset's cached topic labels once Hub applied it", async (change) => {
    change.hub.mockResolvedValue({ data: { topic_id: "topic-2", revision: 4 }, error: null });

    const response = await change.run(base);

    expect(response.status).toBeLessThan(300);
    expect(invalidateDatasetTopics).toHaveBeenCalledWith("dir-1");
  });

  test.each(CHANGES)("$name keeps them when Hub refused it", async (change) => {
    change.hub.mockResolvedValue({
      data: null,
      error: { status: 409, message: "Conflict", detail: "The topic tree changed" },
    });

    const response = await change.run(base);

    expect(response.status).toBe(409);
    expect(invalidateDatasetTopics).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { getDatasetChartFields } from "@/modules/ee/analysis/lib/dataset-chart-fields";
import { loadDatasetChartFields } from "./dataset-fields";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/ee/analysis/lib/dataset-chart-fields", () => ({ getDatasetChartFields: vi.fn() }));

const ACCESS = { workspaceId: "ws-1", organizationId: "org-1" } as never;
const USER = { user: { id: "user-1" } } as never;
const BY_TOPIC = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.topic"] };
const BY_SOURCE = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.sourceType"] };

describe("loadDatasetChartFields", () => {
  beforeEach(() => {
    vi.mocked(getDatasetChartFields).mockReset();
    vi.mocked(getDatasetChartFields).mockResolvedValue({ embeddedFields: [] });
  });

  test.each([
    ["a write naming a topic field", BY_TOPIC, true, true],
    ["a write naming none", BY_SOURCE, true, false],
    ["a saved chart's read naming one", BY_TOPIC, false, false],
  ])("loads the topics for %s: %s", async (_label, query, checkTopics, withTopics) => {
    await loadDatasetChartFields(USER, ACCESS, "dir-1", query, { checkTopics });

    expect(getDatasetChartFields).toHaveBeenCalledWith(
      {
        datasetId: "dir-1",
        workspaceId: "ws-1",
        organizationId: "org-1",
        actor: { type: "user", id: "user-1" },
      },
      { query, withTopics, withResponseTableQuestions: false }
    );
  });

  test("leaves the topics out by default", async () => {
    await loadDatasetChartFields(USER, ACCESS, "dir-1", BY_TOPIC);

    expect(vi.mocked(getDatasetChartFields).mock.calls[0][1]).toEqual({
      query: BY_TOPIC,
      withTopics: false,
      withResponseTableQuestions: false,
    });
  });

  test("loads a Response table's questions for a write, which names them, and not for a read (ENG-8564)", async () => {
    const table = { columns: [] };
    await loadDatasetChartFields(USER, ACCESS, "dir-1", table, { checkTopics: true });
    await loadDatasetChartFields(USER, ACCESS, "dir-1", table);

    expect(
      vi.mocked(getDatasetChartFields).mock.calls.map(([, options]) => options?.withResponseTableQuestions)
    ).toEqual([true, false]);
  });

  test("loads nothing without an actor", async () => {
    expect(
      await loadDatasetChartFields(null, ACCESS, "dir-1", BY_TOPIC, { checkTopics: true })
    ).toBeUndefined();
    expect(getDatasetChartFields).not.toHaveBeenCalled();
  });
});

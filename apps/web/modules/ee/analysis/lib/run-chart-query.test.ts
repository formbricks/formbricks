import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import { runChartQuery } from "./run-chart-query";

const mocks = vi.hoisted(() => ({ executeTenantScopedQuery: vi.fn() }));

vi.mock("@/modules/ee/analysis/api/lib/cube-client", () => ({
  executeTenantScopedQuery: mocks.executeTenantScopedQuery,
}));

const run = (query: TChartQuery) =>
  runChartQuery({
    query,
    datasetId: "dir-1",
    workspaceId: "ws-1",
    organizationId: "org-1",
    actor: { type: "user", id: "user-1" },
    source: "v3.charts.preview",
  });

describe("runChartQuery", () => {
  beforeEach(() => {
    mocks.executeTenantScopedQuery.mockReset();
  });

  test("runs a score by the response's topic narrowed to that score's answers (ENG-6989)", async () => {
    mocks.executeTenantScopedQuery.mockResolvedValue([
      { "FeedbackRecords.responseTopic": "Billing", "FeedbackRecords.npsScore": 20 },
    ]);
    const query: TChartQuery = {
      measures: ["FeedbackRecords.npsScore"],
      dimensions: ["FeedbackRecords.responseTopic"],
    };

    const result = await run(query);

    expect(mocks.executeTenantScopedQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          ...query,
          filters: [{ member: "FeedbackRecords.fieldType", operator: "equals", values: ["nps"] }],
        },
        feedbackDirectoryId: "dir-1",
      })
    );
    // Narrowing is execution only: the rows are read against the query as written.
    expect(result.effectiveQuery).toBe(query);
    expect(result.rows).toHaveLength(1);
  });

  test("runs a query without a response topic as it is", async () => {
    mocks.executeTenantScopedQuery.mockResolvedValue([]);
    const query: TChartQuery = {
      measures: ["FeedbackRecords.npsScore"],
      dimensions: ["FeedbackRecords.sourceType"],
    };

    await run(query);

    expect(mocks.executeTenantScopedQuery).toHaveBeenCalledWith(expect.objectContaining({ query }));
  });
});

import { describe, expect, test, vi } from "vitest";
import { CHART_FIELD_VALUES_STALE_MS, chartFieldValuesQuery } from "./chart-field-values-query";

vi.mock("@/modules/ee/analysis/lib/api-client", () => ({ listChartFieldValues: vi.fn() }));

const scope = { workspaceId: "ws-1", datasetId: "dir-1" };

describe("chartFieldValuesQuery", () => {
  test("reuses a field's values for a few minutes", () => {
    expect(chartFieldValuesQuery({ ...scope, field: "FeedbackRecords.sourceName" }).staleTime).toBe(
      CHART_FIELD_VALUES_STALE_MS
    );
  });

  test.each(["FeedbackRecords.topic", "FeedbackRecords.responseSubtopic"])(
    "reads %s's labels again each time, so a topic changed on the Topics page shows at once",
    (field) => {
      expect(chartFieldValuesQuery({ ...scope, field }).staleTime).toBe(0);
    }
  );
});

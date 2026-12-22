import {
  BY_SOURCE,
  COLLECTED_AT,
  access,
  context,
  datasetId,
  hourlyOver,
  internalWorkspaceId,
  organizationId,
  problemOf,
} from "./__mocks__/data-operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { acquireInFlightSlot } from "@/modules/core/rate-limit/in-flight";
import { CubeQueryError } from "@/modules/ee/analysis/api/lib/cube-client";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";
import { loadAuthorizedChart } from "./access";
import { getV3ChartData, runV3ChartQuery } from "./data-operations";
import { loadDatasetChartFields } from "./dataset-fields";
import type { TChartResourceRow } from "./service";

const chartId = "clch000000000000000000001";

describe("chart queries within budget", () => {
  beforeEach(() => {
    vi.mocked(applyRateLimit).mockResolvedValue(undefined as never);
    vi.mocked(acquireInFlightSlot).mockResolvedValue({
      allowed: true,
      slot: { key: "k", member: "m", released: false },
    });
    vi.mocked(requireDashboardsAccess).mockResolvedValue(access);
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(null);
    vi.mocked(runChartQuery).mockImplementation(({ query }) =>
      Promise.resolve({
        rows: [{ "FeedbackRecords.sourceName": "Web", "FeedbackRecords.count": 3 }],
        optionLabels: undefined as never,
        fieldLabels: { "FeedbackRecords.count": "Responses" },
        effectiveQuery: query,
      })
    );
  });

  describe("runV3ChartQuery with dashboard picks (C6)", () => {
    const run = (extraFilters: unknown[]) =>
      runV3ChartQuery({
        access: access,
        datasetId,
        type: "bar",
        query: BY_SOURCE,
        dateRange: undefined,
        source: "v3.dashboards.chartData",
        extraFilters: extraFilters as never,
        context,
      });

    test("runs the picks through the validator: a field the dataset lacks answers 422 naming picks, not 502", async () => {
      const response = await run([
        { member: "FeedbackRecords.ed_plan_64879f7d", operator: "equals", values: ["Pro"] },
      ]);

      expect(response.status).toBe(422);
      const body = (await response.json()) as { invalid_params: { name: string }[] };
      expect(body.invalid_params[0].name).toMatch(/^picks/);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("loads the dataset's fields for the picks too, so a pick on a rarer embedded key is known", async () => {
      const pick = { member: "FeedbackRecords.ed_plan_64879f7d", operator: "equals", values: ["Pro"] };
      await run([pick]);

      expect(loadDatasetChartFields).toHaveBeenCalledWith(
        context.authentication,
        access,
        datasetId,
        expect.objectContaining({ filters: [pick] }),
        // A saved chart's data is read without checking its topic fields against the taxonomy.
        { checkTopics: false }
      );
    });

    test("runs valid picks ANDed onto the saved filters", async () => {
      const pick = { member: "FeedbackRecords.sourceName", operator: "equals", values: ["Web"] };
      const response = await run([pick]);

      expect(response.status).toBe(200);
      expect(runChartQuery).toHaveBeenCalledWith(
        expect.objectContaining({ query: expect.objectContaining({ filters: [pick] }) })
      );
    });

    test("counts the saved filters and the picks together against MAX_FILTER_CONDITIONS: 422 naming picks", async () => {
      const conditions = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          member: "FeedbackRecords.sourceName",
          operator: "notEquals",
          values: [`s${index}`],
        }));
      const runOver = (saved: number, picks: number) =>
        runV3ChartQuery({
          access: access,
          datasetId,
          type: "bar",
          query: { ...BY_SOURCE, filters: conditions(saved) },
          dateRange: undefined,
          source: "v3.dashboards.chartData",
          extraFilters: conditions(picks),
          context,
        });

      // 20 + 5 is the cap: it runs.
      expect((await runOver(20, 5)).status).toBe(200);
      vi.mocked(runChartQuery).mockClear();

      // 20 saved and 10 picks each pass alone, but run as one query of 30.
      const response = await runOver(20, 10);
      expect(response.status).toBe(422);
      const body = (await response.json()) as {
        detail: string;
        invalid_params: { name: string; reason: string }[];
      };
      expect(body.detail).toBe("The filter picks are not valid");
      expect(body.invalid_params).toEqual([
        expect.objectContaining({
          name: "picks.filters",
          reason: expect.stringContaining("25 filter conditions"),
        }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });
  });

  describe("getV3ChartData", () => {
    const chartOf = (query: unknown, type = "bar") =>
      ({
        id: chartId,
        workspaceId: internalWorkspaceId,
        feedbackDirectoryId: datasetId,
        type,
        query,
      }) as TChartResourceRow;

    const read = (query: Record<string, string> = {}) =>
      getV3ChartData({ chartId, query: query, ...context });

    const RANGED = {
      measures: ["FeedbackRecords.count"],
      timeDimensions: [{ dimension: COLLECTED_AT, granularity: "week", dateRange: "last 90 days" }],
    };

    beforeEach(() => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({ row: chartOf(RANGED), access });
    });

    test("reads a saved topic chart without checking its topics, so it keeps running (ENG-6989)", async () => {
      const saved = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.topic"] };
      vi.mocked(loadAuthorizedChart).mockResolvedValue({ row: chartOf(saved), access });

      const response = await read();

      expect(response.status).toBe(200);
      expect(loadDatasetChartFields).toHaveBeenCalledWith(context.authentication, access, datasetId, saved, {
        checkTopics: false,
      });
    });

    test("runs the saved query on the chart's own dataset, in its workspace, as a data read", async () => {
      const response = await read();

      expect(response.status).toBe(200);
      expect(loadAuthorizedChart).toHaveBeenCalledWith(chartId, "read", context, {
        datasetPermission: "read",
      });
      expect(runChartQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          query: RANGED,
          datasetId,
          workspaceId: internalWorkspaceId,
          organizationId,
          source: "v3.charts.data",
        })
      );
    });

    test("replaces the saved range with a requested pair, and keeps it for all-time on a chart grouped by time", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({
        row: chartOf({
          ...RANGED,
          timeDimensions: [
            { dimension: COLLECTED_AT, granularity: "week", dateRange: ["2026-01-01", "2026-06-30"] },
          ],
        }),
        access,
      });

      await read({ from: "2025-12-01", to: "2026-01-31" });
      await read({ dateRange: "all-time" });

      expect(vi.mocked(runChartQuery).mock.calls.map(([run]) => run.query.timeDimensions)).toEqual([
        [{ dimension: COLLECTED_AT, granularity: "week", dateRange: ["2025-12-01", "2026-01-31"] }],
        [{ dimension: COLLECTED_AT, granularity: "week", dateRange: ["2026-01-01", "2026-06-30"] }],
      ]);
    });

    test("refuses a half-given pair, a preset mixed with a pair, or a bad date, naming the parameter", async () => {
      const invalidRanges: [Record<string, string>, string][] = [
        [{ from: "2026-01-01" }, "to"],
        [{ to: "2026-01-01" }, "from"],
        [{ from: "01/02/2026", to: "2026-01-03" }, "from"],
        [{ dateRange: "today", from: "2026-01-01", to: "2026-01-02" }, "dateRange"],
        [{ dateRange: "yesterday-ish" }, "dateRange"],
      ];
      for (const [query, name] of invalidRanges) {
        const response = await read(query);
        expect(response.status).toBe(422);
        const problem = await problemOf(response);
        expect(problem.detail).toBe("The date range is not valid");
        expect(problem.invalid_params?.map((param) => param.name)).toEqual([name]);
      }
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("still reads a saved chart whose range is one Cube reads itself, as older charts were saved", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({
        row: chartOf({
          ...RANGED,
          timeDimensions: [{ dimension: COLLECTED_AT, granularity: "week", dateRange: "last 3 months" }],
        }),
        access,
      });

      expect((await read()).status).toBe(200);
      expect(runChartQuery).toHaveBeenCalledTimes(1);
    });

    test("names a requested range too wide for the chart's granularity as dateRange", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({ row: chartOf(hourlyOver(undefined)), access });

      const response = await read({ from: "2025-01-01", to: "2026-12-31" });

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "dateRange", code: "limit_exceeded" }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("lets a requested range narrow a saved one too wide for the limit, and names the saved one otherwise", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({
        row: chartOf(hourlyOver(["2024-01-01", "2025-12-31"])),
        access,
      });

      expect((await read({ from: "2025-12-01", to: "2025-12-07" })).status).toBe(200);

      const unreplaced = await read();
      expect(unreplaced.status).toBe(422);
      expect((await problemOf(unreplaced)).invalid_params).toEqual([
        expect.objectContaining({ name: "query.timeDimensions[0].dateRange", code: "limit_exceeded" }),
      ]);
      expect(runChartQuery).toHaveBeenCalledTimes(1);
    });

    test("refuses a stored query the validator no longer accepts with 422", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValue({
        row: chartOf({ measures: ["FeedbackRecords.tenantId"] }),
        access,
      });

      const response = await read();

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params?.map((param) => param.name)).toEqual([
        "query.measures[0]",
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("runs nothing for a chart the caller cannot read, or whose dataset they cannot use", async () => {
      vi.mocked(loadAuthorizedChart).mockResolvedValueOnce(problemForbidden("req", undefined, "/"));
      expect((await read()).status).toBe(403);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("answers a Cube failure with 502 and anything else with 500", async () => {
      vi.mocked(runChartQuery).mockRejectedValueOnce(new CubeQueryError(false));
      const failed = await read();
      expect(failed.status).toBe(502);
      expect((await problemOf(failed)).code).toBe("bad_gateway");

      vi.mocked(loadAuthorizedChart).mockRejectedValueOnce(new Error("boom"));
      expect((await read()).status).toBe(500);
    });
  });
});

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
  resetDataOperationsMocks,
} from "./__mocks__/data-operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { acquireInFlightSlot, releaseInFlightSlot } from "@/modules/core/rate-limit/in-flight";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { CubeQueryError } from "@/modules/ee/analysis/api/lib/cube-client";
import { REQUESTED_DATE_RANGE_REASON } from "@/modules/ee/analysis/lib/chart-query-validator";
import { getDatasetTopics } from "@/modules/ee/analysis/lib/dataset-topics";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";
import { getV3ChartData, previewV3Chart } from "./data-operations";
import { loadDatasetChartFields } from "./dataset-fields";
import { listV3ChartFieldValues } from "./field-operations";
import { ZV3ChartData } from "./resources";

const workspaceId = "clws000000000000000000001";
const sentQuery = () => vi.mocked(runChartQuery).mock.calls[0][0].query;

describe("chart query budget", () => {
  test("preview, data and field values all spend from the chart-query bucket, per key, and stop at 429", async () => {
    const responses = [
      await previewV3Chart({
        body: {
          workspaceId: "clws000000000000000000001",
          datasetId: "clds000000000000000000001",
          type: "bar",
          query: {},
        },
        ...context,
      }),
      await getV3ChartData({ chartId: "clch000000000000000000001", query: {}, ...context }),
      await listV3ChartFieldValues({
        field: "FeedbackRecords.sourceName",
        query: { workspaceId: "clws000000000000000000001", datasetId: "clds000000000000000000001" },
        ...context,
      }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("30");
    }
    expect(vi.mocked(applyRateLimit).mock.calls).toEqual([
      [rateLimitConfigs.api.v3ChartQueries, "key_1"],
      [rateLimitConfigs.api.v3ChartQueries, "key_1"],
      [rateLimitConfigs.api.v3ChartQueries, "key_1"],
    ]);
    expect(requireDashboardsAccess).not.toHaveBeenCalled();
  });
});

describe("chart queries within budget", () => {
  beforeEach(resetDataOperationsMocks);

  describe("previewV3Chart", () => {
    const preview = (overrides: Record<string, unknown> = {}, authentication = context.authentication) =>
      previewV3Chart({
        body: { workspaceId, datasetId, type: "bar", query: BY_SOURCE, ...overrides } as never,
        ...context,
        authentication,
      });

    test("runs Cube in one of the caller's in-flight slots, and answers 429 without running when none is free", async () => {
      await preview();
      expect(acquireInFlightSlot).toHaveBeenCalledWith(rateLimitConfigs.api.v3ChartQueriesInFlight, "key_1");
      expect(releaseInFlightSlot).toHaveBeenCalledTimes(1);

      vi.mocked(runChartQuery).mockClear();
      vi.mocked(acquireInFlightSlot).mockResolvedValueOnce({ allowed: false });
      const busy = await preview();
      expect(busy.status).toBe(429);
      expect(busy.headers.get("Retry-After")).toBe("1");
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("previews a query with a relative range older charts were saved with, as the builder re-runs one", async () => {
      const response = await preview({
        query: {
          measures: ["FeedbackRecords.count"],
          timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange: "last 3 months" }],
        },
      });
      expect(response.status).toBe(200);
      expect(sentQuery().timeDimensions).toEqual([
        { dimension: COLLECTED_AT, granularity: "month", dateRange: "last 3 months" },
      ]);
    });

    test("holds an older chart's relative range to the bucket limit, as an explicit pair is", async () => {
      const response = await preview({
        query: {
          measures: ["FeedbackRecords.count"],
          timeDimensions: [{ dimension: COLLECTED_AT, granularity: "hour", dateRange: "last 999 years" }],
        },
      });
      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "query.timeDimensions[0].dateRange", code: "limit_exceeded" }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    describe("comparison of a big number with an earlier period (ENG-8562)", () => {
      const NPS = "FeedbackRecords.npsScore";
      const SENTIMENT = { member: "FeedbackRecords.sentiment", operator: "equals", values: ["positive"] };
      const compare = (overrides: Record<string, unknown> = {}) =>
        preview({
          type: "big_number",
          query: {
            measures: [NPS],
            filters: [SENTIMENT],
            timeDimensions: [{ dimension: COLLECTED_AT, dateRange: ["2026-12-01", "2026-12-25"] }],
          },
          config: { compareWith: "samePeriodLastYear" },
          ...overrides,
        });
      const comparisonOf = async (response: Response) =>
        z.object({ data: ZV3ChartData }).parse(await response.json()).data.comparison;
      const answerWith = (...rowsPerRun: Record<string, number | null>[]) => {
        for (const row of rowsPerRun) {
          vi.mocked(runChartQuery).mockResolvedValueOnce({ rows: [row], effectiveQuery: {} });
        }
      };

      test("runs the same query over the earlier dates and returns its value with both periods", async () => {
        answerWith({ [NPS]: 25 }, { [NPS]: 35, "FeedbackRecords.count": 90 });

        expect(await comparisonOf(await compare())).toEqual({
          compareWith: "samePeriodLastYear",
          earlierValue: 35,
          earlierPeriod: { from: "2025-12-01", to: "2025-12-25" },
          currentPeriod: { from: "2026-12-01", to: "2026-12-25" },
          timeZone: "UTC",
        });
        const [current, earlier] = vi.mocked(runChartQuery).mock.calls.map(([input]) => input);
        expect(earlier).toEqual({
          ...current,
          now: undefined,
          query: {
            ...current.query,
            measures: [NPS, "FeedbackRecords.count", "FeedbackRecords.npsCount"],
            timeDimensions: [{ dimension: COLLECTED_AT, dateRange: ["2025-12-01", "2025-12-25"] }],
          },
        });
        expect(earlier.query.filters).toEqual([SENTIMENT]);
      });

      test.each([
        ["nothing was collected", { "FeedbackRecords.count": 0, "FeedbackRecords.npsCount": 0 }],
        ["nobody answered the NPS question", { "FeedbackRecords.count": 12, "FeedbackRecords.npsCount": 0 }],
      ])("has no earlier value, rather than 0, where %s", async (_case, counts) => {
        const PROMOTERS = "FeedbackRecords.promoterCount";
        answerWith({ [PROMOTERS]: 20 }, { [PROMOTERS]: 0, ...counts });
        const response = await compare({
          query: {
            measures: [PROMOTERS],
            timeDimensions: [{ dimension: COLLECTED_AT, dateRange: ["2026-12-01", "2026-12-25"] }],
          },
        });
        expect((await comparisonOf(response))?.earlierValue).toBeNull();
      });

      test.each([
        ["no compareWith", { config: {} }],
        ["another chart type", { type: "bar" }],
        ["no date range", { query: { measures: [NPS] } }],
        ["all time asked for", { dateRange: "all-time" }],
      ])("is left out, and Cube asked once, with %s", async (_case, overrides) => {
        expect(await comparisonOf(await compare(overrides))).toBeUndefined();
        expect(runChartQuery).toHaveBeenCalledTimes(1);
      });

      test("follows a requested date range", async () => {
        const response = await compare({ dateRange: { from: "2026-12-10", to: "2026-12-14" } });
        expect((await comparisonOf(response))?.earlierPeriod).toEqual({
          from: "2025-12-10",
          to: "2025-12-14",
        });
      });
    });

    describe("Key drivers (ENG-8565)", () => {
      const TOPIC = "FeedbackRecords.responseTopic";
      const SENTIMENT = { member: "FeedbackRecords.sentiment", operator: "equals", values: ["positive"] };
      const counts = (answers: number, promoters: number, detractors: number) => ({
        "FeedbackRecords.npsCount": answers,
        "FeedbackRecords.promoterCount": promoters,
        "FeedbackRecords.detractorCount": detractors,
      });
      const drivers = (overrides: Record<string, unknown> = {}) =>
        preview({
          type: "key_drivers",
          query: {
            measures: ["FeedbackRecords.npsScore"],
            dimensions: [TOPIC],
            filters: [SENTIMENT],
            timeDimensions: [{ dimension: COLLECTED_AT, dateRange: "this year" }],
          },
          ...overrides,
        });
      const answer = () => {
        vi.mocked(runChartQuery)
          .mockResolvedValueOnce({ rows: [counts(100, 50, 30)], effectiveQuery: {} })
          .mockResolvedValueOnce({
            rows: [
              { [TOPIC]: "Billing", ...counts(40, 10, 25) },
              { [TOPIC]: "Loyalty", ...counts(29, 20, 1) },
            ],
            effectiveQuery: {},
          });
      };
      const dataOf = async (response: Response) =>
        z.object({ data: ZV3ChartData }).parse(await response.json()).data;

      test("asks for every response and for each Topic under the same filters and range", async () => {
        answer();
        const data = await dataOf(await drivers());

        const [totals, byTopic] = vi.mocked(runChartQuery).mock.calls.map(([input]) => input);
        expect(totals.query.dimensions).toBeUndefined();
        expect(totals.query.filters).toEqual([SENTIMENT]);
        expect(byTopic).toEqual({ ...totals, query: { ...totals.query, dimensions: [TOPIC] } });

        // All 100: 50 − 30 = 20. Without Billing 60: 40 − 5 = 58.33. Loyalty has 29 answers, one too few.
        expect(data.rows.map((row) => row[TOPIC])).toEqual(["Billing"]);
        expect(data.rows[0].impact).toBeCloseTo(-38.333, 2);
        expect(data.keyDrivers).toEqual({
          hasTopics: true,
          minimumAnswers: 30,
          score: 20,
          answers: 100,
          mentionedByAll: [],
          ignoredFilters: [],
          pickedTopics: [],
        });
      });

      test.each([
        ["inactive", false],
        ["unavailable", true],
        ["active", true],
      ] as const)("an empty chart says whether its dataset has topics: %s", async (status, hasTopics) => {
        vi.mocked(getDatasetTopics).mockResolvedValueOnce(
          status === "active" ? { status, labels: { topics: ["Billing"], subtopics: [] } } : { status }
        );
        const data = await dataOf(await drivers());
        expect(data.rows).toEqual([]);
        expect(data.keyDrivers?.hasTopics).toBe(hasTopics);
      });

      test("takes the chart's own minimum", async () => {
        answer();
        const data = await dataOf(await drivers({ config: { minimumAnswers: 29 } }));
        expect(data.rows.map((row) => row[TOPIC])).toEqual(["Billing", "Loyalty"]);
      });

      test("refuses a query that is no score by topic", async () => {
        const response = await drivers({
          query: { measures: ["FeedbackRecords.count"], dimensions: [TOPIC] },
        });
        expect(response.status).toBe(422);
        expect((await problemOf(response)).invalid_params?.map(({ name }) => name)).toEqual([
          "query.measures",
        ]);
        expect(runChartQuery).not.toHaveBeenCalled();
      });
    });

    test("holds no slot for a query the validator refuses", async () => {
      vi.mocked(acquireInFlightSlot).mockClear();
      expect((await preview({ query: { measures: ["FeedbackRecords.nope"] } })).status).toBe(422);
      expect(acquireInFlightSlot).not.toHaveBeenCalled();
    });

    test("checks a previewed query's topic fields against the taxonomy, as a write does (ENG-6989)", async () => {
      const query = { measures: ["FeedbackRecords.npsScore"], dimensions: ["FeedbackRecords.responseTopic"] };
      vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
        embeddedFields: [],
        topics: { status: "inactive" },
      });

      const response = await preview({ query });

      expect(loadDatasetChartFields).toHaveBeenCalledWith(context.authentication, access, datasetId, query, {
        checkTopics: true,
      });
      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "query.dimensions[0]", code: "invalid_reference" }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("answers 502 when Hub could not load the topics a previewed query names", async () => {
      const query = { measures: ["FeedbackRecords.npsScore"], dimensions: ["FeedbackRecords.responseTopic"] };
      vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
        embeddedFields: [],
        topics: { status: "unavailable" },
      });

      expect((await preview({ query })).status).toBe(502);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("names each embedded-data member the query groups by with its key's own name", async () => {
      const plan = "FeedbackRecords.ed_plan_64879f7d";
      vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
        embeddedFields: [
          { name: plan, key: "Plan" },
          { name: "FeedbackRecords.ed_tier_0a1b2c3d", key: "Tier" },
        ],
      });

      const response = await preview({
        query: { measures: ["FeedbackRecords.count"], dimensions: [plan] },
      });

      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: { memberLabels: unknown } };
      // Only the members the query names: the dataset's other keys stay out.
      expect(data.memberLabels).toEqual({ [plan]: "Plan" });
    });

    test("names a renamed embedded-data member with the workspace's name for its key", async () => {
      const plan = "FeedbackRecords.ed_plan_64879f7d";
      vi.mocked(loadDatasetChartFields).mockResolvedValueOnce({
        embeddedFields: [{ name: plan, key: "Plan", label: "Subscription plan" }],
      });

      const response = await preview({
        query: { measures: ["FeedbackRecords.count"], dimensions: [plan] },
      });

      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: { memberLabels: unknown } };
      expect(data.memberLabels).toEqual({ [plan]: "Subscription plan" });
    });

    test("runs the query in the authorized workspace's tenant and returns rows, labels and the query run", async () => {
      const response = await preview();

      expect(response.status).toBe(200);
      const { data } = (await response.json()) as { data: unknown };
      expect(ZV3ChartData.parse(data)).toEqual({
        rows: [{ "FeedbackRecords.sourceName": "Web", "FeedbackRecords.count": 3 }],
        optionLabels: {},
        fieldLabels: { "FeedbackRecords.count": "Responses" },
        memberLabels: {},
        query: BY_SOURCE,
      });
      expect(requireDashboardsAccess).toHaveBeenCalledWith(
        context.authentication,
        workspaceId,
        "read",
        "req",
        context.instance
      );
      expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledWith(
        context.authentication,
        access,
        datasetId,
        "read",
        "req",
        context.instance
      );
      expect(runChartQuery).toHaveBeenCalledWith({
        query: BY_SOURCE,
        datasetId,
        workspaceId: internalWorkspaceId,
        organizationId,
        actor: { type: "apiKey", id: "key_1" },
        source: "v3.charts.preview",
        now: expect.any(Date),
      });
    });

    test("replaces the range on collectedAt with the requested one, keeping the granularity", async () => {
      await preview({
        query: {
          measures: ["FeedbackRecords.count"],
          timeDimensions: [
            { dimension: COLLECTED_AT, granularity: "day", dateRange: ["2026-01-01", "2026-03-31"] },
          ],
        },
        dateRange: { from: "2026-03-01", to: "2026-04-30" },
      });

      expect(sentQuery().timeDimensions).toEqual([
        { dimension: COLLECTED_AT, granularity: "day", dateRange: ["2026-03-01", "2026-04-30"] },
      ]);
    });

    test("asks Cube for a requested range that does not overlap the saved one", async () => {
      await preview({
        query: {
          measures: ["FeedbackRecords.count"],
          timeDimensions: [{ dimension: COLLECTED_AT, dateRange: ["2026-01-01", "2026-01-31"] }],
        },
        dateRange: { from: "2026-02-01", to: "2026-02-28" },
      });

      expect(sentQuery().timeDimensions).toEqual([
        { dimension: COLLECTED_AT, dateRange: ["2026-02-01", "2026-02-28"] },
      ]);
    });

    test("refuses an invalid query and an invalid range together with 422, before running anything", async () => {
      const response = await preview({
        query: { measures: ["FeedbackRecords.tenantId"], ungrouped: true },
        dateRange: "since the dawn of time",
      });

      expect(response.status).toBe(422);
      const problem = await problemOf(response);
      expect(problem.code).toBe("unprocessable_content");
      expect(problem.invalid_params?.map((param) => param.name).sort()).toEqual(
        ["dateRange", "query.measures[0]", "query.ungrouped"].sort()
      );
      expect(problem.detail).toBe("The chart query is not valid");
      expect(problem.invalid_params).toContainEqual({
        name: "dateRange",
        reason: REQUESTED_DATE_RANGE_REASON,
      });
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("refuses only the range when the query is valid, naming the part at fault", async () => {
      const response = await preview({ dateRange: { from: "2026-02-01", to: "2026-01-01" } });

      expect(response.status).toBe(422);
      const problem = await problemOf(response);
      expect(problem.detail).toBe("The date range is not valid");
      expect(problem.invalid_params).toEqual([{ name: "dateRange.from", reason: "Must not be after to." }]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("names a saved range too wide for its granularity after the query's own time dimension", async () => {
      const response = await preview({ query: hourlyOver(["2020-01-01", "2026-12-31"]) });

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "query.timeDimensions[0].dateRange", code: "limit_exceeded" }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("names a requested range too wide for the query's granularity as dateRange", async () => {
      const response = await preview({
        query: hourlyOver(undefined),
        dateRange: { from: "2025-01-01", to: "2026-12-31" },
      });

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "dateRange", code: "limit_exceeded" }),
      ]);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("checks the limit on the query that runs: a big number drops the granularity, so it is not limited", async () => {
      const response = await preview({ type: "big_number", query: hourlyOver(["2020-01-01", "2026-12-31"]) });

      expect(response.status).toBe(200);
      expect(sentQuery().timeDimensions).toEqual([
        { dimension: COLLECTED_AT, dateRange: ["2020-01-01", "2026-12-31"] },
      ]);
    });

    test("runs nothing for a caller refused by the workspace or the dataset", async () => {
      vi.mocked(requireDashboardsAccess).mockResolvedValueOnce(problemForbidden("req", undefined, "/"));
      expect((await preview()).status).toBe(403);
      expect(refuseUnlessFeedbackDatasetAccess).not.toHaveBeenCalled();

      vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValueOnce(
        problemForbidden("req", "You are not authorized to use this Feedback Dataset", "/")
      );
      expect((await preview()).status).toBe(403);

      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("answers 401 when no actor can be attributed", async () => {
      expect((await preview({}, null as never)).status).toBe(401);
      expect(runChartQuery).not.toHaveBeenCalled();
    });

    test("answers a Cube failure with a 502 that says whether it timed out and never carries Cube's error", async () => {
      vi.mocked(runChartQuery).mockRejectedValueOnce(new CubeQueryError(true));
      const timedOut = await preview();
      expect(timedOut.status).toBe(502);
      const timedOutProblem = await problemOf(timedOut);
      expect(timedOutProblem.code).toBe("bad_gateway");
      expect(timedOutProblem.detail).toBe(
        "The chart query took too long and was stopped. Narrow the date range or the grouping and try again."
      );

      vi.mocked(runChartQuery).mockRejectedValueOnce(new CubeQueryError(false));
      const failed = await preview();
      expect(failed.status).toBe(502);
      expect((await problemOf(failed)).detail).toBe("The chart query could not be run. Try again shortly.");
    });

    test("maps any other failure to a 500", async () => {
      vi.mocked(runChartQuery).mockRejectedValueOnce(new Error("relation secret_table"));

      const response = await preview();

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain("secret_table");
    });
  });
});

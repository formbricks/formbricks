import { beforeEach, describe, expect, test, vi } from "vitest";
import { runV3ChartQuery } from "@/app/api/v3/charts/lib/data-operations";
import { getOrganizationReportingTimeZone } from "@/app/api/v3/charts/lib/query-run";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { MAX_DASHBOARD_FILTER_PICKS_CHARS } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import { encodeFilterRule } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getDatasetFieldMatcher } from "@/modules/ee/analysis/dashboards/lib/dataset-fields";
import {
  EmbeddedKeysNotReadyError,
  RareEmbeddedKeysConflictError,
} from "@/modules/ee/analysis/lib/embedded-keys-errors";
import { getV3DashboardChartData } from "./chart-data-operations";
import { ZV3DashboardChartDataQuery } from "./schemas";
import { getDashboardChartsRow } from "./service";

/**
 * A dashboard-bound chart read checks a person's filters and picks before any query: a filter that names no
 * field, a value its field cannot hold, or more than the total budget, answers 422 naming the parameter
 * rather than reaching Cube.
 */

vi.mock("server-only", () => ({}));
vi.mock("node:crypto", async (importOriginal) => await importOriginal());
const { cacheStore } = vi.hoisted(() => ({ cacheStore: new Map<string, unknown>() }));
vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn((key: string) => Promise.resolve({ ok: true, data: cacheStore.get(key) ?? null })),
    set: vi.fn((key: string, value: unknown) => {
      cacheStore.set(key, value);
      return Promise.resolve({ ok: true });
    }),
  },
}));
vi.mock("./service", () => ({
  getDashboardChartsRow: vi.fn(),
  keepChartsOnPages: <TRow>(row: TRow) => row,
}));
vi.mock("./dashboard-read-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./dashboard-read-access")>()),
  refuseUnlessDashboardOpenable: vi.fn(() => Promise.resolve(null)),
  getReadablePageIdsCached: vi.fn(() => Promise.resolve(new Set(["page"]))),
}));
vi.mock("@/modules/ee/dashboard-access/lib/viewer-data-access", () => ({
  getViewerAccessClaimForDataset: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/app/api/v3/lib/dashboards-access", () => ({
  requireDashboardsAccess: vi.fn(),
  refuseUnlessFeedbackDatasetAccess: vi.fn(),
  getViewerAccessReader: vi.fn(() => null),
}));
vi.mock("@/app/api/v3/charts/lib/data-operations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/charts/lib/data-operations")>()),
  runV3ChartQuery: vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))),
}));
vi.mock("@/app/api/v3/charts/lib/dataset-fields", () => ({
  loadDatasetChartFields: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock("@/app/api/v3/charts/lib/query-run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/charts/lib/query-run")>()),
  applyChartQueryRateLimit: vi.fn(() => Promise.resolve(null)),
  getOrganizationReportingTimeZone: vi.fn(() => Promise.resolve("UTC")),
}));
vi.mock("@/modules/ee/analysis/dashboards/lib/dataset-fields", () => ({ getDatasetFieldMatcher: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const SCORE: TDashboardFilter = {
  id: "f1",
  field: "FeedbackRecords.valueNumber",
  operator: "gt",
  label: "Score",
};
const SOURCE: TDashboardFilter = {
  id: "f2",
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  label: "Source",
};
const chartId = "clch000000000000000000001";

const RULES = {
  [`filter[${SCORE.id}]`]: encodeFilterRule(SCORE),
  [`filter[${SOURCE.id}]`]: encodeFilterRule(SOURCE),
};

const read = (params: Record<string, string | string[]>) =>
  getV3DashboardChartData({
    dashboardId: "cldb000000000000000000001",
    chartId,
    query: ZV3DashboardChartDataQuery.parse(params),
    authentication: { user: { id: "user_1" } } as never,
    requestId: "req",
    instance: "/api/v3/dashboards",
  });

beforeEach(() => {
  vi.clearAllMocks();
  cacheStore.clear();
  vi.mocked(getDashboardChartsRow).mockResolvedValue({
    id: "cldb000000000000000000001",
    workspaceId: "clws000000000000000000001",
    updatedAt: new Date(),
    widgets: [
      {
        chart: {
          id: chartId,
          type: "bar",
          query: { measures: ["FeedbackRecords.count"] },
          feedbackDirectoryId: "clds000000000000000000001",
          updatedAt: new Date(),
        },
      },
    ],
  } as never);
  vi.mocked(requireDashboardsAccess).mockResolvedValue({
    workspaceId: "clws000000000000000000009",
    organizationId: "clorg00000000000000000001",
  });
  vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(null);
  vi.mocked(getDatasetFieldMatcher).mockResolvedValue(() => true);
});

describe("getV3DashboardChartData picks", () => {
  test("runs valid picks", async () => {
    expect((await read({ ...RULES, [`picks[${SCORE.id}]`]: "7" })).status).toBe(200);
    expect(runV3ChartQuery).toHaveBeenCalled();
  });

  test("cuts a picked day in the organization's reporting zone", async () => {
    vi.mocked(getOrganizationReportingTimeZone).mockResolvedValueOnce("Europe/Berlin");
    const since: TDashboardFilter = {
      id: "f3",
      field: "FeedbackRecords.collectedAt",
      operator: "gt",
      label: "After",
    };
    expect(
      (await read({ [`filter[${since.id}]`]: encodeFilterRule(since), [`picks[${since.id}]`]: "2026-10-05" }))
        .status
    ).toBe(200);
    expect(getOrganizationReportingTimeZone).toHaveBeenCalledWith("clorg00000000000000000001");
    expect(vi.mocked(runV3ChartQuery).mock.calls[0][0].extraFilters).toEqual([
      { member: "FeedbackRecords.collectedAt", operator: "gte", values: ["2026-10-05T22:00:00.000Z"] },
    ]);
  });

  test("answers 422 naming the pick for a word on a number field (C6)", async () => {
    const response = await read({ ...RULES, [`picks[${SCORE.id}]`]: "seven" });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string }[] };
    expect(body.invalid_params[0].name).toBe(`picks[${SCORE.id}]`);
    expect(runV3ChartQuery).not.toHaveBeenCalled();
  });

  test("answers 422 naming the budget for picks over it (C9)", async () => {
    const long = "x".repeat(1000);
    const response = await read({ ...RULES, [`picks[${SOURCE.id}]`]: [long, long, long, long, "x"] });

    expect(response.status).toBe(422);
    const problem = JSON.stringify(await response.json());
    expect(problem).toContain(`at most ${MAX_DASHBOARD_FILTER_PICKS_CHARS} characters`);
    expect(problem).not.toContain("MAX_DASHBOARD_FILTER_PICKS_CHARS");
    expect(runV3ChartQuery).not.toHaveBeenCalled();
  });
});

describe("getV3DashboardChartData filters", () => {
  test("answers 422 naming the parameter for a filter that is not <operator>:<field>", async () => {
    const response = await read({ "filter[f1]": "FeedbackRecords.sourceName" });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string }[] };
    expect(body.invalid_params[0].name).toBe("filter[f1]");
    expect(runV3ChartQuery).not.toHaveBeenCalled();
  });

  test("answers 422 naming the parameter for a field outside the catalog and an operator it refuses", async () => {
    const response = await read({
      "filter[f1]": "equals:FeedbackRecords.notAField",
      "filter[f2]": "gt:FeedbackRecords.sourceName",
    });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string }[] };
    expect(body.invalid_params.map(({ name }) => name).sort()).toEqual(["filter[f1]", "filter[f2]"]);
  });

  test("a pick for a filter the request does not name is ignored", async () => {
    expect((await read({ [`picks[${SCORE.id}]`]: "7" })).status).toBe(200);
  });
});

describe("a Response table no response can match", () => {
  test("refuses a date range that is not valid with 422, as it does with rows", async () => {
    vi.mocked(getDatasetFieldMatcher).mockResolvedValue(() => false);
    vi.mocked(getDashboardChartsRow).mockResolvedValue({
      id: "cldb000000000000000000001",
      workspaceId: "clws000000000000000000001",
      updatedAt: new Date(),
      widgets: [
        {
          chart: {
            id: chartId,
            type: "response_table",
            query: {
              kind: "response_table",
              columns: [{ type: "field", field: "FeedbackRecords.sourceName" }],
            },
            feedbackDirectoryId: "clds000000000000000000001",
            updatedAt: new Date(),
          },
        },
      ],
    } as never);
    const picked = { ...RULES, [`picks[${SCORE.id}]`]: "7" };

    const response = await read({ ...picked, dateRange: "bogus" });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string }[] };
    expect(body.invalid_params[0].name).toBe("dateRange");
    expect((await read({ ...picked, dateRange: "last 30 days" })).status).toBe(200);
  });
});

describe("the dashboard's locked filters", () => {
  const row = (filters: unknown) => ({
    id: "cldb000000000000000000001",
    workspaceId: "clws000000000000000000001",
    updatedAt: new Date(),
    filters,
    widgets: [
      {
        chart: {
          id: chartId,
          type: "bar",
          query: { measures: ["FeedbackRecords.count"] },
          feedbackDirectoryId: "clds000000000000000000001",
          updatedAt: new Date(),
        },
      },
    ],
  });
  const LOCKED = { ...SOURCE, id: "clfi000000000000000000001", values: ["Web"] };

  test("narrow the chart's query", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(row([LOCKED]) as never);

    expect((await read({})).status).toBe(200);
    expect(vi.mocked(runV3ChartQuery).mock.calls[0][0].extraFilters).toEqual([
      { member: SOURCE.field, operator: "equals", values: ["Web"] },
    ]);
  });

  test("one that no longer reads refuses the read with 500 naming the dashboard, never runs it wider", async () => {
    vi.mocked(getDashboardChartsRow).mockResolvedValue(row([LOCKED, { ...LOCKED, values: [] }]) as never);

    const response = await read({});

    expect(response.status).toBe(500);
    expect(((await response.json()) as { detail: string }).detail).toContain("cldb000000000000000000001");
    expect(runV3ChartQuery).not.toHaveBeenCalled();
  });
});

describe("a pick on the response's topic (ENG-6989)", () => {
  const TOPIC: TDashboardFilter = {
    id: "f3",
    field: "FeedbackRecords.responseTopic",
    operator: "equals",
    label: "Response topic",
  };
  const savedForPayments = () =>
    vi.mocked(getDashboardChartsRow).mockResolvedValue({
      id: "cldb000000000000000000001",
      workspaceId: "clws000000000000000000001",
      updatedAt: new Date(),
      widgets: [
        {
          chart: {
            id: chartId,
            type: "bar",
            query: {
              measures: ["FeedbackRecords.npsScore"],
              filters: [{ member: TOPIC.field, operator: "equals", values: ["Payments"] }],
            },
            feedbackDirectoryId: "clds000000000000000000001",
            updatedAt: new Date(),
          },
        },
      ],
    } as never);
  const pick = (value: string) =>
    read({ [`filter[${TOPIC.id}]`]: encodeFilterRule(TOPIC), [`picks[${TOPIC.id}]`]: value });

  test("is unfilterable when it clashes with the topic the chart is saved for, and nothing runs", async () => {
    savedForPayments();

    const response = await pick("Login");

    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { data: { unfilterableFilters: unknown } }).data.unfilterableFilters
    ).toEqual([expect.objectContaining({ id: TOPIC.id })]);
    expect(runV3ChartQuery).not.toHaveBeenCalled();

    // A sort or cursor is refused all the same, as it is where the chart runs.
    const paged = await read({
      [`filter[${TOPIC.id}]`]: encodeFilterRule(TOPIC),
      [`picks[${TOPIC.id}]`]: "Login",
      sortColumn: "nps",
    });
    expect(paged.status).toBe(422);
  });

  test("narrows the chart when its topic is the chart's own", async () => {
    savedForPayments();

    expect((await pick("Payments")).status).toBe(200);
    expect(vi.mocked(runV3ChartQuery).mock.calls[0][0].extraFilters).toEqual([
      { member: TOPIC.field, operator: "equals", values: ["Payments"] },
    ]);
  });
});

describe("a person's Topic filter on Key drivers (ADR-0026, ENG-8565)", () => {
  const field = "FeedbackRecords.responseTopic";
  const TOPIC: TDashboardFilter = { id: "f4", field, operator: "equals", label: "Response topic" };
  const CHANNEL: TDashboardFilter = {
    id: "f5",
    field: "FeedbackRecords.sourceName",
    operator: "equals",
    label: "Source",
  };
  const keyDrivers = (filters: unknown[] = []) =>
    vi.mocked(getDashboardChartsRow).mockResolvedValue({
      id: "cldb000000000000000000001",
      workspaceId: "clws000000000000000000001",
      updatedAt: new Date(),
      filters,
      widgets: [
        {
          chart: {
            id: chartId,
            type: "key_drivers",
            query: { measures: ["FeedbackRecords.npsScore"], dimensions: [field] },
            feedbackDirectoryId: "clds000000000000000000001",
            updatedAt: new Date(),
          },
        },
      ],
    } as never);
  const pickBoth = () =>
    read({
      [`filter[${TOPIC.id}]`]: encodeFilterRule(TOPIC),
      [`picks[${TOPIC.id}]`]: "Billing",
      [`filter[${CHANNEL.id}]`]: encodeFilterRule(CHANNEL),
      [`picks[${CHANNEL.id}]`]: "Web",
    });

  test("is left out and handed on to highlight, while the other filters apply", async () => {
    keyDrivers();
    expect((await pickBoth()).status).toBe(200);

    const [input] = vi.mocked(runV3ChartQuery).mock.calls[0];
    expect(input.extraFilters).toEqual([{ member: CHANNEL.field, operator: "equals", values: ["Web"] }]);
    expect(input.ignoredTopicFilters?.filters.map(({ id }) => id)).toEqual([TOPIC.id]);
    expect(input.ignoredTopicFilters?.picks[TOPIC.id]).toEqual(["Billing"]);
  });

  test("goes unmentioned while nothing is picked in it", async () => {
    keyDrivers();
    await read({ [`filter[${TOPIC.id}]`]: encodeFilterRule(TOPIC) });
    expect(vi.mocked(runV3ChartQuery).mock.calls[0][0].ignoredTopicFilters?.filters).toEqual([]);
  });

  test("still applies when an editor locked it", async () => {
    keyDrivers([{ ...TOPIC, id: "clfi000000000000000000001", values: ["Payments"] }]);
    expect((await read({})).status).toBe(200);

    const [input] = vi.mocked(runV3ChartQuery).mock.calls[0];
    expect(input.extraFilters).toEqual([{ member: field, operator: "equals", values: ["Payments"] }]);
    expect(input.ignoredTopicFilters?.filters).toEqual([]);
  });
});

describe("a refusal of the chart's embedded-data fields", () => {
  test.each([
    ["rare keys of several buckets", new RareEmbeddedKeysConflictError(), "Remove one of them"],
    ["keys the catalog has not caught up with", new EmbeddedKeysNotReadyError(), "not available yet"],
  ])("answers 409 naming why (%s), never 500", async (_, refusal, detail) => {
    vi.mocked(runV3ChartQuery).mockRejectedValueOnce(refusal);

    const response = await read({});

    expect(response.status).toBe(409);
    expect(((await response.json()) as { detail: string }).detail).toContain(detail);
  });
});

describe("the read decision", () => {
  test("a second widget of the same dashboard version asks neither the workspace nor the dataset again", async () => {
    expect((await read({})).status).toBe(200);
    expect((await read({})).status).toBe(200);

    expect(requireDashboardsAccess).toHaveBeenCalledTimes(1);
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledTimes(1);
    expect(runV3ChartQuery).toHaveBeenCalledTimes(2);
  });

  test("a refusal is asked again on the next read", async () => {
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockResolvedValue(new Response(null, { status: 403 }));

    expect((await read({})).status).toBe(403);
    expect((await read({})).status).toBe(403);
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledTimes(2);
  });
});

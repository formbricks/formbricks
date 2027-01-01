import {
  access,
  context,
  datasetId,
  internalWorkspaceId,
  organizationId,
  problemOf,
  resetDataOperationsMocks,
} from "./__mocks__/data-operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import { acquireInFlightSlot, releaseInFlightSlot } from "@/modules/core/rate-limit/in-flight";
import { CubeQueryError, executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import type { TResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import { toRowId } from "@/modules/ee/analysis/lib/response-table/row-id";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";
import { runV3ChartQuery } from "./data-operations";
import { loadDatasetChartFields } from "./dataset-fields";
import { getOrganizationReportingTimeZone } from "./query-run";
import { ZV3ChartData } from "./resources";
import type { TResponseTablePaging } from "./response-table-operations";

vi.unmock("crypto");

vi.mock("@/modules/ee/analysis/api/lib/cube-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/analysis/api/lib/cube-client")>()),
  executeTenantScopedQuery: vi.fn(),
}));
vi.mock("./query-run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./query-run")>()),
  getOrganizationReportingTimeZone: vi.fn(),
}));

const M = (name: string) => `FeedbackRecords.${name}`;
const REGION = M("ed_region_d3a008ef");
const query: TResponseTableQuery = {
  columns: [
    { id: "when", type: "field", field: M("collectedAt") },
    { id: "nps", type: "answer", answerType: "nps", questionIds: ["q_nps"], label: "Score" },
    { id: "region", type: "field", field: REGION },
    { id: "comment", type: "answer", answerType: "text", questionIds: ["q_text"], label: "Comment" },
  ],
  filters: [{ member: M("sentiment"), operator: "equals", values: ["negative"] }],
  timeDimensions: [{ dimension: M("collectedAt"), dateRange: "last 30 days" }],
};
const viewerAccess = {
  claim: { members: [], embedded: [] },
  embeddedKeys: ["Region"],
} as unknown as NonNullable<Parameters<typeof runV3ChartQuery>[0]["viewerAccess"]>;

const cubeCalls = () => vi.mocked(executeTenantScopedQuery).mock.calls.map(([input]) => input);
const pageOf = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({ [M("responseId")]: `r${from + index}` }));

const run = (
  overrides: {
    query?: unknown;
    paging?: TResponseTablePaging;
    dateRange?: unknown;
    config?: TChartConfig;
    extraFilters?: TChartQuery["filters"];
    viewerAccess?: typeof viewerAccess;
  } = {}
) =>
  runV3ChartQuery({
    access,
    datasetId,
    type: "response_table",
    query,
    dateRange: undefined,
    source: "v3.dashboards.chartData",
    context,
    ...overrides,
  });
const dataOf = async (response: Response) =>
  ZV3ChartData.parse(((await response.json()) as { data: unknown }).data);

describe("a Response table's data (ENG-8564)", () => {
  beforeEach(() => {
    resetDataOperationsMocks();
    vi.mocked(getOrganizationReportingTimeZone).mockResolvedValue("Europe/Berlin");
    vi.mocked(loadDatasetChartFields).mockResolvedValue({
      embeddedFields: [{ name: REGION, key: "Region", label: "Sales region" }],
    });
    vi.mocked(executeTenantScopedQuery)
      .mockReset()
      .mockResolvedValueOnce(pageOf(1))
      .mockResolvedValue([
        {
          [M("id")]: "rec",
          [M("responseId")]: "r0",
          [M("fieldId")]: "q_nps",
          [M("collectedAt")]: "2026-12-01T10:00:00.000",
          [M("valueNumber")]: 3,
          [REGION]: "North",
        },
      ]);
  });

  test("answers one row per response with how to read its columns", async () => {
    const response = await run();
    expect(response.status).toBe(200);
    const data = await dataOf(response);
    expect(data.rows).toEqual([{ when: "2026-12-01T10:00:00.000Z", nps: 3, region: "North", comment: null }]);
    expect(data.table).toEqual({
      columns: [
        { id: "when", label: "Collected At", type: "time", sortable: true },
        { id: "nps", label: "Score", type: "number", sortable: true },
        { id: "region", label: "Sales region", type: "text", sortable: true },
        { id: "comment", label: "Comment", type: "text", sortable: false },
      ],
      sort: null,
      rowIds: [toRowId(datasetId, "r0")],
      nextCursor: null,
      totalResponses: 1,
      timeZone: "Europe/Berlin",
    });
    expect(runChartQuery).not.toHaveBeenCalled();
  });

  test("runs both steps in the dataset's tenant under the Dashboard Viewer's access", async () => {
    await run({ viewerAccess });
    expect(cubeCalls()).toHaveLength(2);
    for (const call of cubeCalls()) {
      expect(call).toMatchObject({
        feedbackDirectoryId: datasetId,
        workspaceId: internalWorkspaceId,
        organizationId,
        source: "v3.dashboards.chartData",
      });
      expect(call.viewerAccess).toBe(viewerAccess);
    }
  });

  test("cuts the date range in the organization's zone and reads the records in UTC", async () => {
    await run();
    expect(cubeCalls().map(({ timeZone }) => timeZone)).toEqual([undefined, "UTC"]);
  });

  test("holds an in-flight slot for each query, and answers 429 when one is not to be had", async () => {
    vi.mocked(acquireInFlightSlot).mockClear();
    vi.mocked(releaseInFlightSlot).mockClear();
    expect((await run()).status).toBe(200);
    expect(cubeCalls()).toHaveLength(2);
    expect(acquireInFlightSlot).toHaveBeenCalledTimes(2);
    expect(releaseInFlightSlot).toHaveBeenCalledTimes(2);

    vi.mocked(executeTenantScopedQuery).mockClear();
    vi.mocked(acquireInFlightSlot).mockResolvedValueOnce({ allowed: false });
    expect((await run()).status).toBe(429);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("narrows by the saved filters, the dashboard's picks and its date range on the first step", async () => {
    const pick = { member: M("topic"), operator: "equals", values: ["Pricing"] };
    const response = await run({ extraFilters: [pick], dateRange: { from: "2026-11-01", to: "2026-11-30" } });
    expect(cubeCalls()[0].query).toMatchObject({
      filters: [...(query.filters ?? []), pick, expect.objectContaining({ member: M("tableQuestion") })],
      timeDimensions: [{ dimension: M("collectedAt"), dateRange: ["2026-11-01", "2026-11-30"] }],
    });
    // The row stays whole: the second step reads the responses found, not only their matching records.
    expect(cubeCalls()[1].query.filters).toEqual([
      { member: M("responseId"), operator: "equals", values: ["r0"] },
    ]);
    expect((await dataOf(response)).query).toMatchObject({ filters: [...(query.filters ?? []), pick] });
  });

  test("drops the saved range for all time", async () => {
    await run({ dateRange: "all-time" });
    expect(cubeCalls()[0].query.timeDimensions).toBeUndefined();
  });

  test("hands out a cursor that reads on where the page ended", async () => {
    vi.mocked(executeTenantScopedQuery).mockReset().mockResolvedValueOnce(pageOf(26)).mockResolvedValue([]);
    vi.mocked(executeTenantScopedQuery)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ [M("uniqueResponses")]: "312" }]);
    const first = await dataOf(await run());
    expect(first.rows).toHaveLength(25);
    expect(first.table?.totalResponses).toBe(312);
    // Counted as the rows are chosen, or the caption would promise rows the table never lists.
    expect(cubeCalls()[2].query).toMatchObject({
      segments: cubeCalls()[0].query.segments,
      filters: cubeCalls()[0].query.filters,
    });
    expect(first.table?.nextCursor).toEqual(expect.any(String));

    vi.mocked(executeTenantScopedQuery)
      .mockReset()
      .mockResolvedValueOnce(pageOf(3, 25))
      .mockResolvedValue([]);
    const second = await dataOf(await run({ paging: { cursor: first.table?.nextCursor ?? "" } }));
    expect(cubeCalls()[0].query).toMatchObject({ offset: 25, limit: 26 });
    expect(second.table).toMatchObject({
      rowIds: ["r25", "r26", "r27"].map((id) => toRowId(datasetId, id)),
      nextCursor: null,
    });
    expect(second.table).not.toHaveProperty("totalResponses");
  });

  test("shows its rows without a count when only the count fails", async () => {
    vi.mocked(executeTenantScopedQuery)
      .mockReset()
      .mockResolvedValueOnce(pageOf(26))
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new CubeQueryError(true));
    const response = await run();
    expect(response.status).toBe(200);
    const { rows, table } = await dataOf(response);
    expect(rows).toHaveLength(25);
    expect(table).not.toHaveProperty("totalResponses");
  });

  test("lists the responses without an answer when its config says so", async () => {
    await run({ config: { showEmptyValues: true } });
    expect(cubeCalls()[0].query).not.toHaveProperty("segments");
  });

  test("sorts as asked in place of the saved order, and refuses another order's cursor", async () => {
    vi.mocked(executeTenantScopedQuery).mockReset().mockResolvedValueOnce(pageOf(26)).mockResolvedValue([]);
    const sort = { columnId: "nps", direction: "asc" };
    const sorted = await dataOf(
      await run({ query: { ...query, sort: { columnId: "when", direction: "desc" } }, paging: { sort } })
    );
    expect(sorted.table?.sort).toEqual(sort);
    expect(cubeCalls()[0].query.order).toContainEqual([M("sortAnswerRising"), "asc"]);

    const cursor = sorted.table?.nextCursor ?? "";
    const other = await run({ paging: { sort: { ...sort, direction: "desc" }, cursor } });
    expect(other.status).toBe(422);
    expect((await problemOf(other)).invalid_params).toMatchObject([{ name: "cursor" }]);
  });

  test.each([
    [{ columnId: "comment", direction: "asc" }, "sortColumn"],
    [{ columnId: "gone", direction: "asc" }, "sortColumn"],
    [{ columnId: "nps", direction: undefined }, "sortDirection"],
  ])("answers 422 for the sort %j, naming the parameter", async (sort, name) => {
    const response = await run({ paging: { sort } });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toMatchObject([{ name }]);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("answers 422 for a query of another chart type, a bad pick and a bad date range", async () => {
    const refusals = [
      await run({ query: { measures: [M("count")] } }),
      await run({ extraFilters: [{ member: M("tenantId"), operator: "equals", values: ["x"] }] }),
      await run({ dateRange: "last blue moon" }),
    ];
    expect(refusals.map(({ status }) => status)).toEqual([422, 422, 422]);
    expect(executeTenantScopedQuery).not.toHaveBeenCalled();
  });

  test("answers 502 without Cube's own words when a step fails", async () => {
    vi.mocked(executeTenantScopedQuery)
      .mockReset()
      .mockResolvedValueOnce(pageOf(1))
      .mockRejectedValueOnce(new CubeQueryError(false));
    expect((await run()).status).toBe(502);
  });

  test("refuses a sort or a cursor on any other chart", async () => {
    const response = await runV3ChartQuery({
      access,
      datasetId,
      type: "bar",
      query: { measures: [M("count")] },
      dateRange: undefined,
      source: "v3.charts.data",
      context,
      paging: { cursor: "abc" },
    });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toMatchObject([{ name: "cursor" }]);
  });
});

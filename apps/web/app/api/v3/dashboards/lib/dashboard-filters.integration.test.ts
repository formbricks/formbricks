import {
  ACCOUNT,
  COLLECTED_AT,
  COUNTRY,
  FREE_TEXT,
  LANGUAGE,
  SOURCE,
  ctx,
  dataOf,
  filterOf,
  fixture,
  readData,
  requestFilters,
  unreadableDatasetId,
} from "./__mocks__/dashboard-filters-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TChartQuery } from "@formbricks/types/analysis";
import { cubeFake } from "@/integration/cube-fake";
import { createTestDashboard } from "@/integration/dashboard-rows";
import { apiKeyOf, outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import {
  NO_VALUE_PICK,
  type TLockedDashboardFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getV3DashboardChartData } from "./chart-data-operations";
import { duplicateV3Dashboard, getV3Dashboard, replaceV3Dashboard } from "./operations";
import { type TV3DashboardResource } from "./resources";
import { ZV3DashboardReplaceBody } from "./schemas";

let sequence = 0;

const createChart = (query: TChartQuery, datasetId = fixture.datasetId) =>
  prisma.chart.create({
    data: {
      name: `Chart ${++sequence}`,
      type: "bar",
      workspaceId: fixture.workspaceId,
      feedbackDirectoryId: datasetId,
      query,
      config: {},
    },
    select: { id: true },
  });

/** A dashboard holding `charts` side by side, with `filters` locked on it. */
const createDashboard = async (chartIds: string[], filters: TLockedDashboardFilter[] = []) =>
  createTestDashboard({
    data: {
      name: `Board ${++sequence}`,
      workspaceId: fixture.workspaceId,
      filters,
      widgets: {
        create: chartIds.map((chartId, order) => ({
          chartId,
          layout: { x: (order % 3) * 4, y: Math.floor(order / 3) * 4, w: 4, h: 4 },
          order,
        })),
      },
    },
    select: { id: true, updatedAt: true },
  });

describe("saving dashboard filters (ENG-6900)", () => {
  test("saves filters with their values in order with the one-call save, reads them back, and keeps them on a save without", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    const filters = [
      filterOf(2, LANGUAGE),
      filterOf(1, SOURCE, "notEquals", ["Web", "App"]),
      filterOf(3, ACCOUNT, "contains", ["acme"]),
    ];

    const saved = await replaceV3Dashboard({
      dashboardId: dashboard.id,
      body: ZV3DashboardReplaceBody.parse({
        name: "Filtered",
        expectedUpdatedAt: dashboard.updatedAt.toISOString(),
        filters,
        widgets: [],
      }),
      ...ctx(),
    });
    expect(saved.status).toBe(200);
    const { data } = (await saved.json()) as { data: TV3DashboardResource };
    expect(data.filters).toEqual(filters);

    const read = (await (
      await getV3Dashboard({ dashboardId: dashboard.id, ...ctx(fixture.users.viewer) })
    ).json()) as {
      data: TV3DashboardResource;
    };
    expect(read.data.filters).toEqual(filters);

    const renamed = await replaceV3Dashboard({
      dashboardId: dashboard.id,
      body: ZV3DashboardReplaceBody.parse({
        name: "Renamed",
        expectedUpdatedAt: data.updatedAt,
        widgets: [],
      }),
      ...ctx(),
    });
    expect(((await renamed.json()) as { data: TV3DashboardResource }).data.filters).toEqual(filters);
  });

  test("a new dashboard has no filters", async () => {
    const dashboard = await createDashboard([]);
    const read = (await (await getV3Dashboard({ dashboardId: dashboard.id, ...ctx() })).json()) as {
      data: TV3DashboardResource;
    };
    expect(read.data.filters).toEqual([]);
  });

  test("refuses a stale save and leaves the filters as they were", async () => {
    const dashboard = await createDashboard([], [filterOf(1, LANGUAGE)]);
    const stale = new Date(dashboard.updatedAt.getTime() - 60_000).toISOString();

    const response = await replaceV3Dashboard({
      dashboardId: dashboard.id,
      body: ZV3DashboardReplaceBody.parse({ name: "x", expectedUpdatedAt: stale, filters: [], widgets: [] }),
      ...ctx(),
    });

    expect(await outcomeOf(response)).toEqual({ status: 409, code: "conflict" });
    const row = await prisma.dashboard.findUniqueOrThrow({ where: { id: dashboard.id } });
    expect(row.filters).toEqual([filterOf(1, LANGUAGE)]);
  });

  test("takes exactly 10 filters and refuses an 11th and no values before saving, with 400", () => {
    const body = (filters: unknown[]) => ({
      name: "Board",
      expectedUpdatedAt: new Date().toISOString(),
      filters,
      widgets: [],
    });
    const ten = Array.from({ length: 10 }, (_, i) => filterOf(i + 1, SOURCE));
    expect(ZV3DashboardReplaceBody.safeParse(body(ten)).success).toBe(true);
    expect(ZV3DashboardReplaceBody.safeParse(body([...ten, filterOf(11, SOURCE)])).success).toBe(false);
    // A locked filter applies its values to every read, so it cannot be saved without any.
    expect(ZV3DashboardReplaceBody.safeParse(body([filterOf(1, SOURCE, "equals", [])])).success).toBe(false);
    // set / notSet compare against nothing: saved with no values, and refused with any.
    expect(ZV3DashboardReplaceBody.safeParse(body([filterOf(1, SOURCE, "set", [])])).success).toBe(true);
    expect(ZV3DashboardReplaceBody.safeParse(body([filterOf(1, SOURCE, "notSet", ["x"])])).success).toBe(
      false
    );
    expect(
      ZV3DashboardReplaceBody.safeParse(body([filterOf(1, SOURCE, "equals", [NO_VALUE_PICK])])).success
    ).toBe(true);
  });

  test("refuses an unknown field, an operator the field refuses, a repeated id and a value the field cannot take with 422, saving nothing (ENG-7061)", async () => {
    const dashboard = await createDashboard([], [filterOf(1, LANGUAGE)]);

    const response = await replaceV3Dashboard({
      dashboardId: dashboard.id,
      body: ZV3DashboardReplaceBody.parse({
        name: "Renamed",
        expectedUpdatedAt: dashboard.updatedAt.toISOString(),
        filters: [
          filterOf(1, "FeedbackRecords.nope"),
          filterOf(2, SOURCE, "gt", ["1"]),
          filterOf(1, SOURCE),
          // The no-value pick is a list filter's alone.
          filterOf(4, FREE_TEXT, "equals", [NO_VALUE_PICK]),
        ],
        widgets: [],
      }),
      ...ctx(),
    });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { code: string; invalid_params: { name: string }[] };
    expect(body.code).toBe("unprocessable_content");
    expect(body.invalid_params.map(({ name }) => name)).toEqual([
      "filters.0.field",
      "filters.1.operator",
      "filters.2.id",
      "filters.3.values",
    ]);
    const row = await prisma.dashboard.findUniqueOrThrow({ where: { id: dashboard.id } });
    expect(row.name).not.toBe("Renamed");
    expect(row.filters).toEqual([filterOf(1, LANGUAGE)]);
  });

  test("a copy of the dashboard keeps its filters", async () => {
    const dashboard = await createDashboard([], [filterOf(1, LANGUAGE)]);
    const response = await duplicateV3Dashboard({ dashboardId: dashboard.id, body: {}, ...ctx() });
    expect(response.status).toBe(201);
    expect(((await response.json()) as { data: TV3DashboardResource }).data.filters).toEqual([
      filterOf(1, LANGUAGE),
    ]);
  });
});

describe("GET /api/v3/dashboards/{dashboardId}/charts/{chartId}/data (ENG-6898, ENG-6904)", () => {
  test("reads a widget's data for anyone who may read the dashboard, as the chart data route does", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"], dimensions: [SOURCE] });
    const dashboard = await createDashboard([chart.id]);
    cubeFake.rows = [{ [SOURCE]: "Web", "FeedbackRecords.count": "3" }];

    for (const auth of [sessionOf(fixture.users.viewer), apiKeyOf(fixture, "readKey")]) {
      const response = await getV3DashboardChartData({
        dashboardId: dashboard.id,
        chartId: chart.id,
        query: {},
        authentication: auth,
        requestId: "req",
        instance: "/",
      });
      expect(response.status).toBe(200);
      const data = await dataOf(response);
      expect(data.rows).toEqual([{ [SOURCE]: "Web", "FeedbackRecords.count": 3 }]);
      expect(data.unfilterableFilters).toEqual([]);
    }
    expect(cubeFake.calls[0].claims.source).toBe("v3.dashboards.chartData");
  });

  test("answers the same 404 for a chart on another dashboard and for one that does not exist", async () => {
    const onBoard = await createChart({ measures: ["FeedbackRecords.count"] });
    const elsewhere = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([onBoard.id]);
    await createDashboard([elsewhere.id]);

    const other = await readData(dashboard.id, elsewhere.id);
    const unknown = await readData(dashboard.id, "clch999999999999999999999");
    expect(await outcomeOf(other)).toEqual({ status: 404, code: "not_found" });
    expect(await outcomeOf(unknown)).toEqual({ status: 404, code: "not_found" });
    const strip = (body: { details?: { resource_id?: string } }) => ({
      ...body,
      details: { ...body.details, resource_id: null },
    });
    expect(strip(await other.json())).toEqual(strip(await unknown.json()));
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("refuses an outsider and an unknown dashboard with 403, and a chart on a dataset the caller cannot read", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    expect(await outcomeOf(await readData(dashboard.id, chart.id, {}, fixture.users.outsider))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect((await readData("cldb999999999999999999999", chart.id)).status).toBe(403);

    const hidden = await createChart({ measures: ["FeedbackRecords.count"] }, unreadableDatasetId);
    const withHidden = await createDashboard([hidden.id]);
    expect((await readData(withHidden.id, hidden.id)).status).toBe(403);
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("ANDs a request's filter onto a saved top-level rule on the same field, keeping the saved rule", async () => {
    const saved = { member: SOURCE, operator: "equals", values: ["Web", "Email"] };
    const chart = await createChart({ measures: ["FeedbackRecords.count"], filters: [saved] });
    const dashboard = await createDashboard([chart.id]);

    const response = await readData(
      dashboard.id,
      chart.id,
      requestFilters([{ field: SOURCE, operator: "equals", values: ["App"] }])
    );
    expect(response.status).toBe(200);

    expect(cubeFake.calls[0].query.filters).toEqual(
      expect.arrayContaining([saved, { member: SOURCE, operator: "equals", values: ["App"] }])
    );
  });

  test("keeps a nested saved OR group whole and ANDs every request filter beside it", async () => {
    const nested = {
      or: [
        { member: LANGUAGE, operator: "equals", values: ["en"] },
        {
          and: [
            { member: SOURCE, operator: "equals", values: ["Web"] },
            { member: COUNTRY, operator: "set" },
          ],
        },
      ],
    };
    const chart = await createChart({ measures: ["FeedbackRecords.count"], filters: [nested] });
    const dashboard = await createDashboard([chart.id]);

    await readData(
      dashboard.id,
      chart.id,
      requestFilters([
        { field: SOURCE, operator: "equals", values: ["Web", "App"] },
        { field: LANGUAGE, operator: "equals", values: ["de"] },
      ])
    );

    const sent = cubeFake.calls[0].query.filters ?? [];
    expect(sent).toContainEqual(nested);
    expect(sent).toContainEqual({ member: SOURCE, operator: "equals", values: ["Web", "App"] });
    expect(sent).toContainEqual({ member: LANGUAGE, operator: "equals", values: ["de"] });
  });

  test("the requested date range replaces the saved one, even where the two do not overlap", async () => {
    const chart = await createChart({
      measures: ["FeedbackRecords.count"],
      timeDimensions: [
        { dimension: COLLECTED_AT, granularity: "day", dateRange: ["2026-01-01", "2026-01-31"] },
      ],
    });
    const dashboard = await createDashboard([chart.id]);

    await readData(dashboard.id, chart.id, { from: "2026-01-20", to: "2026-03-01" });
    expect(cubeFake.calls[0].query.timeDimensions?.[0].dateRange).toEqual(["2026-01-20", "2026-03-01"]);

    const disjoint = await readData(dashboard.id, chart.id, { from: "2026-02-01", to: "2026-02-28" });
    expect(disjoint.status).toBe(200);
    expect(cubeFake.calls).toHaveLength(2);
    expect(cubeFake.calls[1].query.timeDimensions?.[0].dateRange).toEqual(["2026-02-01", "2026-02-28"]);
  });

  test("answers an empty chart naming the filter when the dataset lacks a picked field, and ignores unpicked ones", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    const missing = "FeedbackRecords.ed_area_manager";

    const unpicked = await readData(
      dashboard.id,
      chart.id,
      requestFilters([
        { field: SOURCE, operator: "equals", values: ["Web"] },
        { field: missing, operator: "equals" },
      ])
    );
    expect((await dataOf(unpicked)).unfilterableFilters).toEqual([]);

    const picked = await readData(
      dashboard.id,
      chart.id,
      requestFilters([
        { field: SOURCE, operator: "equals" },
        { field: missing, operator: "equals", values: ["Bianchi"] },
      ])
    );
    const data = await dataOf(picked);
    expect(data.rows).toEqual([]);
    // A request's filter has no label of its own: it is named by its field.
    expect(data.unfilterableFilters).toEqual([{ id: "f2", label: missing }]);
    expect(cubeFake.calls).toHaveLength(1);
  });

  test("names a Sentiment filter on a chart that reads no text answer instead of showing it empty", async () => {
    const SENTIMENT = "FeedbackRecords.sentiment";
    const nps = await createChart({ measures: ["FeedbackRecords.npsScore"] });
    const pinned = await createChart({
      measures: ["FeedbackRecords.count"],
      filters: [{ member: "FeedbackRecords.fieldType", operator: "equals", values: ["rating"] }],
    });
    const open = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([nps.id, pinned.id, open.id]);
    const positive = requestFilters([{ field: SENTIMENT, operator: "equals", values: ["positive"] }]);

    for (const chart of [nps, pinned]) {
      const data = await dataOf(await readData(dashboard.id, chart.id, positive));
      expect(data.rows).toEqual([]);
      expect(data.unfilterableFilters).toEqual([{ id: "f1", label: SENTIMENT }]);
    }
    expect(cubeFake.calls).toHaveLength(0);

    // A chart that may read text answers is narrowed as before, and "is not" still narrows the NPS chart.
    expect((await dataOf(await readData(dashboard.id, open.id, positive))).unfilterableFilters).toEqual([]);
    const notPositive = requestFilters([{ field: SENTIMENT, operator: "notEquals", values: ["positive"] }]);
    expect((await dataOf(await readData(dashboard.id, nps.id, notPositive))).unfilterableFilters).toEqual([]);
    expect(cubeFake.calls).toHaveLength(2);
  });

  test("ignores a pick for a filter the request does not name", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);

    await readData(dashboard.id, chart.id, { "picks[f1]": "Web" });
    expect(cubeFake.calls[0].query.filters ?? []).toEqual([]);
  });

  test("refuses a request filter on a field outside the catalog without asking Cube", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);

    const response = await readData(dashboard.id, chart.id, {
      "filter[f1]": "equals:FeedbackRecords.nope",
      "picks[f1]": "x",
    });
    expect(await outcomeOf(response)).toEqual({ status: 422, code: "unprocessable_content" });
    expect(cubeFake.calls).toHaveLength(0);
  });
});

import {
  ACCOUNT,
  COLLECTED_AT,
  COUNTRY,
  FREE_TEXT,
  LANGUAGE,
  SOURCE,
  answerFromRecords,
  dataOf,
  filterId,
  filterOf,
  fixture,
  readData,
  readValues,
  records,
  requestFilters,
  valuesOf,
} from "./__mocks__/dashboard-filters-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TChartQuery } from "@formbricks/types/analysis";
import { cubeFake } from "@/integration/cube-fake";
import { createTestDashboard } from "@/integration/dashboard-rows";
import {
  NO_VALUE_PICK,
  type TLockedDashboardFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";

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

describe("set, not set and the no-value pick", () => {
  test("a request's set / notSet filter applies with no pick", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);

    const response = await readData(
      dashboard.id,
      chart.id,
      requestFilters([
        { field: SOURCE, operator: "set" },
        { field: COLLECTED_AT, operator: "notSet" },
      ])
    );
    expect(response.status).toBe(200);
    expect(cubeFake.calls[0].query.filters).toEqual([
      { member: SOURCE, operator: "set" },
      { member: COLLECTED_AT, operator: "notSet" },
    ]);
  });

  test("refuses a pick for a set filter, and the no-value pick on a typed filter, without asking Cube", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);

    const setWithPick = await readData(dashboard.id, chart.id, {
      "filter[f1]": `set:${SOURCE}`,
      "picks[f1]": "Web",
    });
    expect(setWithPick.status).toBe(422);
    const typed = await readData(
      dashboard.id,
      chart.id,
      requestFilters([{ field: FREE_TEXT, operator: "equals", values: [NO_VALUE_PICK] }])
    );
    expect(typed.status).toBe(422);
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("is any of the values or no value; is not keeps a value that is none of them", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard(
      [chart.id],
      [filterOf(1, LANGUAGE, "notEquals", ["de", NO_VALUE_PICK])]
    );

    expect(
      (
        await readData(
          dashboard.id,
          chart.id,
          requestFilters([{ field: SOURCE, operator: "equals", values: ["Web", NO_VALUE_PICK] }])
        )
      ).status
    ).toBe(200);
    expect(cubeFake.calls[0].query.filters).toEqual([
      {
        and: [
          { member: LANGUAGE, operator: "set" },
          { member: LANGUAGE, operator: "notEquals", values: ["de"] },
        ],
      },
      {
        or: [
          { member: SOURCE, operator: "equals", values: ["Web"] },
          { member: SOURCE, operator: "notSet" },
        ],
      },
    ]);
  });

  test("a set / notSet and a no-value pick narrow another field's value list as the charts", async () => {
    records[fixture.datasetId] = [
      { [ACCOUNT]: "with-country", [COUNTRY]: "IT" },
      { [ACCOUNT]: "no-country" },
      { [ACCOUNT]: "de", [COUNTRY]: "DE" },
    ];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    answerFromRecords();

    const notSet = await readValues(
      dashboard.id,
      "f1",
      requestFilters([
        { field: ACCOUNT, operator: "equals" },
        { field: COUNTRY, operator: "notSet" },
      ])
    );
    expect(await valuesOf(notSet)).toEqual(["no-country"]);

    const itOrNone = await readValues(
      dashboard.id,
      "f1",
      requestFilters([
        { field: ACCOUNT, operator: "equals" },
        { field: COUNTRY, operator: "equals", values: ["IT", NO_VALUE_PICK] },
      ])
    );
    expect(await valuesOf(itOrNone)).toEqual(["no-country", "with-country"]);
  });

  test("lists which of a yes/no field's values occur", async () => {
    const BOOLEAN = "FeedbackRecords.valueBoolean";
    records[fixture.datasetId] = [{ [BOOLEAN]: "true" }, { [BOOLEAN]: "true" }, { [ACCOUNT]: "x" }];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    answerFromRecords();

    const response = await readValues(
      dashboard.id,
      "f1",
      requestFilters([{ field: BOOLEAN, operator: "equals" }])
    );
    expect(response.status).toBe(200);
    expect(await valuesOf(response)).toEqual(["true"]);
  });
});

describe("filters locked on the dashboard (ENG-6900)", () => {
  test("narrow every chart read, a viewer's included, under the request's own filters", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id], [filterOf(1, SOURCE, "equals", ["Web"])]);

    expect((await readData(dashboard.id, chart.id, {}, fixture.users.viewer)).status).toBe(200);
    expect(cubeFake.calls[0].query.filters).toEqual([
      { member: SOURCE, operator: "equals", values: ["Web"] },
    ]);

    await readData(
      dashboard.id,
      chart.id,
      requestFilters([{ field: LANGUAGE, operator: "equals", values: ["de"] }]),
      fixture.users.viewer
    );
    expect(cubeFake.calls[1].query.filters).toEqual([
      { member: SOURCE, operator: "equals", values: ["Web"] },
      { member: LANGUAGE, operator: "equals", values: ["de"] },
    ]);
  });

  test("cannot be replaced by a request filter of the same field: both apply", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id], [filterOf(1, SOURCE, "equals", ["Web"])]);

    await readData(
      dashboard.id,
      chart.id,
      requestFilters([{ field: SOURCE, operator: "equals", values: ["App"] }])
    );
    expect(cubeFake.calls[0].query.filters).toEqual([
      { member: SOURCE, operator: "equals", values: ["Web"] },
      { member: SOURCE, operator: "equals", values: ["App"] },
    ]);
  });

  test("answer an empty chart naming the saved label when the dataset lacks the locked field", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const missing: TLockedDashboardFilter = {
      id: filterId(9),
      field: "FeedbackRecords.ed_area_manager",
      operator: "equals",
      label: "Area Manager",
      values: ["Bianchi"],
    };
    const dashboard = await createDashboard([chart.id], [missing]);

    const data = await dataOf(await readData(dashboard.id, chart.id, {}, fixture.users.viewer));
    expect(data.rows).toEqual([]);
    expect(data.unfilterableFilters).toEqual([{ id: "locked.0", label: "Area Manager" }]);
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("narrow a value list for a viewer as they narrow the charts", async () => {
    records[fixture.datasetId] = [
      { [ACCOUNT]: "it", [COUNTRY]: "IT" },
      { [ACCOUNT]: "de", [COUNTRY]: "DE" },
    ];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id], [filterOf(1, COUNTRY, "equals", ["IT"])]);
    answerFromRecords();

    const response = await readValues(
      dashboard.id,
      "f1",
      requestFilters([{ field: ACCOUNT, operator: "equals" }]),
      fixture.users.viewer
    );
    expect(response.status).toBe(200);
    expect(await valuesOf(response)).toEqual(["it"]);
  });
});

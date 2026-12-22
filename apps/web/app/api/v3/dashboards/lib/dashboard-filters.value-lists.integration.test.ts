import {
  ACCOUNT,
  COUNTRY,
  FREE_TEXT,
  SOURCE,
  answerFromRecords,
  fixture,
  readValues,
  records,
  secondDatasetId,
  valuesOf,
} from "./__mocks__/dashboard-filters-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TChartQuery } from "@formbricks/types/analysis";
import { cubeFake } from "@/integration/cube-fake";
import { createTestDashboard } from "@/integration/dashboard-rows";
import { outcomeOf } from "@/integration/dashboards-fixture";
import { type TLockedDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { ZV3DashboardFilterValues } from "./resources";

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

describe("GET /api/v3/dashboards/{dashboardId}/filters/{filterId}/values (ENG-6927)", () => {
  // The read names its own filters: "account" is the one whose values are listed, "country" narrows it.
  const RULES = {
    "filter[account]": `equals:${ACCOUNT}`,
    "filter[country]": `equals:${COUNTRY}`,
  };

  test("equals the union of what each chart lets through, and never a value outside every chart's rules", async () => {
    // Chart 1 lets country IT through; chart 2 lets source Web through. "leak" is DE + App: each of its
    // fields passes one chart's rule, the record passes neither.
    records[fixture.datasetId] = [
      { [ACCOUNT]: "it-app", [COUNTRY]: "IT", [SOURCE]: "App" },
      { [ACCOUNT]: "de-web", [COUNTRY]: "DE", [SOURCE]: "Web" },
      { [ACCOUNT]: "leak", [COUNTRY]: "DE", [SOURCE]: "App" },
    ];
    const one = await createChart({
      measures: ["FeedbackRecords.count"],
      filters: [{ member: COUNTRY, operator: "equals", values: ["IT"] }],
    });
    const two = await createChart({
      measures: ["FeedbackRecords.count"],
      filters: [{ member: SOURCE, operator: "equals", values: ["Web"] }],
    });
    const dashboard = await createDashboard([one.id, two.id], []);
    answerFromRecords();

    const response = await readValues(dashboard.id, "account", RULES);

    expect(response.status).toBe(200);
    expect(await valuesOf(response)).toEqual(["de-web", "it-app"]);
    expect(cubeFake.calls).toHaveLength(1);
    expect(cubeFake.calls[0].claims.source).toBe("v3.dashboards.filterValues");
  });

  test("asks one query per dataset, merges them, and leaves out a dataset missing another picked field", async () => {
    records[fixture.datasetId] = [{ [ACCOUNT]: "a1", [COUNTRY]: "IT" }];
    records[secondDatasetId] = [
      { [ACCOUNT]: "b1", [COUNTRY]: "IT" },
      { [ACCOUNT]: "b2", [COUNTRY]: "DE" },
    ];
    const one = await createChart({ measures: ["FeedbackRecords.count"] });
    const two = await createChart({ measures: ["FeedbackRecords.count"] }, secondDatasetId);
    const dashboard = await createDashboard([one.id, two.id], []);
    answerFromRecords();

    expect(await valuesOf(await readValues(dashboard.id, "account", RULES))).toEqual(["a1", "b1", "b2"]);
    expect(cubeFake.calls).toHaveLength(2);

    expect(
      await valuesOf(await readValues(dashboard.id, "account", { ...RULES, "picks[country]": "IT" }))
    ).toEqual(["a1", "b1"]);
    // Its own pick never narrows it.
    expect(
      await valuesOf(await readValues(dashboard.id, "account", { ...RULES, "picks[account]": "a1" }))
    ).toEqual(["a1", "b1", "b2"]);
  });

  test("lists 100 of 20,000 values with hasMore, and narrows them with search", async () => {
    records[fixture.datasetId] = Array.from({ length: 20_000 }, (_, i) => ({
      [ACCOUNT]: `account-${String(i).padStart(5, "0")}`,
    }));
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    answerFromRecords();

    const all = ZV3DashboardFilterValues.parse(
      (await (await readValues(dashboard.id, "account", RULES)).json()).data
    );
    expect(all.values).toHaveLength(100);
    expect(all.hasMore).toBe(true);

    const searched = ZV3DashboardFilterValues.parse(
      (await (await readValues(dashboard.id, "account", { ...RULES, search: "ACCOUNT-1999" })).json()).data
    );
    expect(searched.values.map((v) => v.value)).toEqual(
      Array.from({ length: 10 }, (_, i) => `account-1999${i}`)
    );
    expect(searched.hasMore).toBe(false);
  });

  test("answers a repeated ask from the cache without Cube, and asks again for other picks", async () => {
    records[fixture.datasetId] = [{ [ACCOUNT]: "a", [COUNTRY]: "IT" }];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id], []);
    answerFromRecords();

    await readValues(dashboard.id, "account", RULES);
    await readValues(dashboard.id, "account", RULES, fixture.users.viewer);
    expect(cubeFake.calls).toHaveLength(1);

    await readValues(dashboard.id, "account", { ...RULES, "picks[country]": "IT" });
    expect(cubeFake.calls).toHaveLength(2);
  });

  test("answers 422 for a filter the request does not name and for one that takes a typed value", async () => {
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    const params = {
      "filter[typed]": `contains:${ACCOUNT}`,
      // Free text with equals is still typed: listing it would hand readers every record's text (D1).
      "filter[free]": `equals:${FREE_TEXT}`,
    };

    for (const id of ["free", "unnamed", "typed"]) {
      expect(await outcomeOf(await readValues(dashboard.id, id, params))).toEqual({
        status: 422,
        code: "unprocessable_content",
      });
    }
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("asks Cube again once a widget's chart is edited, though the dashboard is not (S7)", async () => {
    records[fixture.datasetId] = [{ [ACCOUNT]: "a", [COUNTRY]: "IT" }];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    answerFromRecords();

    await readValues(dashboard.id, "account", RULES);
    await prisma.chart.update({
      where: { id: chart.id },
      data: {
        query: {
          measures: ["FeedbackRecords.count"],
          filters: [{ member: COUNTRY, operator: "equals", values: ["DE"] }],
        },
      },
    });
    const after = await readValues(dashboard.id, "account", RULES);

    expect(cubeFake.calls).toHaveLength(2);
    expect(await valuesOf(after)).toEqual([]);
  });

  test("lists only the groups a top-N chart shows (S6)", async () => {
    records[fixture.datasetId] = [
      { [ACCOUNT]: "a", [COUNTRY]: "IT" },
      { [ACCOUNT]: "b", [COUNTRY]: "DE" },
    ];
    const topOne = await createChart({
      measures: ["FeedbackRecords.count"],
      dimensions: [ACCOUNT],
      order: [["FeedbackRecords.count", "desc"]],
      limit: 1,
    });
    const dashboard = await createDashboard([topOne.id]);
    // The chart's own query is answered with its one shown group.
    cubeFake.respond = ({ query }) =>
      (query.measures ?? []).length > 0 ? [{ [ACCOUNT]: "b", "FeedbackRecords.count": 1 }] : [];

    const response = await readValues(dashboard.id, "account", RULES);

    expect(await valuesOf(response)).toEqual(["b"]);
    expect(cubeFake.calls).toHaveLength(1);
  });

  test("answers an empty list without Cube for a dashboard with no charts, and refuses an outsider", async () => {
    const dashboard = await createDashboard([]);
    const response = await readValues(dashboard.id, "account", RULES);
    expect(ZV3DashboardFilterValues.parse((await response.json()).data)).toEqual({
      values: [],
      hasMore: false,
    });
    expect(cubeFake.calls).toHaveLength(0);

    expect((await readValues(dashboard.id, "account", RULES, fixture.users.outsider)).status).toBe(403);
  });
});

describe("a value list's labels: an answer's option (PR #9925 review)", () => {
  const OPTION = "FeedbackRecords.valueId";
  const RULES = { "filter[option]": `equals:${OPTION}` };

  /** A survey with one single-select question, mapped into `datasetId` through a feedback source. */
  const mapSurvey = async (datasetId: string, choices: { id: string; label: string }[]) => {
    const survey = await prisma.survey.create({
      data: {
        name: `Survey ${++sequence}`,
        workspaceId: fixture.workspaceId,
        status: "inProgress",
        blocks: [
          {
            id: `block${sequence}`,
            name: "Block",
            elements: [
              {
                id: "delivery",
                type: "multipleChoiceSingle",
                headline: { default: "How was delivery?" },
                required: false,
                shuffleOption: "none",
                choices: choices.map(({ id, label }) => ({ id, label: { default: label } })),
              },
            ],
          },
        ] as never,
      },
    });
    const source = await prisma.feedbackSource.create({
      data: {
        name: `Source ${sequence}`,
        type: "formbricks_survey",
        workspaceId: fixture.workspaceId,
        feedbackDirectoryId: datasetId,
      },
    });
    await prisma.feedbackSourceFormbricksMapping.create({
      data: {
        feedbackSourceId: source.id,
        workspaceId: fixture.workspaceId,
        surveyId: survey.id,
        elementId: "delivery",
        hubFieldType: "categorical",
      },
    });
  };

  test("gives each option its label from the dashboard's datasets only, and finds an option by its label", async () => {
    // A dataset of the same workspace that no chart on the dashboard reads: its survey names "secret".
    const outside = await prisma.feedbackDirectory.create({
      data: {
        name: "Not on the dashboard",
        organizationId: fixture.organizationId,
        workspaces: { create: { workspaceId: fixture.workspaceId } },
      },
    });
    await mapSurvey(fixture.datasetId, [
      { id: "lbl-late", label: "Late" },
      { id: "lbl-ontime", label: "On time" },
    ]);
    await mapSurvey(outside.id, [{ id: "lbl-secret", label: "Hidden label" }]);
    // The dashboard's records hold the outside option's id too, as a record from another source might.
    records[fixture.datasetId] = [
      { [OPTION]: "lbl-late" },
      { [OPTION]: "lbl-ontime" },
      { [OPTION]: "lbl-secret" },
    ];
    const chart = await createChart({ measures: ["FeedbackRecords.count"] });
    const dashboard = await createDashboard([chart.id]);
    answerFromRecords();

    const response = await readValues(dashboard.id, "option", RULES, fixture.users.viewer);
    expect(response.status).toBe(200);
    expect(ZV3DashboardFilterValues.parse((await response.json()).data)).toEqual({
      values: [
        // In label order: an id without a label sorts by its own text.
        { value: "lbl-late", label: "Late" },
        { value: "lbl-secret" },
        { value: "lbl-ontime", label: "On time" },
      ],
      hasMore: false,
    });

    expect(await valuesOf(await readValues(dashboard.id, "option", { ...RULES, search: "on t" }))).toEqual([
      "lbl-ontime",
    ]);
    // A label from outside the dashboard's datasets finds nothing either.
    expect(await valuesOf(await readValues(dashboard.id, "option", { ...RULES, search: "hidden" }))).toEqual(
      []
    );
  });
});

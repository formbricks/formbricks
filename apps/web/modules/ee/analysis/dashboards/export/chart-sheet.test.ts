import { describe, expect, test, vi } from "vitest";
import { buildExportContext } from "./__fixtures__/context";
import { buildChartSheet } from "./chart-sheet";
import type { TExportChart, TExportChartData } from "./types";

const context = buildExportContext({ "FeedbackRecords.responseTopic": "Response topic" });

const dates = (dateRange: string | [string, string]) => ({
  timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange }],
});

const sheetOf = (
  data: Pick<TExportChartData, "rows" | "query"> & Partial<TExportChartData>,
  type: TExportChart["type"] = "bar",
  pages: string[] = [],
  config: TExportChart["config"] = {}
) =>
  buildChartSheet(
    {
      name: "My chart",
      type,
      config,
      pages,
      result: {
        data: { optionLabels: {}, fieldLabels: {}, memberLabels: {}, unfilterableFilters: [], ...data },
      },
    },
    context
  );

/** Intl separates times and ranges with narrow spaces. */
const plain = (text: unknown) => String(text).replaceAll(/[\u2009\u202F]/g, " ");

describe("buildChartSheet", () => {
  test("writes groups by their label and measures as numbers", () => {
    const sheet = sheetOf(
      {
        query: {
          measures: ["FeedbackRecords.npsPromoterPercent", "FeedbackRecords.count"],
          dimensions: ["FeedbackRecords.sentiment"],
          ...dates("this month"),
        },
        rows: [
          {
            "FeedbackRecords.sentiment": "very_positive",
            "FeedbackRecords.npsPromoterPercent": "33.33333",
            "FeedbackRecords.count": "12",
          },
          {
            "FeedbackRecords.sentiment": null,
            "FeedbackRecords.npsPromoterPercent": null,
            "FeedbackRecords.count": "0",
          },
        ],
      },
      "bar",
      ["Overview", "Details"]
    );
    expect(sheet.intro.map(plain)).toEqual([
      "My chart",
      "Page: Overview and Details",
      // The zone's 25 December, though it is the 26th in UTC.
      "Date range: This month (Dec 1 – 25, 2026)",
    ]);
    expect(sheet.header).toHaveLength(3);
    expect(sheet.header[1]).toContain("%");
    expect(sheet.rows[0]).toEqual(["Very positive", 33.33, 12]);
    expect(sheet.rows[1].slice(1)).toEqual([null, 0]);
    expect(sheet.rows[1][0]).toBeTruthy();
  });

  test("shares drawn as 100% bars come with the score at the end of each bar, and other charts of them do not", () => {
    const segment = "FeedbackRecords.sentiment";
    const [promoters, passives, detractors] = [
      "FeedbackRecords.npsPromoterPercent",
      "FeedbackRecords.npsPassivePercent",
      "FeedbackRecords.npsDetractorPercent",
    ];
    const data = {
      query: { measures: [promoters, passives, detractors], dimensions: [segment] },
      rows: [
        { [segment]: "positive", [promoters]: "33.33333", [passives]: "13.33333", [detractors]: "53.33333" },
        { [segment]: "negative", [promoters]: null, [passives]: null, [detractors]: null },
      ],
    };
    const nps = sheetOf(data);
    expect(nps.header.slice(-2)).toEqual([expect.stringContaining("%"), "NPS: Score"]);
    expect(nps.rows).toEqual([
      ["Positive", 33.33, 13.33, 53.33, -20],
      ["Negative", null, null, null, null],
    ]);

    const [satisfied, neutral, dissatisfied] = [
      "FeedbackRecords.csatSatisfiedPercent",
      "FeedbackRecords.csatNeutralPercent",
      "FeedbackRecords.csatDissatisfiedPercent",
    ];
    const csat = sheetOf({
      query: { measures: [satisfied, neutral, dissatisfied], dimensions: [segment] },
      rows: [{ [segment]: "positive", [satisfied]: "75", [neutral]: "0", [dissatisfied]: "25" }],
    });
    expect(csat.header.at(-1)).toContain("CSAT: Score");
    expect(csat.rows).toEqual([["Positive", 75, 0, 25, 75]]);

    const withoutScore = [
      sheetOf(data, "matrix"),
      sheetOf(data, "bar", [], { stacked: false }),
      sheetOf({ ...data, query: { ...data.query, measures: [promoters, detractors] } }),
    ];
    for (const { header } of withoutScore) expect(header).not.toContain("NPS: Score");
  });

  test("names its measure even when no record fell in any of its hours", () => {
    const hour = "FeedbackRecords.collectedAt.hour";
    const sheet = sheetOf({
      query: { measures: ["FeedbackRecords.count"], ...dates("today") },
      rows: [{ [hour]: "2026-12-25T00:00:00.000" }, { [hour]: "2026-12-25T01:00:00.000" }],
    });
    expect(sheet.header).toHaveLength(2);
    expect(sheet.rows.map(([, count]) => count)).toEqual([null, null]);
  });

  test("marks a group the chart hides on the dashboard, and only there", () => {
    const [topic, sentiment] = ["FeedbackRecords.responseTopic", "FeedbackRecords.sentiment"];
    const data = {
      query: { measures: ["FeedbackRecords.count"], dimensions: [topic, sentiment] },
      rows: [
        { [topic]: "Pricing", [sentiment]: null, "FeedbackRecords.count": "3" },
        { [topic]: "Pricing", [sentiment]: "positive", "FeedbackRecords.count": "4" },
      ],
    };
    const hidden = sheetOf(data, "matrix");
    expect(hidden.rows).toEqual([
      ["Pricing", expect.stringMatching(/.+ \(not shown on the dashboard\)$/), 3],
      ["Pricing", "Positive", 4],
    ]);
    const cells = [sheetOf(data, "matrix", [], { showEmptyValues: true }), sheetOf(data, "key_drivers")];
    expect(cells.flatMap(({ rows }) => rows.flat()).join()).not.toContain("not shown");
  });

  test("a date answer keeps its stored day and a time reads as in the organization's zone, wherever the server is", () => {
    const [day, instant] = ["FeedbackRecords.valueDate", "FeedbackRecords.collectedAt"];
    try {
      for (const zone of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
        vi.stubEnv("TZ", zone);
        const sheet = sheetOf({
          query: { measures: ["FeedbackRecords.count"], dimensions: [day, instant] },
          // As Cube writes 2026-11-01T00:00Z and 2026-11-03T12:28Z for an organization in New York.
          rows: [
            {
              [day]: "2026-10-31T20:00:00.000",
              [instant]: "2026-11-03T07:28:00.000",
              "FeedbackRecords.count": "1",
            },
          ],
        });
        expect(sheet.rows[0].slice(0, 2).map(plain)).toEqual(["Nov 1, 2026", "Nov 3, 2026, 7:28 AM"]);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("reads time buckets as the days Cube cut them in, not as instants", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "month" as const }],
    };
    const key = "FeedbackRecords.collectedAt.month";
    const sheet = sheetOf({
      query,
      rows: [{ [key]: "2026-12-01T00:00:00.000", "FeedbackRecords.count": "4" }],
    });
    expect(sheet.rows).toEqual([["Dec 2026", 4]]);
    expect(sheet.intro).toContain("Date range: All time");
  });

  test("a Big number has the earlier value and the dates of both", () => {
    const query = { measures: ["FeedbackRecords.npsScore"], ...dates("this month") };
    const rows = [{ "FeedbackRecords.npsScore": "25" }];
    const comparison = {
      compareWith: "previousPeriod" as const,
      timeZone: "America/New_York",
      currentPeriod: { from: "2026-12-01", to: "2026-12-25" },
      earlierPeriod: { from: "2026-11-01", to: "2026-11-25" },
      earlierValue: 15,
    };
    const sheet = sheetOf({ query, rows, comparison }, "big_number");
    expect(sheet.header.slice(1)).toEqual(["Dates", "Earlier value", "Earlier dates", "Change"]);
    expect(sheet.rows[0].map((cell) => (typeof cell === "string" ? plain(cell) : cell))).toEqual([
      25,
      "Dec 1 – 25, 2026",
      15,
      "Nov 1 – 25, 2026",
      10,
    ]);
    const none = sheetOf({ query, rows, comparison: { ...comparison, earlierValue: null } }, "big_number");
    expect(none.rows[0].slice(2)).toEqual([null, expect.any(String), null]);
    expect(none.intro).toHaveLength(3);
    expect(sheetOf({ query, rows }, "big_number").rows).toEqual([[25]]);
  });

  test("a Big number without an answer still has the earlier value", () => {
    const sheet = sheetOf(
      {
        query: { measures: ["FeedbackRecords.npsScore"], ...dates("this month") },
        rows: [{ "FeedbackRecords.npsScore": null }],
        comparison: {
          compareWith: "previousPeriod",
          timeZone: "America/New_York",
          currentPeriod: { from: "2026-12-01", to: "2026-12-25" },
          earlierPeriod: { from: "2026-11-01", to: "2026-11-25" },
          earlierValue: 45,
        },
      },
      "big_number"
    );
    const [[value, , earlier, , change]] = sheet.rows;
    expect([value, earlier, change]).toEqual([null, 45, null]);
  });

  test("Key drivers lists each Topic's impact with its minimum and the filter it left out", () => {
    const sheet = sheetOf(
      {
        query: {
          measures: ["FeedbackRecords.npsScore"],
          dimensions: ["FeedbackRecords.responseTopic"],
        },
        rows: [
          {
            "FeedbackRecords.responseTopic": "Pricing",
            impact: -8.4375,
            "FeedbackRecords.npsScore": -17.6,
            "FeedbackRecords.npsCount": 125,
          },
        ],
        keyDrivers: {
          hasTopics: true,
          score: 16.6,
          answers: 632,
          minimumAnswers: 30,
          mentionedByAll: [],
          pickedTopics: ["Pricing"],
          ignoredFilters: [{ id: "f1", label: "FeedbackRecords.responseTopic" }],
        },
      },
      "key_drivers"
    );
    expect(sheet.header.slice(0, 2)).toEqual(["Topic", "Impact"]);
    expect(sheet.rows).toEqual([["Pricing", -8.44, -17.6, 125]]);
    expect(sheet.intro.join("\n")).toContain("30");
    expect(sheet.intro.at(-1)).toContain("Response topic");
  });

  const table = {
    query: {
      columns: [
        { id: "c1", type: "field" as const, field: "FeedbackRecords.collectedAt" },
        { id: "c2", type: "answer" as const, answerType: "number" as const, label: "Score", questions: [] },
        { id: "c3", type: "answer" as const, answerType: "text" as const, label: "Comment", questions: [] },
      ],
      ...dates(["2026-12-01", "2026-12-25"]),
    },
    rows: [{ id: "r1", c1: "2026-12-02T02:30:00.000Z", c2: 0, c3: "=1+1" }],
    table: {
      columns: [
        { id: "c1", label: "Collected at", type: "time" as const, sortable: true },
        { id: "c2", label: "Score", type: "number" as const, sortable: true },
        { id: "c3", label: "Comment", type: "text" as const, sortable: false },
      ],
      nextCursor: null,
    },
  };

  test("a Response table keeps scores as numbers and shows dates in the organization's zone", () => {
    const sheet = sheetOf(table as never, "response_table");
    expect(sheet.header.slice(1)).toEqual(["Score", "Comment"]);
    expect(sheet.rows[0].map((cell) => (typeof cell === "string" ? plain(cell) : cell))).toEqual([
      "Dec 1, 2026, 9:30 PM",
      0,
      "=1+1",
    ]);
    expect(sheet.intro).toHaveLength(2);
  });

  test("a Response table that was cut says how many responses there are", () => {
    const cut = { ...table, table: { ...table.table, totalResponses: 12_400 } };
    expect(sheetOf(cut as never, "response_table").intro).toContain("First 1 of 12,400 responses");
  });

  test("embedded data that holds numbers is written as numbers, whole columns only", () => {
    const [revenue, plan] = ["FeedbackRecords.ed_revenue_0a1b2c3d", "FeedbackRecords.ed_code_1a1b2c3d"];
    const listed = sheetOf(
      {
        query: {
          columns: [
            { id: "revenue", type: "field", field: revenue },
            { id: "code", type: "field", field: plan },
          ],
        },
        rows: [
          { id: "r1", revenue: "1200.5", code: "12" },
          { id: "r2", revenue: null, code: "007" },
        ],
        table: {
          columns: [
            { id: "revenue", label: "Revenue", type: "text", sortable: true },
            { id: "code", label: "Code", type: "text", sortable: true },
          ],
          sort: null,
          rowIds: ["r1", "r2"],
          nextCursor: null,
          timeZone: "UTC",
        },
      },
      "response_table"
    );
    expect(listed.rows).toEqual([
      [1200.5, "12"],
      [null, "007"],
    ]);

    const grouped = sheetOf({
      query: { measures: ["FeedbackRecords.count"], dimensions: [revenue] },
      rows: [
        { [revenue]: "40", "FeedbackRecords.count": "2" },
        { [revenue]: "1200.5", "FeedbackRecords.count": "1" },
      ],
    });
    expect(grouped.rows).toEqual([
      [40, 2],
      [1200.5, 1],
    ]);
  });

  test("groups named by a number keep every digit, and NaN or Infinity stays text", () => {
    const version = "FeedbackRecords.ed_version_0a1b2c3d";
    const groups = (...values: string[]) =>
      sheetOf({
        query: { measures: ["FeedbackRecords.count"], dimensions: [version] },
        rows: values.map((value) => ({ [version]: value, "FeedbackRecords.count": "1" })),
      }).rows.map(([group]) => group);
    expect(groups("1.001", "1.002")).toEqual([1.001, 1.002]);
    expect(groups("3", "NaN")).toEqual(["3", "NaN"]);
    expect(groups("Infinity")).toEqual(["Infinity"]);
  });

  test("a chart the file goes without says why", () => {
    const leftOut = (reason: "size" | "time") =>
      buildChartSheet(
        { name: "My chart", type: "bar", config: {}, pages: [], result: { leftOut: reason } },
        context
      );
    expect(leftOut("size")).toMatchObject({ rows: [], header: [] });
    expect(leftOut("size").intro[1]).toContain("too large");
    expect(leftOut("time").intro[1]).toContain("too long");
  });

  test("a chart with nothing to show, one that cannot be filtered and one that failed say so", () => {
    const query = { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.sentiment"] };
    expect(sheetOf({ query, rows: [] })).toMatchObject({
      header: [],
      rows: [],
      intro: ["My chart", "Date range: All time", "No data available"],
    });
    const unfilterable = sheetOf({
      query,
      rows: [],
      unfilterableFilters: [{ id: "f1", label: "FeedbackRecords.responseTopic" }],
    });
    expect(unfilterable.intro.at(-1)).toContain("Response topic");

    const failed = buildChartSheet(
      {
        name: "My chart",
        type: "bar",
        config: {},
        pages: [],
        result: { error: "The chart query took too long." },
      },
      context
    );
    expect(failed.intro.slice(1)).toEqual(["Failed to load chart data", "The chart query took too long."]);
    expect(failed.header).toEqual([]);
  });
});

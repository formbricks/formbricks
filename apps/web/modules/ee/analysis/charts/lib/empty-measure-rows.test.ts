import { describe, expect, test } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import {
  canDropEmptyMeasureRows,
  dropEmptyMeasureRows,
  withOptionIdFilter,
  withResponseTopicFieldTypeFilter,
} from "@/modules/ee/analysis/charts/lib/empty-measure-rows";

const CES_AVG = "FeedbackRecords.cesAverage";
const CSAT_AVG = "FeedbackRecords.csatAverage";
const FIELD_LABEL = "FeedbackRecords.fieldLabel";
const CREATED_AT = "FeedbackRecords.createdAt";

const groupedQuery: TChartQuery = {
  measures: [CES_AVG, CSAT_AVG],
  dimensions: [FIELD_LABEL],
};

describe("canDropEmptyMeasureRows", () => {
  test("allows dropping for a grouped, non-time query", () => {
    expect(canDropEmptyMeasureRows(groupedQuery)).toBe(true);
  });

  test("keeps a measure-only query intact, so the renderers decide whether its one row is empty", () => {
    expect(canDropEmptyMeasureRows({ measures: [CES_AVG] })).toBe(false);
    expect(canDropEmptyMeasureRows({ measures: [CES_AVG], dimensions: [] })).toBe(false);
  });

  test("keeps a time series intact, so empty buckets stay gaps instead of closing up", () => {
    expect(
      canDropEmptyMeasureRows({
        ...groupedQuery,
        timeDimensions: [{ dimension: CREATED_AT, granularity: "day" }],
      })
    ).toBe(false);
  });

  test("allows dropping when a time dimension is only a date-range filter", () => {
    expect(
      canDropEmptyMeasureRows({
        ...groupedQuery,
        timeDimensions: [{ dimension: CREATED_AT, dateRange: ["2026-09-01", "2026-09-10"] }],
      })
    ).toBe(true);
  });

  test("keeps a query that selects no measures intact", () => {
    expect(canDropEmptyMeasureRows({ dimensions: [FIELD_LABEL] })).toBe(false);
  });
});

describe("dropEmptyMeasureRows", () => {
  test("drops questions that carry none of the selected measures", () => {
    const rows = [
      { [FIELD_LABEL]: "How easy was it?", [CES_AVG]: "4.5", [CSAT_AVG]: null },
      { [FIELD_LABEL]: "Which match does this feedback relate to?", [CES_AVG]: null, [CSAT_AVG]: null },
      { [FIELD_LABEL]: "Gender", [CES_AVG]: null, [CSAT_AVG]: null },
      { [FIELD_LABEL]: "How satisfied are you?", [CES_AVG]: null, [CSAT_AVG]: "4.1" },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual([rows[0], rows[3]]);
  });

  test("keeps a measured zero — it is a reading, not a missing value", () => {
    const rows = [
      { [FIELD_LABEL]: "Would you recommend us?", [CES_AVG]: 0, [CSAT_AVG]: null },
      { [FIELD_LABEL]: "Gender", [CES_AVG]: null, [CSAT_AVG]: null },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual([rows[0]]);
  });

  test("treats an empty string and a missing column as empty", () => {
    const rows = [
      { [FIELD_LABEL]: "Gender", [CES_AVG]: "", [CSAT_AVG]: undefined },
      { [FIELD_LABEL]: "How easy was it?", [CES_AVG]: "3", [CSAT_AVG]: undefined },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual([rows[1]]);
  });

  test("keeps a row whose only reading is a measure the first row omits", () => {
    const rows = [
      { [FIELD_LABEL]: "How easy was it?", [CES_AVG]: "4.5" },
      { [FIELD_LABEL]: "How satisfied are you?", [CSAT_AVG]: "4.1" },
      { [FIELD_LABEL]: "Gender" },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual([rows[0], rows[1]]);
  });

  test("keeps every row when the result names none of the query's measures", () => {
    const rows = [
      { [FIELD_LABEL]: "Gender", "FeedbackRecords.count": null },
      { [FIELD_LABEL]: "How easy was it?", "FeedbackRecords.count": null },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual(rows);
  });

  test("leaves a time series untouched, empty buckets included", () => {
    const rows = [
      { [`${CREATED_AT}.day`]: "2026-09-01", [CES_AVG]: "4.5" },
      { [`${CREATED_AT}.day`]: "2026-09-02", [CES_AVG]: null },
      { [`${CREATED_AT}.day`]: "2026-09-03", [CES_AVG]: "4.2" },
    ];
    const query: TChartQuery = {
      measures: [CES_AVG],
      dimensions: [FIELD_LABEL],
      timeDimensions: [{ dimension: CREATED_AT, granularity: "day" }],
    };

    expect(dropEmptyMeasureRows(rows, query)).toEqual(rows);
  });

  test("leaves a measure-only row untouched even when the measure is null", () => {
    const rows = [{ [CES_AVG]: null }];

    expect(dropEmptyMeasureRows(rows, { measures: [CES_AVG] })).toEqual(rows);
  });

  test("returns an empty result unchanged", () => {
    expect(dropEmptyMeasureRows([], groupedQuery)).toEqual([]);
  });

  test("drops every row when no group answers any measure", () => {
    const rows = [
      { [FIELD_LABEL]: "Gender", [CES_AVG]: null, [CSAT_AVG]: null },
      { [FIELD_LABEL]: "Nationality", [CES_AVG]: null, [CSAT_AVG]: null },
    ];

    expect(dropEmptyMeasureRows(rows, groupedQuery)).toEqual([]);
  });
});

describe("the injected response base (ENG-3331)", () => {
  test("does not keep a row alive that no selected measure answers for", () => {
    const query: TChartQuery = { measures: ["FeedbackRecords.npsScore"], dimensions: [FIELD_LABEL] };
    const rows = [
      { [FIELD_LABEL]: "Recommend us?", "FeedbackRecords.npsScore": 40, "FeedbackRecords.npsCount": 25 },
      { [FIELD_LABEL]: "Anything else?", "FeedbackRecords.npsScore": null, "FeedbackRecords.npsCount": 0 },
    ];
    expect(dropEmptyMeasureRows(rows, query)).toEqual([rows[0]]);
  });
});

describe("withOptionIdFilter", () => {
  const VALUE_ID = "FeedbackRecords.valueId";
  const COUNT = "FeedbackRecords.count";
  const optionFilter = { member: VALUE_ID, operator: "set" };

  test("requires an option id when grouping by it", () => {
    expect(withOptionIdFilter({ measures: [COUNT], dimensions: [VALUE_ID] })).toEqual({
      measures: [COUNT],
      dimensions: [VALUE_ID],
      filters: [optionFilter],
    });
  });

  test("keeps the query's own filters and adds the option filter beside them", () => {
    const own = { member: FIELD_LABEL, operator: "equals" as const, values: ["Plan"] };
    expect(
      withOptionIdFilter({ measures: [COUNT], dimensions: [FIELD_LABEL, VALUE_ID], filters: [own] }).filters
    ).toEqual([own, optionFilter]);
  });

  test("leaves a grouping that is not by option id untouched", () => {
    const query: TChartQuery = { measures: [COUNT], dimensions: [FIELD_LABEL] };
    expect(withOptionIdFilter(query)).toEqual(query);
  });

  test("does not mutate the query it is given", () => {
    const query: TChartQuery = { measures: [COUNT], dimensions: [VALUE_ID] };
    withOptionIdFilter(query);
    expect(query.filters).toBeUndefined();
  });
});

describe("withResponseTopicFieldTypeFilter (ENG-6989)", () => {
  const RESPONSE_TOPIC = "FeedbackRecords.responseTopic";
  const RESPONSE_SUBTOPIC = "FeedbackRecords.responseSubtopic";
  const NPS_SCORE = "FeedbackRecords.npsScore";
  const NPS_AVERAGE = "FeedbackRecords.npsAverage";
  const NPS_COUNT = "FeedbackRecords.npsCount";
  const narrowedTo = (family: string) => ({
    member: "FeedbackRecords.fieldType",
    operator: "equals",
    values: [family],
  });

  test.each([
    ["NPS", [NPS_SCORE, NPS_AVERAGE], "nps"],
    ["CSAT", ["FeedbackRecords.csatScore"], "csat"],
    ["CES", ["FeedbackRecords.cesAverage"], "ces"],
    ["rating", ["FeedbackRecords.ratingAverage"], "rating"],
  ])("narrows %s scores grouped by response topic to that field type", (_label, measures, family) => {
    const query: TChartQuery = { measures, dimensions: [RESPONSE_TOPIC] };
    expect(withResponseTopicFieldTypeFilter(query).filters).toEqual([narrowedTo(family)]);
  });

  test("narrows a one-row query filtered by response subtopic, counts included", () => {
    const query: TChartQuery = {
      measures: [NPS_SCORE, NPS_COUNT],
      filters: [{ member: RESPONSE_SUBTOPIC, operator: "equals", values: ["Billing › Refunds"] }],
    };
    expect(withResponseTopicFieldTypeFilter(query).filters).toEqual([
      ...(query.filters ?? []),
      narrowedTo("nps"),
    ]);
  });

  test.each([
    // A group with no NPS answer keeps its row with a count of 0; narrowing would drop it.
    ["a grouped count", { measures: [NPS_SCORE, NPS_COUNT], dimensions: [RESPONSE_TOPIC] }],
    // An empty month is a gap in a time series; narrowing would close it.
    [
      "a time series",
      {
        measures: [NPS_SCORE],
        dimensions: [RESPONSE_TOPIC],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "month" as const }],
      },
    ],
    [
      "two score families",
      { measures: [NPS_SCORE, "FeedbackRecords.csatScore"], dimensions: [RESPONSE_TOPIC] },
    ],
    [
      "a measure of no family",
      { measures: ["FeedbackRecords.uniqueResponses"], dimensions: [RESPONSE_TOPIC] },
    ],
    // Narrowing removes empty groups before Cube skips `offset` of them: a page would start elsewhere.
    [
      "a page after the first",
      { measures: [NPS_SCORE], dimensions: [RESPONSE_TOPIC], offset: 1, limit: 100 },
    ],
    [
      "a filter on a measure of another kind",
      {
        measures: [NPS_SCORE],
        dimensions: [RESPONSE_TOPIC],
        filters: [{ member: "FeedbackRecords.count", operator: "gt", values: ["50"] }],
      },
    ],
    [
      "an order by a measure of another kind",
      { measures: [NPS_SCORE], dimensions: [RESPONSE_TOPIC], order: { "FeedbackRecords.count": "desc" } },
    ],
    // No measure to read empty, so nothing would drop the groups narrowing removes: "NPS not set" keeps them.
    [
      "groups with no measure, filtered by a score",
      {
        measures: [],
        dimensions: [RESPONSE_TOPIC],
        filters: [{ member: NPS_SCORE, operator: "notSet" }],
      },
    ],
    ["the record's own topic", { measures: [NPS_SCORE], dimensions: ["FeedbackRecords.topic"] }],
    ["no topic at all", { measures: [NPS_SCORE], dimensions: [FIELD_LABEL] }],
  ])("leaves %s as it is", (_label, query) => {
    expect(withResponseTopicFieldTypeFilter(query as TChartQuery)).toBe(query);
  });

  test("narrows a query filtered by a measure of the same score, which counts the same answers", () => {
    const query: TChartQuery = {
      measures: [NPS_SCORE],
      dimensions: [RESPONSE_TOPIC],
      filters: [{ member: NPS_COUNT, operator: "gt", values: ["5"] }],
    };
    expect(withResponseTopicFieldTypeFilter(query).filters).toEqual([
      ...(query.filters ?? []),
      narrowedTo("nps"),
    ]);
  });

  test("does not add the filter twice", () => {
    const query: TChartQuery = {
      measures: [NPS_SCORE],
      dimensions: [RESPONSE_TOPIC],
      filters: [narrowedTo("nps")],
    };
    expect(withResponseTopicFieldTypeFilter(query)).toBe(query);
  });
});

import { describe, expect, test } from "vitest";
import { ZChartConfig, ZChartQuery } from "@formbricks/types/analysis";
import { DATE_RANGE_PRESETS } from "@/lib/date-ranges";
import { prepareQueryForChartType } from "@/modules/ee/analysis/charts/lib/big-number";
import { buildCubeQuery, parseQueryToState } from "@/modules/ee/analysis/lib/query-builder";
import {
  FEEDBACK_DIMENSION_IDS,
  FEEDBACK_MEASURE_IDS,
  getMeasureAxisDomain,
  getResponseBaseMeasureId,
} from "@/modules/ee/analysis/lib/schema-definition";
import { TOPIC_FIELDS } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { CHART_PRESET_IDS, type TPresetDataset, getChartPreset } from "./chart-presets";
import { parseResponseTableState } from "./response-table-builder";

const SEGMENT = "FeedbackRecords.ed_customer_segment";
const dataset: TPresetDataset = {
  embeddedFields: [
    { name: "FeedbackRecords.ed_channel", key: "channel" },
    { name: SEGMENT, key: "Customer Segment" },
  ],
  responseTableQuestions: [
    { id: "q-nps", label: "NPS", answerType: "nps", surveyNames: [] },
    { id: "q-why", label: "Why?", answerType: "text", surveyNames: [] },
    { id: "q-more", label: "Anything else?", answerType: "text", surveyNames: [] },
  ],
  commentLabel: "Comment",
};

/** The presets that are one Cube query of measures; Latest comments is a Response table's own. */
const MEASURE_PRESET_IDS = CHART_PRESET_IDS.filter((id) => id !== "latest_comments");

const emptyState = {
  selectedMeasures: [],
  selectedDimensions: [],
  filters: [],
  filterLogic: "and" as const,
  timeDimension: null,
};

describe.each(MEASURE_PRESET_IDS)("the %s preset", (id) => {
  const preset = getChartPreset(id, dataset);

  test("is a valid chart query and config", () => {
    expect(ZChartQuery.parse(preset.query)).toEqual(preset.query);
    expect(ZChartConfig.parse(preset.config)).toEqual(preset.config);
  });

  test("only references members the chart builder offers", () => {
    const members = [
      ...(preset.query.measures ?? []),
      ...(preset.query.dimensions ?? []),
      ...(preset.query.timeDimensions ?? []).map((td) => td.dimension),
      ...(preset.query.filters ?? []).flatMap((filter) => ("member" in filter ? [filter.member] : [])),
    ];
    for (const member of members) {
      expect([
        ...FEEDBACK_MEASURE_IDS,
        ...FEEDBACK_DIMENSION_IDS,
        ...TOPIC_FIELDS.map((field) => field.id),
        SEGMENT,
      ]).toContain(member);
    }
    for (const td of preset.query.timeDimensions ?? []) {
      expect(DATE_RANGE_PRESETS).toContain(td.dateRange);
    }
  });

  // The builder edits a preset through its form state. A query that did not survive the round trip
  // would drift on open and be re-run, or lose a filter, the moment the user touched it.
  test("round-trips through the builder's form state unchanged", () => {
    expect(buildCubeQuery({ ...emptyState, ...parseQueryToState(preset.query) })).toEqual(preset.query);
    expect(prepareQueryForChartType(preset.query, preset.chartType)).toBe(preset.query);
  });

  test.skipIf(id.startsWith("topics_"))(
    "has a response base, so its chart says how many records it rests on",
    () => {
      expect(getResponseBaseMeasureId(preset.query.measures ?? [])).toBeDefined();
    }
  );
});

describe("chart presets", () => {
  test("Latest comments puts every open question in one column, newest first", () => {
    const { chartType, query } = getChartPreset("latest_comments", dataset);
    expect(chartType).toBe("response_table");
    const columns = parseResponseTableState(query).columns;
    expect(columns.map(({ id }) => id)).toEqual(["collected-at", "comment", "sentiment"]);
    expect(columns[1]).toMatchObject({ questionIds: ["q-why", "q-more"], label: "Comment" });
    expect(query).not.toHaveProperty("sort");
  });

  test("what a dataset does not have is left for the editor to pick", () => {
    const bare = { embeddedFields: [], responseTableQuestions: [], commentLabel: "Comment" };
    expect(parseResponseTableState(getChartPreset("latest_comments", bare).query).columns).toHaveLength(2);
    expect(getChartPreset("topics_by_segment", bare).query.dimensions).toEqual(["FeedbackRecords.topic"]);
  });

  test("over-time presets chart a score on its fixed range, weekly over the last 90 days", () => {
    for (const id of ["nps_over_time", "csat_over_time"] as const) {
      const { query, chartType, config } = getChartPreset(id, dataset);
      expect(chartType).toBe("area");
      expect(config).toEqual({ areaDisplay: "line" });
      expect(getMeasureAxisDomain(query.measures?.[0] ?? "")).toBeDefined();
      expect(query.timeDimensions).toEqual([
        { dimension: "FeedbackRecords.collectedAt", granularity: "week", dateRange: "last 90 days" },
      ]);
    }
  });

  test("breakdown presets group by value band and count the base itself", () => {
    expect(getChartPreset("nps_breakdown", dataset).query).toMatchObject({
      measures: ["FeedbackRecords.npsCount"],
      dimensions: ["FeedbackRecords.valueBand"],
      filters: [{ member: "FeedbackRecords.fieldType", operator: "equals", values: ["nps"] }],
    });
    expect(getResponseBaseMeasureId(["FeedbackRecords.npsCount"])).toBe("FeedbackRecords.npsCount");
    expect(getChartPreset("csat_breakdown", dataset).query).toMatchObject({
      measures: ["FeedbackRecords.csatCount"],
      dimensions: ["FeedbackRecords.valueBand"],
      filters: [{ member: "FeedbackRecords.fieldType", operator: "equals", values: ["csat"] }],
    });
  });
});

import type { TFunction } from "i18next";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { TDatasetBuilderFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import {
  MAX_RESPONSE_TABLE_QUESTIONS,
  RESPONSE_COLLECTED_AT_FIELD,
  type TResponseTableQuery,
} from "@/modules/ee/analysis/lib/response-table/query";
import { SENTIMENT_DIMENSION_ID } from "@/modules/ee/analysis/lib/schema-definition";
import {
  RESPONSE_TOPIC_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
} from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { AnalyticsResponse, TChartType } from "@/modules/ee/analysis/types/analysis";

/**
 * Starting points for the metrics most people chart first. A preset only prefills the builder: the
 * saved chart is an ordinary chart, and nothing records that a preset produced it. The axis range,
 * band colors and response base are not stored here either — they follow from the members at render
 * time, so a chart built by hand from the same members looks the same.
 */
export const CHART_PRESET_IDS = [
  "nps_over_time",
  "nps_breakdown",
  "csat_over_time",
  "csat_breakdown",
  "nps_drivers",
  "latest_comments",
  "topics_by_sentiment",
  "topics_by_segment",
  "topics_over_time",
] as const;

export type TChartPresetId = (typeof CHART_PRESET_IDS)[number];

export interface TChartPreset {
  id: TChartPresetId;
  chartType: TChartType;
  query: TChartQuery;
  config: TChartConfig;
}

/** The presets whose query names what the dataset holds. */
type TDatasetPresetId = "latest_comments" | "topics_by_segment";

/** What a dataset has for a preset to name. */
export type TPresetDataset = Pick<TDatasetBuilderFields, "embeddedFields" | "responseTableQuestions"> & {
  /** What the column of comments is called. */
  commentLabel: string;
};

const fieldTypeFilter = (fieldType: "nps" | "csat"): TChartQuery["filters"] => [
  { member: "FeedbackRecords.fieldType", operator: "equals", values: [fieldType] },
];

const weeklyOverLast90Days: TChartQuery["timeDimensions"] = [
  { dimension: "FeedbackRecords.collectedAt", granularity: "week", dateRange: "last 90 days" },
];

// The breakdowns count with npsCount / csatCount rather than the generic count: under the fieldType
// filter the numbers are identical, and the chart's response base then resolves to its own measure.
// The fieldType filter stays on the breakdown so a directory holding both scales never shows the
// other scale's bands.
const CHART_PRESETS: Record<Exclude<TChartPresetId, TDatasetPresetId>, TChartPreset> = {
  nps_over_time: {
    id: "nps_over_time",
    chartType: "area",
    query: {
      measures: ["FeedbackRecords.npsScore"],
      timeDimensions: weeklyOverLast90Days,
      filters: fieldTypeFilter("nps"),
    },
    config: { areaDisplay: "line" },
  },
  nps_breakdown: {
    id: "nps_breakdown",
    chartType: "pie",
    query: {
      measures: ["FeedbackRecords.npsCount"],
      dimensions: ["FeedbackRecords.valueBand"],
      filters: fieldTypeFilter("nps"),
    },
    config: { pieDisplay: "pie" },
  },
  csat_over_time: {
    id: "csat_over_time",
    chartType: "area",
    query: {
      measures: ["FeedbackRecords.csatScore"],
      timeDimensions: weeklyOverLast90Days,
      filters: fieldTypeFilter("csat"),
    },
    config: { areaDisplay: "line" },
  },
  csat_breakdown: {
    id: "csat_breakdown",
    chartType: "pie",
    query: {
      measures: ["FeedbackRecords.csatCount"],
      dimensions: ["FeedbackRecords.valueBand"],
      filters: fieldTypeFilter("csat"),
    },
    config: { pieDisplay: "pie" },
  },
  nps_drivers: {
    id: "nps_drivers",
    chartType: "key_drivers",
    query: { measures: ["FeedbackRecords.npsScore"], dimensions: [RESPONSE_TOPIC_DIMENSION_ID] },
    config: {},
  },
  topics_by_sentiment: {
    id: "topics_by_sentiment",
    chartType: "bar",
    query: {
      measures: ["FeedbackRecords.count"],
      dimensions: [TOPIC_DIMENSION_ID, "FeedbackRecords.sentiment"],
    },
    config: { barOrientation: "horizontal", stacked: true },
  },
  topics_over_time: {
    id: "topics_over_time",
    chartType: "area",
    query: {
      measures: ["FeedbackRecords.count"],
      dimensions: [TOPIC_DIMENSION_ID],
      timeDimensions: [
        { dimension: "FeedbackRecords.collectedAt", granularity: "month", dateRange: "last 6 months" },
      ],
    },
    config: { areaDisplay: "line" },
  },
};

/** The embedded data a segment is most likely in: the key named so, else the first the dataset has. */
const findSegmentField = ({ embeddedFields }: TPresetDataset): string | undefined =>
  (embeddedFields.find(({ key }) => /segment/i.test(key)) ?? embeddedFields[0])?.name;

/** The open questions in one column, as many as a column takes, so comments show whichever survey asked for them. */
const getLatestCommentsQuery = ({ responseTableQuestions, commentLabel }: TPresetDataset) => {
  const questionIds = responseTableQuestions
    .filter(({ answerType }) => answerType === "text")
    .slice(0, MAX_RESPONSE_TABLE_QUESTIONS)
    .map(({ id }) => id);
  const query: TResponseTableQuery = {
    columns: [
      { id: "collected-at", type: "field", field: RESPONSE_COLLECTED_AT_FIELD },
      ...(questionIds.length > 0
        ? [
            {
              id: "comment",
              type: "answer" as const,
              answerType: "text" as const,
              questionIds,
              label: commentLabel,
            },
          ]
        : []),
      { id: "sentiment", type: "field", field: SENTIMENT_DIMENSION_ID },
    ],
  };
  return query as TChartQuery;
};

/** The presets that mean nothing for a dataset without Topics. */
export const isTopicPreset = (id: TChartPresetId): boolean =>
  id === "nps_drivers" || id.startsWith("topics_");

export const getChartPreset = (id: TChartPresetId, dataset: TPresetDataset): TChartPreset => {
  if (id === "latest_comments") {
    return { id, chartType: "response_table", query: getLatestCommentsQuery(dataset), config: {} };
  }
  if (id === "topics_by_segment") {
    const segment = findSegmentField(dataset);
    return {
      id,
      chartType: "matrix",
      query: {
        measures: ["FeedbackRecords.count"],
        dimensions: [TOPIC_DIMENSION_ID, ...(segment ? [segment] : [])],
      },
      config: {},
    };
  }
  return CHART_PRESETS[id];
};

/** The preset as the builder's hand-off shape: no rows yet, so the builder runs it on open. */
export const presetToAnalyticsResponse = (
  id: TChartPresetId,
  dataset: TPresetDataset,
  suggestedName: string
): AnalyticsResponse => {
  const { query, chartType, config } = getChartPreset(id, dataset);
  return { query, chartType, config, suggestedName };
};

/** Each preset's card copy. Literal t() keys, so the i18n scanner can see them. */
export const getChartPresetCopy = (
  t: TFunction
): Record<TChartPresetId, { name: string; description: string }> => ({
  nps_over_time: {
    name: t("workspace.analysis.charts.preset_nps_over_time_name"),
    description: t("workspace.analysis.charts.preset_nps_over_time_description"),
  },
  nps_breakdown: {
    name: t("workspace.analysis.charts.preset_nps_breakdown_name"),
    description: t("workspace.analysis.charts.preset_nps_breakdown_description"),
  },
  csat_over_time: {
    name: t("workspace.analysis.charts.preset_csat_over_time_name"),
    description: t("workspace.analysis.charts.preset_csat_over_time_description"),
  },
  csat_breakdown: {
    name: t("workspace.analysis.charts.preset_csat_breakdown_name"),
    description: t("workspace.analysis.charts.preset_csat_breakdown_description"),
  },
  nps_drivers: {
    name: t("workspace.analysis.charts.preset_nps_drivers_name"),
    description: t("workspace.analysis.charts.preset_nps_drivers_description"),
  },
  latest_comments: {
    name: t("workspace.analysis.charts.preset_latest_comments_name"),
    description: t("workspace.analysis.charts.preset_latest_comments_description"),
  },
  topics_by_sentiment: {
    name: t("workspace.analysis.charts.preset_topics_by_sentiment_name"),
    description: t("workspace.analysis.charts.preset_topics_by_sentiment_description"),
  },
  topics_by_segment: {
    name: t("workspace.analysis.charts.preset_topics_by_segment_name"),
    description: t("workspace.analysis.charts.preset_topics_by_segment_description"),
  },
  topics_over_time: {
    name: t("workspace.analysis.charts.preset_topics_over_time_name"),
    description: t("workspace.analysis.charts.preset_topics_over_time_description"),
  },
});

import { describe, expect, test } from "vitest";
import { HUB_SENTIMENT_VALUES } from "@formbricks/types/feedback-source";
import { EMPTY_GROUP_VALUE } from "@/modules/ee/analysis/charts/lib/chart-series";
import {
  CHART_EMOTION_COLORS,
  CHART_MEASURE_COLORS,
  CHART_NOT_ENRICHED_COLOR,
  CHART_SENTIMENT_COLORS,
  CHART_VALUE_BAND_COLORS,
  PIE_MEASURE_NAME_KEY,
  PIE_MEASURE_VALUE_KEY,
  PIVOTED_MEASURE_KEY,
  PIVOTED_VALUE_KEY,
  getBandMeasureColor,
  getSemanticDimensionColor,
  getSemanticMeasureColor,
  getSentimentMeasureColor,
  pivotMeasuresToCategories,
  prepareMeasureSliceData,
  preparePieData,
} from "./chart-utils";

describe("chart-utils", () => {
  describe("getSemanticDimensionColor", () => {
    const sentimentDim = "FeedbackRecords.sentiment";

    test("maps every sentiment enum value to its semantic color", () => {
      for (const value of HUB_SENTIMENT_VALUES) {
        expect(getSemanticDimensionColor(sentimentDim, value)).toBe(CHART_SENTIMENT_COLORS[value]);
      }
    });

    test("returns the not-enriched gray for empty enrichment values", () => {
      expect(getSemanticDimensionColor(sentimentDim, "")).toBe(CHART_NOT_ENRICHED_COLOR);
      expect(getSemanticDimensionColor(sentimentDim, null)).toBe(CHART_NOT_ENRICHED_COLOR);
      expect(getSemanticDimensionColor("FeedbackRecords.emotions", "")).toBe(CHART_NOT_ENRICHED_COLOR);
    });

    test("returns undefined for unknown tokens and non-sentiment dimensions", () => {
      expect(getSemanticDimensionColor(sentimentDim, "unexpected_token")).toBeUndefined();
      // a combination of emotions is a group of its own and takes the palette
      expect(getSemanticDimensionColor("FeedbackRecords.emotions", "joy, fear")).toBeUndefined();
      expect(getSemanticDimensionColor("FeedbackRecords.language", "positive")).toBeUndefined();
    });
  });

  test("the shown empty group is gray on every chart type, pies included", () => {
    expect(getSemanticDimensionColor("FeedbackRecords.sourceName", EMPTY_GROUP_VALUE)).toBe(
      CHART_NOT_ENRICHED_COLOR
    );
    expect(getSemanticDimensionColor("FeedbackRecords.sentiment", EMPTY_GROUP_VALUE)).toBe(
      CHART_NOT_ENRICHED_COLOR
    );
  });

  describe("emotion colors", () => {
    test("each emotion keeps one fixed color as a dimension value and as a count measure", () => {
      for (const emotion of ["joy", "surprise", "anger", "sadness", "fear", "disgust"] as const) {
        expect(getSemanticDimensionColor("FeedbackRecords.emotions", emotion)).toBe(
          CHART_EMOTION_COLORS[emotion]
        );
        expect(getSemanticMeasureColor(`FeedbackRecords.${emotion}Count`)).toBe(
          CHART_EMOTION_COLORS[emotion]
        );
      }
      expect(new Set(Object.values(CHART_EMOTION_COLORS)).size).toBe(6);
    });
  });

  describe("red → green scales", () => {
    test("NPS bands and sentiment share the traffic-light steps", () => {
      expect(CHART_VALUE_BAND_COLORS.negative).toBe(CHART_SENTIMENT_COLORS.very_negative);
      expect(CHART_VALUE_BAND_COLORS.neutral).toBe(CHART_SENTIMENT_COLORS.neutral);
      expect(CHART_VALUE_BAND_COLORS.positive).toBe(CHART_SENTIMENT_COLORS.very_positive);
    });
  });

  describe("value band colors (ENG-3331)", () => {
    const bandDim = "FeedbackRecords.valueBand";

    test("colors each band by polarity, NPS and CSAT alike", () => {
      expect(getSemanticDimensionColor(bandDim, "promoter")).toBe(CHART_VALUE_BAND_COLORS.positive);
      expect(getSemanticDimensionColor(bandDim, "satisfied")).toBe(CHART_VALUE_BAND_COLORS.positive);
      expect(getSemanticDimensionColor(bandDim, "passive")).toBe(CHART_VALUE_BAND_COLORS.neutral);
      expect(getSemanticDimensionColor(bandDim, "neutral")).toBe(CHART_VALUE_BAND_COLORS.neutral);
      expect(getSemanticDimensionColor(bandDim, "detractor")).toBe(CHART_VALUE_BAND_COLORS.negative);
      expect(getSemanticDimensionColor(bandDim, "dissatisfied")).toBe(CHART_VALUE_BAND_COLORS.negative);
      expect(getSemanticDimensionColor(bandDim, "very_positive")).toBeUndefined();
      expect(getSemanticDimensionColor(bandDim, null)).toBeUndefined();
    });

    test("gives the bucket count measures the color of their band", () => {
      expect(getBandMeasureColor("FeedbackRecords.promoterCount")).toBe(CHART_VALUE_BAND_COLORS.positive);
      expect(getBandMeasureColor("FeedbackRecords.passiveCount")).toBe(CHART_VALUE_BAND_COLORS.neutral);
      expect(getBandMeasureColor("FeedbackRecords.csatDissatisfiedCount")).toBe(
        CHART_VALUE_BAND_COLORS.negative
      );
      expect(getBandMeasureColor("FeedbackRecords.npsPromoterPercent")).toBe(
        CHART_VALUE_BAND_COLORS.positive
      );
      expect(getBandMeasureColor("FeedbackRecords.csatNeutralPercent")).toBe(CHART_VALUE_BAND_COLORS.neutral);
      expect(getBandMeasureColor("FeedbackRecords.npsDetractorPercent")).toBe(
        CHART_VALUE_BAND_COLORS.negative
      );
      expect(getBandMeasureColor("FeedbackRecords.npsCount")).toBeUndefined();
      expect(getSemanticMeasureColor("FeedbackRecords.positiveCount")).toBe(CHART_SENTIMENT_COLORS.positive);
      expect(getSemanticMeasureColor("FeedbackRecords.detractorCount")).toBe(
        CHART_VALUE_BAND_COLORS.negative
      );
    });

    test("band slices keep their colors and leave the palette to the other slices", () => {
      const rows = [
        { [bandDim]: "promoter", count: 50 },
        { [bandDim]: "mystery", count: 40 },
        { [bandDim]: "detractor", count: 30 },
      ];
      expect(preparePieData(rows, "count", bandDim)?.colors).toEqual([
        CHART_VALUE_BAND_COLORS.positive,
        CHART_MEASURE_COLORS[0],
        CHART_VALUE_BAND_COLORS.negative,
      ]);
    });

    test("a pie of the three NPS bucket measures colors each slice by its band", () => {
      const slices = prepareMeasureSliceData(
        [
          {
            "FeedbackRecords.promoterCount": 184,
            "FeedbackRecords.passiveCount": 98,
            "FeedbackRecords.detractorCount": 64,
            "FeedbackRecords.count": 10,
          },
        ],
        [
          "FeedbackRecords.promoterCount",
          "FeedbackRecords.passiveCount",
          "FeedbackRecords.detractorCount",
          "FeedbackRecords.count",
        ],
        (key) => key
      );
      expect(preparePieData(slices, PIE_MEASURE_VALUE_KEY, PIE_MEASURE_NAME_KEY)?.colors).toEqual([
        CHART_VALUE_BAND_COLORS.positive,
        CHART_VALUE_BAND_COLORS.neutral,
        CHART_VALUE_BAND_COLORS.negative,
        CHART_MEASURE_COLORS[0],
      ]);
    });

    test("band count measures do not consume a palette slot when pivoted to categories", () => {
      const rows = pivotMeasuresToCategories(
        [{ "FeedbackRecords.promoterCount": 3, "FeedbackRecords.count": 9 }],
        ["FeedbackRecords.promoterCount", "FeedbackRecords.count"],
        (key) => key
      );
      expect(rows.map((row) => row.fill)).toEqual([
        CHART_VALUE_BAND_COLORS.positive,
        CHART_MEASURE_COLORS[0],
      ]);
    });
  });

  describe("getSentimentMeasureColor", () => {
    test("maps every sentiment count measure to the matching bucket color", () => {
      expect(getSentimentMeasureColor("FeedbackRecords.veryNegativeCount")).toBe(
        CHART_SENTIMENT_COLORS.very_negative
      );
      expect(getSentimentMeasureColor("FeedbackRecords.negativeCount")).toBe(CHART_SENTIMENT_COLORS.negative);
      expect(getSentimentMeasureColor("FeedbackRecords.neutralCount")).toBe(CHART_SENTIMENT_COLORS.neutral);
      expect(getSentimentMeasureColor("FeedbackRecords.positiveCount")).toBe(CHART_SENTIMENT_COLORS.positive);
      expect(getSentimentMeasureColor("FeedbackRecords.veryPositiveCount")).toBe(
        CHART_SENTIMENT_COLORS.very_positive
      );
      expect(getSentimentMeasureColor("FeedbackRecords.mixedCount")).toBe(CHART_SENTIMENT_COLORS.mixed);
    });

    test("returns undefined for non-sentiment measures", () => {
      expect(getSentimentMeasureColor("FeedbackRecords.count")).toBeUndefined();
      expect(getSentimentMeasureColor("FeedbackRecords.joyCount")).toBeUndefined();
      expect(getSentimentMeasureColor("FeedbackRecords.sentimentAverage")).toBeUndefined();
    });
  });

  describe("pivotMeasuresToCategories", () => {
    const label = (key: string) => `label:${key}`;

    test("pivots a single measure row into one category row per measure", () => {
      const data = [{ "F.veryPositiveCount": 3, "F.negativeCount": "1" }];
      const result = pivotMeasuresToCategories(data, ["F.veryPositiveCount", "F.negativeCount"], label);
      expect(result).toEqual([
        {
          [PIVOTED_MEASURE_KEY]: "F.veryPositiveCount",
          [PIVOTED_VALUE_KEY]: 3,
          tooltipLabel: "label:F.veryPositiveCount",
          fill: CHART_MEASURE_COLORS[0],
        },
        {
          [PIVOTED_MEASURE_KEY]: "F.negativeCount",
          [PIVOTED_VALUE_KEY]: 1,
          tooltipLabel: "label:F.negativeCount",
          fill: CHART_MEASURE_COLORS[1],
        },
      ]);
    });

    test("carries the response base column onto every pivoted row for the tooltip", () => {
      const data = [{ "F.promoterCount": 37, "F.detractorCount": 2, "F.npsCount": 48 }];
      const result = pivotMeasuresToCategories(
        data,
        ["F.promoterCount", "F.detractorCount"],
        label,
        "F.npsCount"
      );
      expect(result.map((row) => row["F.npsCount"])).toEqual([48, 48]);
      // Without a key nothing extra is carried, so existing pivoted rows keep their shape.
      expect(pivotMeasuresToCategories(data, ["F.promoterCount"], label)[0]).not.toHaveProperty("F.npsCount");
    });

    test("leaves the response base off the base measure's own row, so its tooltip does not print the count twice", () => {
      const data = [{ "F.npsAverage": 7.3, "F.npsCount": 48 }];
      const [average, count] = pivotMeasuresToCategories(
        data,
        ["F.npsAverage", "F.npsCount"],
        label,
        "F.npsCount"
      );
      expect(average["F.npsCount"]).toBe(48);
      expect(count).not.toHaveProperty("F.npsCount");
      expect(count[PIVOTED_VALUE_KEY]).toBe(48);
    });

    test("keeps the given measure order so bars fill the axis from the left", () => {
      const data = [{ b: 2, a: 1 }];
      const result = pivotMeasuresToCategories(data, ["a", "b"], label);
      expect(result.map((row) => row[PIVOTED_MEASURE_KEY])).toEqual(["a", "b"]);
    });

    test("keeps missing, null, and non-numeric values null so they never read as a measured zero", () => {
      const data = [{ a: null, b: "n/a" }];
      const result = pivotMeasuresToCategories(data, ["a", "b", "missing"], label);
      // A measure Cube computed as NULL (never asked) must not render the same as a real 0.
      expect(result.map((row) => row[PIVOTED_VALUE_KEY])).toEqual([null, null, null]);
    });

    test("distinguishes a genuine zero from a null measure", () => {
      const data = [{ scored: 0, notAsked: null }];
      const result = pivotMeasuresToCategories(data, ["scored", "notAsked"], label);
      expect(result.map((row) => row[PIVOTED_VALUE_KEY])).toEqual([0, null]);
    });

    test("emits one row per measure key when data is empty, with no value", () => {
      const result = pivotMeasuresToCategories([], ["a"], label);
      expect(result).toHaveLength(1);
      expect(result[0][PIVOTED_VALUE_KEY]).toBeNull();
    });

    test("cycles the palette when there are more measures than colors", () => {
      const keys = Array.from({ length: CHART_MEASURE_COLORS.length + 1 }, (_, i) => `m${i}`);
      const result = pivotMeasuresToCategories([{}], keys, label);
      expect(result.at(-1)?.fill).toBe(CHART_MEASURE_COLORS[0]);
    });

    test("sentiment count measures keep their semantic colors and don't consume palette hues", () => {
      const result = pivotMeasuresToCategories(
        [{}],
        ["FeedbackRecords.veryPositiveCount", "FeedbackRecords.count", "FeedbackRecords.mixedCount"],
        label
      );
      expect(result.map((row) => row.fill)).toEqual([
        CHART_SENTIMENT_COLORS.very_positive,
        CHART_MEASURE_COLORS[0],
        CHART_SENTIMENT_COLORS.mixed,
      ]);
    });
  });

  describe("constants", () => {
    test("CHART_MEASURE_COLORS has no duplicate hues", () => {
      expect(new Set(CHART_MEASURE_COLORS).size).toBe(CHART_MEASURE_COLORS.length);
    });

    test("CHART_SENTIMENT_COLORS covers every enum value with distinct colors", () => {
      expect(Object.keys(CHART_SENTIMENT_COLORS).sort()).toEqual([...HUB_SENTIMENT_VALUES].sort());
      const colors = Object.values(CHART_SENTIMENT_COLORS);
      expect(new Set(colors).size).toBe(colors.length);
      // the semantic scale must not collide with the "not enriched" gray
      expect(colors).not.toContain(CHART_NOT_ENRICHED_COLOR);
    });
  });
});

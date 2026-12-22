import type { TFunction } from "i18next";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  FEEDBACK_FIELDS,
  SELECTABLE_VALUE_DIMENSION_IDS,
  getFieldById,
  getMeasureAxisDomain,
  getMeasureAxisLabel,
  getResponseBaseFamily,
  getResponseBaseMeasureId,
  getTranslatedFieldLabel,
  isEnrichmentDimensionId,
  isNotEnrichedDimensionValue,
  isSelectableValueDimension,
  sortMeasureIdsForCategoryAxis,
  sortRowsByEnumDimension,
} from "./schema-definition";

const chartCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../charts/formbricks/cube/schema/FeedbackRecords.js", import.meta.url)
);
const dockerCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../docker/cube/schema/FeedbackRecords.js", import.meta.url)
);

const readChartCubeSchema = (): string => readFileSync(chartCubeSchemaPath, "utf8");
const readDockerCubeSchema = (): string => readFileSync(dockerCubeSchemaPath, "utf8");

describe("schema-definition", () => {
  describe("sortMeasureIdsForCategoryAxis", () => {
    test("sorts sentiment count measures into the sentiment scale order", () => {
      const pickerOrder = [
        "FeedbackRecords.veryPositiveCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.neutralCount",
        "FeedbackRecords.negativeCount",
        "FeedbackRecords.veryNegativeCount",
        "FeedbackRecords.mixedCount",
      ];
      expect(sortMeasureIdsForCategoryAxis(pickerOrder)).toEqual([
        "FeedbackRecords.veryNegativeCount",
        "FeedbackRecords.negativeCount",
        "FeedbackRecords.neutralCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.veryPositiveCount",
        "FeedbackRecords.mixedCount",
      ]);
    });

    test("keeps non-sentiment measures in their relative order, after sentiment ones", () => {
      const ids = [
        "FeedbackRecords.joyCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.count",
        "FeedbackRecords.veryNegativeCount",
      ];
      expect(sortMeasureIdsForCategoryAxis(ids)).toEqual([
        "FeedbackRecords.veryNegativeCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.joyCount",
        "FeedbackRecords.count",
      ]);
    });

    test("does not mutate the input array", () => {
      const ids = ["FeedbackRecords.positiveCount", "FeedbackRecords.veryNegativeCount"];
      sortMeasureIdsForCategoryAxis(ids);
      expect(ids).toEqual(["FeedbackRecords.positiveCount", "FeedbackRecords.veryNegativeCount"]);
    });
  });

  describe("getMeasureAxisLabel", () => {
    const t = ((key: string) => key) as TFunction;

    test("labels sentiment count measures with their short value label", () => {
      expect(getMeasureAxisLabel("FeedbackRecords.veryPositiveCount", t)).toBe(
        "workspace.analysis.charts.sentiment_value_very_positive"
      );
      expect(getMeasureAxisLabel("FeedbackRecords.mixedCount", t)).toBe(
        "workspace.analysis.charts.sentiment_value_mixed"
      );
    });

    test("labels emotion count measures with their short value label", () => {
      expect(getMeasureAxisLabel("FeedbackRecords.joyCount", t)).toBe(
        "workspace.analysis.charts.emotion_value_joy"
      );
      expect(getMeasureAxisLabel("FeedbackRecords.disgustCount", t)).toBe(
        "workspace.analysis.charts.emotion_value_disgust"
      );
    });

    test("falls back to the full column header for other measures", () => {
      expect(getMeasureAxisLabel("FeedbackRecords.count", t)).toBe(
        "workspace.analysis.charts.field_label_count"
      );
      // promoterCount is an NPS measure, not a sentiment/emotion enum measure
      expect(getMeasureAxisLabel("FeedbackRecords.promoterCount", t)).toBe(
        "workspace.analysis.charts.field_label_promoter_count"
      );
      expect(getMeasureAxisLabel("Some.unknownKey", t)).toBe("Unknown Key");
    });
  });

  describe("isNotEnrichedDimensionValue", () => {
    test("true only for empty values on sentiment/emotions dimensions", () => {
      expect(isNotEnrichedDimensionValue("FeedbackRecords.sentiment", "")).toBe(true);
      expect(isNotEnrichedDimensionValue("FeedbackRecords.sentiment", null)).toBe(true);
      expect(isNotEnrichedDimensionValue("FeedbackRecords.emotions", "  ")).toBe(true);
      // populated enrichment value → enriched, not gray
      expect(isNotEnrichedDimensionValue("FeedbackRecords.sentiment", "positive")).toBe(false);
      // empty value on a non-enrichment dimension → not the "not enriched" bucket
      expect(isNotEnrichedDimensionValue("FeedbackRecords.sourceName", "")).toBe(false);
    });
  });

  describe("isEnrichmentDimensionId", () => {
    test("recognizes the sentiment and emotions dimensions only", () => {
      expect(isEnrichmentDimensionId("FeedbackRecords.sentiment")).toBe(true);
      expect(isEnrichmentDimensionId("FeedbackRecords.emotions")).toBe(true);
      expect(isEnrichmentDimensionId("FeedbackRecords.sentimentScore")).toBe(false);
      expect(isEnrichmentDimensionId("FeedbackRecords.sourceName")).toBe(false);
    });
  });

  describe("sortRowsByEnumDimension", () => {
    test("sorts sentiment rows on the scale with mixed last and unknowns at the end", () => {
      const rows = [
        { "FeedbackRecords.sentiment": "mixed" },
        { "FeedbackRecords.sentiment": "positive" },
        { "FeedbackRecords.sentiment": "surprising" },
        { "FeedbackRecords.sentiment": "very_negative" },
        { "FeedbackRecords.sentiment": "neutral" },
      ];

      const sorted = sortRowsByEnumDimension(rows, "FeedbackRecords.sentiment");

      expect(sorted.map((r) => r["FeedbackRecords.sentiment"])).toEqual([
        "very_negative",
        "neutral",
        "positive",
        "mixed",
        "surprising",
      ]);
      // input untouched
      expect(rows[0]["FeedbackRecords.sentiment"]).toBe("mixed");
    });

    test("sorts value band rows positive-first with unknowns at the end", () => {
      const rows = [
        { "FeedbackRecords.valueBand": "detractor" },
        { "FeedbackRecords.valueBand": "mystery" },
        { "FeedbackRecords.valueBand": "promoter" },
        { "FeedbackRecords.valueBand": "passive" },
      ];
      expect(
        sortRowsByEnumDimension(rows, "FeedbackRecords.valueBand").map((r) => r["FeedbackRecords.valueBand"])
      ).toEqual(["promoter", "passive", "detractor", "mystery"]);
    });

    test("leaves rows of other dimensions unchanged", () => {
      const rows = [{ "FeedbackRecords.sourceName": "b" }, { "FeedbackRecords.sourceName": "a" }];
      expect(sortRowsByEnumDimension(rows, "FeedbackRecords.sourceName")).toBe(rows);
    });
  });

  describe("isSelectableValueDimension", () => {
    test("accepts low-cardinality string dimensions", () => {
      expect(isSelectableValueDimension("FeedbackRecords.sourceName")).toBe(true);
      expect(isSelectableValueDimension("FeedbackRecords.sourceType")).toBe(true);
      expect(isSelectableValueDimension("FeedbackRecords.language")).toBe(true);
      expect(isSelectableValueDimension("FeedbackRecords.fieldLabel")).toBe(true);
      expect(isSelectableValueDimension("FeedbackRecords.sentiment")).toBe(true);
    });

    test("rejects free-text, numeric, time, and unknown fields", () => {
      expect(isSelectableValueDimension("FeedbackRecords.valueText")).toBe(false);
      // multi-label set — equals on a picked combination is a trap, filter via contains
      expect(isSelectableValueDimension("FeedbackRecords.emotions")).toBe(false);
      expect(isSelectableValueDimension("FeedbackRecords.valueNumber")).toBe(false);
      expect(isSelectableValueDimension("FeedbackRecords.collectedAt")).toBe(false);
      expect(isSelectableValueDimension("FeedbackRecords.userId")).toBe(false);
      expect(isSelectableValueDimension("Unknown.field")).toBe(false);
    });

    test("every selectable dimension is a defined string dimension", () => {
      for (const id of SELECTABLE_VALUE_DIMENSION_IDS) {
        const field = getFieldById(id);
        expect(field).toBeDefined();
        expect(field?.type).toBe("string");
      }
    });
  });

  describe("normalized companion dimensions", () => {
    // Hidden LOWER(TRIM(...)) companions selected by the Cube queryRewrite for
    // case-insensitive equals/notEquals. Must exist in the deployed schema.
    const normalizedMembers = [
      "sourceTypeNormalized",
      "sourceNameNormalized",
      "fieldTypeNormalized",
      "fieldLabelNormalized",
      "fieldGroupLabelNormalized",
      "languageNormalized",
      "valueTextNormalized",
      "metadataSourceNormalized",
      "metadataBrowserNormalized",
      "metadataOsNormalized",
      "metadataDeviceNormalized",
      "metadataCountryNormalized",
      "metadataActionNormalized",
    ];

    test("are present in both Cube schemas with a LOWER(TRIM(...)) sql and hidden", () => {
      const dockerSchema = readDockerCubeSchema();
      const chartSchema = readChartCubeSchema();

      for (const member of normalizedMembers) {
        expect(dockerSchema).toContain(`    ${member}: {`);
        expect(chartSchema).toContain(`    ${member}: {`);
      }
      expect(dockerSchema).toContain("LOWER(TRIM(source_name))");
      expect(dockerSchema).toContain("shown: false");
    });

    test("are not exposed as user-facing dimensions", () => {
      const exposedIds = FEEDBACK_FIELDS.dimensions.map((d) => d.id);
      for (const member of normalizedMembers) {
        expect(exposedIds).not.toContain(`FeedbackRecords.${member}`);
      }
    });
  });

  describe("value band, axis domain and response base registry (ENG-3331)", () => {
    test("registers valueBand as a selectable string dimension and npsCount as a count", () => {
      expect(getFieldById("FeedbackRecords.valueBand")?.type).toBe("string");
      expect(isSelectableValueDimension("FeedbackRecords.valueBand")).toBe(true);
      expect(FEEDBACK_FIELDS.measures.find((m) => m.id === "FeedbackRecords.npsCount")).toMatchObject({
        type: "count",
        group: "count",
      });
      const t = ((key: string) => key) as TFunction;
      expect(getTranslatedFieldLabel("FeedbackRecords.valueBand", t)).toBe(
        "workspace.analysis.charts.field_label_value_band"
      );
      expect(getTranslatedFieldLabel("FeedbackRecords.npsCount", t)).toBe(
        "workspace.analysis.charts.field_label_nps_count"
      );
    });

    test("pins only the two bounded scores to their full range", () => {
      expect(getMeasureAxisDomain("FeedbackRecords.npsScore")).toEqual([-100, 100]);
      expect(getMeasureAxisDomain("FeedbackRecords.csatScore")).toEqual([0, 100]);
      expect(getMeasureAxisDomain("FeedbackRecords.npsAverage")).toBeUndefined();
      expect(getMeasureAxisDomain("FeedbackRecords.count")).toBeUndefined();
    });

    test.each([
      [["FeedbackRecords.npsScore"], "FeedbackRecords.npsCount"],
      [
        ["FeedbackRecords.npsScore", "FeedbackRecords.npsAverage", "FeedbackRecords.promoterCount"],
        "FeedbackRecords.npsCount",
      ],
      [["FeedbackRecords.npsCount"], "FeedbackRecords.npsCount"],
      [["FeedbackRecords.csatScore", "FeedbackRecords.csatNeutralCount"], "FeedbackRecords.csatCount"],
      [["FeedbackRecords.cesAverage"], "FeedbackRecords.cesCount"],
      [["FeedbackRecords.ratingAverage"], "FeedbackRecords.ratingCount"],
    ])("%j has the response base %s", (measures, base) => {
      expect(getResponseBaseMeasureId(measures)).toBe(base);
    });

    test.each([
      ["NPS beside CSAT", ["FeedbackRecords.npsScore", "FeedbackRecords.csatScore"]],
      ["a score beside a generic count", ["FeedbackRecords.npsScore", "FeedbackRecords.count"]],
      ["a generic count", ["FeedbackRecords.count"]],
      ["sentiment", ["FeedbackRecords.sentimentAverage"]],
      ["no measures", []],
    ])("%s has no single response base", (_label, measures) => {
      expect(getResponseBaseMeasureId(measures)).toBeUndefined();
    });

    test("names the answer type of each response base", () => {
      expect(getResponseBaseFamily("FeedbackRecords.npsCount")).toBe("nps");
      expect(getResponseBaseFamily("FeedbackRecords.csatCount")).toBe("csat");
      expect(getResponseBaseFamily("FeedbackRecords.cesCount")).toBe("ces");
      expect(getResponseBaseFamily("FeedbackRecords.ratingCount")).toBe("rating");
      expect(getResponseBaseFamily("FeedbackRecords.count")).toBeUndefined();
    });

    test("every response base is itself a registered count measure", () => {
      for (const measure of FEEDBACK_FIELDS.measures) {
        if (!measure.responseBaseMeasureId) continue;
        const base = FEEDBACK_FIELDS.measures.find((m) => m.id === measure.responseBaseMeasureId);
        expect({ measure: measure.id, type: base?.type }).toEqual({ measure: measure.id, type: "count" });
      }
    });
  });
});

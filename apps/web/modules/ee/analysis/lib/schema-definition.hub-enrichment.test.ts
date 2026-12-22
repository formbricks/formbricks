import type { TFunction } from "i18next";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { HUB_EMOTION_VALUES, HUB_SENTIMENT_VALUES } from "@formbricks/types/feedback-source";
import {
  EMOTION_MEASURE_ORDER,
  FEEDBACK_FIELDS,
  SENTIMENT_MEASURE_ORDER,
  VALUE_BAND_VALUES,
  getSentimentValueForMeasureId,
  getTranslatedDimensionValueLabel,
  getTranslatedFieldDescription,
  getTranslatedFieldLabel,
} from "./schema-definition";
import { TOPIC_FIELDS } from "./topic-field-definitions";

const chartCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../charts/formbricks/cube/schema/FeedbackRecords.js", import.meta.url)
);
const dockerCubeSchemaPath = fileURLToPath(
  new URL("../../../../../../docker/cube/schema/FeedbackRecords.js", import.meta.url)
);

const readChartCubeSchema = (): string => readFileSync(chartCubeSchemaPath, "utf8");
const readDockerCubeSchema = (): string => readFileSync(dockerCubeSchemaPath, "utf8");

describe("schema-definition", () => {
  describe("Hub enrichment fields (sentiment + emotions)", () => {
    test("exposes the enrichment dimensions and measures", () => {
      const dimensionIds = FEEDBACK_FIELDS.dimensions.map((d) => d.id);
      expect(dimensionIds).toEqual(
        expect.arrayContaining([
          "FeedbackRecords.sentiment",
          "FeedbackRecords.sentimentScore",
          "FeedbackRecords.emotions",
        ])
      );

      const measureIds = FEEDBACK_FIELDS.measures.map((m) => m.id);
      expect(measureIds).toEqual(
        expect.arrayContaining([
          "FeedbackRecords.sentimentAverage",
          "FeedbackRecords.veryNegativeCount",
          "FeedbackRecords.negativeCount",
          "FeedbackRecords.neutralCount",
          "FeedbackRecords.positiveCount",
          "FeedbackRecords.veryPositiveCount",
          "FeedbackRecords.mixedCount",
          "FeedbackRecords.joyCount",
          "FeedbackRecords.angerCount",
          "FeedbackRecords.sadnessCount",
          "FeedbackRecords.fearCount",
          "FeedbackRecords.surpriseCount",
          "FeedbackRecords.disgustCount",
        ])
      );
    });

    test("orders sentiment count measures most-positive → mixed", () => {
      const expectedOrder = [
        "FeedbackRecords.veryPositiveCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.neutralCount",
        "FeedbackRecords.negativeCount",
        "FeedbackRecords.veryNegativeCount",
        "FeedbackRecords.mixedCount",
      ];
      const measureIds = FEEDBACK_FIELDS.measures.map((m) => m.id);
      const sentimentCountIds = measureIds.filter((id) => expectedOrder.includes(id));
      expect(sentimentCountIds).toEqual(expectedOrder);
    });

    test("orders emotion count measures by the fixed valence order", () => {
      const expectedOrder = [
        "FeedbackRecords.joyCount",
        "FeedbackRecords.surpriseCount",
        "FeedbackRecords.angerCount",
        "FeedbackRecords.sadnessCount",
        "FeedbackRecords.fearCount",
        "FeedbackRecords.disgustCount",
      ];
      const measureIds = FEEDBACK_FIELDS.measures.map((m) => m.id);
      expect(measureIds.filter((id) => expectedOrder.includes(id))).toEqual(expectedOrder);
    });

    test("measure display orders cover exactly their vocabularies", () => {
      expect([...EMOTION_MEASURE_ORDER].sort()).toEqual([...HUB_EMOTION_VALUES].sort());
      expect([...SENTIMENT_MEASURE_ORDER].sort()).toEqual([...HUB_SENTIMENT_VALUES].sort());
    });

    test("maps each sentiment count measure id back to its enum value", () => {
      expect(getSentimentValueForMeasureId("FeedbackRecords.veryNegativeCount")).toBe("very_negative");
      expect(getSentimentValueForMeasureId("FeedbackRecords.negativeCount")).toBe("negative");
      expect(getSentimentValueForMeasureId("FeedbackRecords.neutralCount")).toBe("neutral");
      expect(getSentimentValueForMeasureId("FeedbackRecords.positiveCount")).toBe("positive");
      expect(getSentimentValueForMeasureId("FeedbackRecords.veryPositiveCount")).toBe("very_positive");
      expect(getSentimentValueForMeasureId("FeedbackRecords.mixedCount")).toBe("mixed");
      // non-sentiment measures resolve to nothing
      expect(getSentimentValueForMeasureId("FeedbackRecords.count")).toBeUndefined();
      expect(getSentimentValueForMeasureId("FeedbackRecords.joyCount")).toBeUndefined();
    });

    test("labels each sentiment count measure (no raw-id fallback)", () => {
      const t = ((key: string) => key) as TFunction;
      const sentimentCountIds = [
        "FeedbackRecords.veryNegativeCount",
        "FeedbackRecords.negativeCount",
        "FeedbackRecords.neutralCount",
        "FeedbackRecords.positiveCount",
        "FeedbackRecords.veryPositiveCount",
        "FeedbackRecords.mixedCount",
      ];
      for (const id of sentimentCountIds) {
        // resolves to an i18n key, not the raw dimension id
        expect(getTranslatedFieldLabel(id, t)).toMatch(/^workspace\.analysis\.charts\.field_label_/);
        expect(getTranslatedFieldLabel(id, t)).not.toBe(id);
      }
    });

    test("enrichment members exist in both deployed Cube schemas", () => {
      const dockerSchema = readDockerCubeSchema();
      const chartSchema = readChartCubeSchema();
      const members = [
        "sentiment",
        "sentimentScore",
        "emotions",
        "sentimentAverage",
        "veryNegativeCount",
        "negativeCount",
        "neutralCount",
        "positiveCount",
        "veryPositiveCount",
        "mixedCount",
        "joyCount",
        "angerCount",
        "sadnessCount",
        "fearCount",
        "surpriseCount",
        "disgustCount",
      ];

      for (const member of members) {
        expect(dockerSchema).toContain(`    ${member}: {`);
        expect(chartSchema).toContain(`    ${member}: {`);
      }
    });
  });

  describe("getTranslatedFieldDescription", () => {
    // Returns something distinguishable from the key, so an assertion cannot pass on an id that
    // resolves to the *wrong* `field_description_*` key — which a key-echoing `t` would allow.
    const t = ((key: string) => `translated:${key}`) as TFunction;

    // The descriptions these ids carry are the copy that tells a user which of three
    // near-identical measures to pick. Routing them through `t()` is what puts them in front of a
    // non-English user; nothing else fails if a key is dropped from the map, because the fallback
    // silently serves the hardcoded English from FEEDBACK_FIELDS and `pnpm i18n` still passes.
    test.each([
      ["FeedbackRecords.valueId", "workspace.analysis.charts.field_description_value_option"],
      ["FeedbackRecords.valueText", "workspace.analysis.charts.field_description_value_text"],
      ["FeedbackRecords.count", "workspace.analysis.charts.field_description_count"],
      ["FeedbackRecords.uniqueRespondents", "workspace.analysis.charts.field_description_unique_respondents"],
      ["FeedbackRecords.uniqueResponses", "workspace.analysis.charts.field_description_unique_responses"],
    ])("resolves %s through i18n rather than the English fallback", (id, key) => {
      expect(getTranslatedFieldDescription(id, "english fallback", t)).toBe(`translated:${key}`);
    });

    test("falls back to the schema's own description for a member with no key", () => {
      expect(getTranslatedFieldDescription("FeedbackRecords.sourceType", "english fallback", t)).toBe(
        "english fallback"
      );
    });

    test("passes an absent description through rather than inventing one", () => {
      expect(getTranslatedFieldDescription("FeedbackRecords.sourceType", undefined, t)).toBeUndefined();
    });

    // The lookup is an object literal, so an id that collides with a prototype member must not
    // resolve through the prototype chain — the defect #8985 had to convert its own lookup to a Map
    // for. Unreachable today (every call site passes an id from the hardcoded FEEDBACK_FIELDS), so
    // this pins it rather than fixing something live.
    test("does not resolve an inherited property as a description", () => {
      expect(getTranslatedFieldDescription("constructor", "english fallback", t)).toBe("english fallback");
      expect(getTranslatedFieldDescription("toString", undefined, t)).toBeUndefined();
    });
  });

  describe("getTranslatedDimensionValueLabel", () => {
    const t = ((key: string) => key) as TFunction;

    test("labels a missing topic Unclassified, not Not enriched", () => {
      for (const field of TOPIC_FIELDS) {
        expect(getTranslatedDimensionValueLabel(field.id, null, t)).toBe(
          "workspace.analysis.charts.topic_value_unclassified"
        );
        expect(getTranslatedDimensionValueLabel(field.id, "  ", t)).toBe(
          "workspace.analysis.charts.topic_value_unclassified"
        );
      }
    });

    test("leaves a real topic label to the generic formatting", () => {
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.topic", "Billing", t)).toBeUndefined();
      expect(
        getTranslatedDimensionValueLabel("FeedbackRecords.subtopic", "Billing › Refunds", t)
      ).toBeUndefined();
    });

    test("names the four topic fields and their descriptions through i18n keys", () => {
      for (const field of TOPIC_FIELDS) {
        expect(getTranslatedFieldLabel(field.id, t)).toMatch(/^workspace\.analysis\.charts\.field_label_/);
        expect(getTranslatedFieldDescription(field.id, field.description, t)).toMatch(
          /^workspace\.analysis\.charts\.field_description_/
        );
      }
    });

    test("maps sentiment tokens to their i18n keys", () => {
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sentiment", "very_negative", t)).toBe(
        "workspace.analysis.charts.sentiment_value_very_negative"
      );
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sentiment", "mixed", t)).toBe(
        "workspace.analysis.charts.sentiment_value_mixed"
      );
    });

    test("labels every Hub sentiment and emotion value the v3 filters accept", () => {
      for (const value of HUB_SENTIMENT_VALUES) {
        expect(getTranslatedDimensionValueLabel("FeedbackRecords.sentiment", value, t)).toBe(
          `workspace.analysis.charts.sentiment_value_${value}`
        );
      }
      for (const value of HUB_EMOTION_VALUES) {
        expect(getTranslatedDimensionValueLabel("FeedbackRecords.emotions", value, t)).toBe(
          `workspace.analysis.charts.emotion_value_${value}`
        );
      }
    });

    test("translates each token of a comma-separated emotions set", () => {
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.emotions", "anger, joy", t)).toBe(
        "workspace.analysis.charts.emotion_value_anger, workspace.analysis.charts.emotion_value_joy"
      );
    });

    test("returns undefined for unknown tokens and non-enum dimensions", () => {
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sentiment", "great", t)).toBeUndefined();
      expect(
        getTranslatedDimensionValueLabel("FeedbackRecords.emotions", "anger, ecstasy", t)
      ).toBeUndefined();
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sourceName", "anger", t)).toBeUndefined();
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sentiment", 3, t)).toBeUndefined();
    });

    test("labels empty enrichment values as 'Not enriched'", () => {
      for (const dimension of ["FeedbackRecords.sentiment", "FeedbackRecords.emotions"]) {
        for (const value of ["", "   ", null, undefined]) {
          expect(getTranslatedDimensionValueLabel(dimension, value, t)).toBe(
            "workspace.analysis.charts.not_enriched"
          );
        }
      }
    });

    test("maps every value band token to its i18n key, and nothing else", () => {
      for (const band of VALUE_BAND_VALUES) {
        expect(getTranslatedDimensionValueLabel("FeedbackRecords.valueBand", band, t)).toBe(
          `workspace.analysis.charts.value_band_${band}`
        );
      }
      expect(
        getTranslatedDimensionValueLabel("FeedbackRecords.valueBand", "very_positive", t)
      ).toBeUndefined();
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.valueBand", "", t)).toBeUndefined();
    });

    test("does not label empty values on non-enrichment dimensions", () => {
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sourceName", "", t)).toBeUndefined();
      expect(getTranslatedDimensionValueLabel("FeedbackRecords.sourceName", null, t)).toBeUndefined();
    });
  });
});

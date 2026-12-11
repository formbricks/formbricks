import { describe, expect, test } from "vitest";
import {
  NOW,
  type TResponse,
  type TSurvey,
  bilingualLanguages,
  createMapping,
  mockTenantId,
  transformResponseToFeedbackRecords,
} from "./transform-test-fixtures";

describe("transformResponseToFeedbackRecords", () => {
  describe("choice values across languages (value_text = default-language label (canonical), value_id = stable choice id)", () => {
    const bilingualSurvey = {
      id: "survey-1",
      name: "Bilingual Survey",
      languages: bilingualLanguages,
      blocks: [
        {
          elements: [
            {
              id: "el-gender",
              type: "multipleChoiceSingle",
              headline: { default: "Gender", ar: "الجنس" },
              choices: [
                { id: "c-male", label: { default: "Male", ar: "ذكر" } },
                { id: "c-female", label: { default: "Female", ar: "أنثى" } },
              ],
            },
            {
              id: "el-feats",
              type: "multipleChoiceMulti",
              headline: { default: "Select features" },
              choices: [
                { id: "c-speed", label: { default: "Speed", ar: "سرعة" } },
                { id: "c-quality", label: { default: "Quality", ar: "جودة" } },
              ],
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const buildResponse = (data: Record<string, unknown>, language: string): TResponse =>
      ({
        id: "resp-i18n",
        createdAt: NOW,
        data,
        language,
      }) as unknown as TResponse;

    test("an answer given with an option's earlier text keeps that option's id and current label (ADR 0069)", () => {
      const renamed = structuredClone(bilingualSurvey) as unknown as {
        blocks: { elements: { choices: Record<string, unknown>[] }[] }[];
      };
      renamed.blocks[0].elements[0].choices[0] = {
        id: "c-male",
        label: { default: "Man", ar: "رجل" },
        earlierLabels: { ar: ["ذكر"] },
      };
      const response = buildResponse({ "el-gender": "ذكر" }, "ar");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(
        response,
        renamed as unknown as TSurvey,
        mappings,
        mockTenantId
      );

      expect(result[0].value_text).toBe("Man");
      expect(result[0].value_id).toBe("c-male");
    });

    test("an answer in an untranslated option's earlier default text keeps the option in any response language (ADR 0069)", () => {
      const renamed = structuredClone(bilingualSurvey) as unknown as {
        blocks: { elements: { choices: Record<string, unknown>[] }[] }[];
      };
      // No Arabic text: the Arabic respondent saw, and stored, the default text it had then.
      renamed.blocks[0].elements[0].choices[0] = {
        id: "c-male",
        label: { default: "Man" },
        earlierLabels: { default: ["Male"] },
      };
      const response = buildResponse({ "el-gender": "Male" }, "ar");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(
        response,
        renamed as unknown as TSurvey,
        mappings,
        mockTenantId
      );

      expect(result[0].value_id).toBe("c-male");
    });

    test("stores the default-language label for a single select answered in another language, with the choice id as identity", () => {
      const response = buildResponse({ "el-gender": "ذكر" }, "ar");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, bilingualSurvey, mappings, mockTenantId);

      expect(result).toHaveLength(1);
      // value_text = default-language label (canonical); value_id is the stable grouping key.
      expect(result[0].value_text).toBe("Male");
      expect(result[0].value_id).toBe("c-male");
      expect(result[0].language).toBe("ar");
    });

    test("splits a multi select answered in another language into per-option records with default-language labels", () => {
      const response = buildResponse({ "el-feats": ["سرعة", "جودة"] }, "ar");
      const mappings = [createMapping({ elementId: "el-feats", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, bilingualSurvey, mappings, mockTenantId);

      // One record per selection; each value_text is the canonical default-language label and each
      // carries its stable choice id, regardless of the response language.
      expect(result).toHaveLength(2);
      expect(result.map((r) => r.value_text)).toEqual(["Speed", "Quality"]);
      expect(result.map((r) => r.value_id)).toEqual(["c-speed", "c-quality"]);
      expect(result.map((r) => r.field_id)).toEqual(["el-feats__c-speed", "el-feats__c-quality"]);
      expect(result.every((r) => r.field_group_id === "el-feats")).toBe(true);
    });

    test("splits a multi select and passes unmatched free text through per option", () => {
      const response = buildResponse({ "el-feats": ["سرعة", "something else"] }, "ar");
      const mappings = [createMapping({ elementId: "el-feats", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, bilingualSurvey, mappings, mockTenantId);

      // Matched entry canonicalizes to its default-language label with its choice id; the unmatched
      // free text passes through and carries no value_id (el-feats offers no "other" option).
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ value_text: "Speed", value_id: "c-speed" });
      expect(result[1]).toMatchObject({ value_text: "something else" });
      expect(result[1].value_id).toBeUndefined();
    });

    test("stores the original label for default-language answers (unchanged since submitted=default)", () => {
      const response = buildResponse({ "el-gender": "Female" }, "default");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, bilingualSurvey, mappings, mockTenantId);

      // value_text = default-language label (canonical); for default-language answers this equals the submitted label.
      expect(result[0].value_text).toBe("Female");
    });

    test("matches choices when the response carries the default language's concrete code", () => {
      // Labels for the default language live under the "default" key, but responses may
      // record the concrete code (e.g. "en-US") — the lookup must map it back to "default".
      const response = buildResponse({ "el-gender": "Female" }, "en-US");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, bilingualSurvey, mappings, mockTenantId);

      // value_text = default-language label (canonical); value_id = stable choice id.
      expect(result[0].value_text).toBe("Female");
      expect(result[0].value_id).toBe("c-female");
      expect(result[0].language).toBe("en-US");
    });

    test("stores the default-language label for a matrix column answered in another language", () => {
      const matrixSurvey = {
        id: "survey-1",
        name: "Matrix Survey",
        languages: bilingualLanguages,
        blocks: [
          {
            elements: [
              {
                id: "el-matrix",
                type: "matrix",
                headline: { default: "Rate each feature" },
                rows: [{ id: "row-1", label: { default: "Speed", ar: "سرعة" } }],
                columns: [
                  { id: "col-1", label: { default: "Good", ar: "جيد" } },
                  { id: "col-2", label: { default: "Bad", ar: "سيئ" } },
                ],
              },
            ],
          },
        ],
      } as unknown as TSurvey;
      const response = buildResponse({ "el-matrix": { سرعة: "جيد" } }, "ar");
      const mappings = [createMapping({ elementId: "el-matrix", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, matrixSurvey, mappings, mockTenantId);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        field_id: "el-matrix__row-1",
        field_label: "Speed",
        // value_text = default-language label (canonical); value_id = stable column id.
        value_text: "Good",
        value_id: "col-1",
      });
    });
  });
});

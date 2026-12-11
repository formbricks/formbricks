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
  describe("stable option identity via value_id (ENG-1673)", () => {
    const survey = {
      id: "survey-1",
      name: "Identity Survey",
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
                { id: "c-speed", label: { default: "Speed" } },
                { id: "c-quality", label: { default: "Quality" } },
              ],
            },
            {
              id: "el-text",
              type: "openText",
              headline: { default: "Anything else?" },
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const buildResponse = (data: Record<string, unknown>, language = "default"): TResponse =>
      ({
        id: "resp-value-id",
        createdAt: NOW,
        data,
        language,
      }) as unknown as TResponse;

    test("sets value_id to the matched choice id for a single select; value_text stores the default-language label (canonical)", () => {
      const response = buildResponse({ "el-gender": "ذكر" }, "ar");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result[0].value_id).toBe("c-male");
      // value_text = default-language label (canonical), regardless of the response language.
      expect(result[0].value_text).toBe("Male");
    });

    test("sets value_id for default-language single select answers too", () => {
      const response = buildResponse({ "el-gender": "Female" });
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result[0].value_id).toBe("c-female");
      // value_text = default-language label (canonical); for default-language answers this equals the submitted label.
      expect(result[0].value_text).toBe("Female");
    });

    test("sets value_id when the response carries the default language's concrete code (ENG-1673 regression)", () => {
      const response = buildResponse({ "el-gender": "Female" }, "en-US");
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result[0].value_id).toBe("c-female");
      // value_text = default-language label (canonical); same as submitted since answered in default language.
      expect(result[0].value_text).toBe("Female");
    });

    test("omits value_id when the value matches no choice (other / free text)", () => {
      const response = buildResponse({ "el-gender": "self-described" });
      const mappings = [createMapping({ elementId: "el-gender", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result[0].value_id).toBeUndefined();
      expect(result[0].value_text).toBe("self-described");
    });

    // Multi-select splits into one record per selected option (ENG-1702), so each option keeps
    // its own stable value_id instead of collapsing into a single joined record.
    test("sets a value_id per selected option for multi select", () => {
      const response = buildResponse({ "el-feats": ["Speed", "Quality"] });
      const mappings = [createMapping({ elementId: "el-feats", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result).toHaveLength(2);
      expect(result.map((r) => r.value_id)).toEqual(["c-speed", "c-quality"]);
      expect(result.map((r) => r.value_text)).toEqual(["Speed", "Quality"]);
      expect(result.map((r) => r.field_id)).toEqual(["el-feats__c-speed", "el-feats__c-quality"]);
      expect(result.every((r) => r.field_group_id === "el-feats")).toBe(true);
    });

    test("emits no records for an empty multi select selection", () => {
      const response = buildResponse({ "el-feats": [] });
      const mappings = [createMapping({ elementId: "el-feats", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result).toEqual([]);
    });

    test("groups unmatched multi-select entries under the stable 'other' id when the element offers one", () => {
      const otherSurvey = {
        id: "survey-1",
        name: "Other Survey",
        languages: bilingualLanguages,
        blocks: [
          {
            elements: [
              {
                id: "el-feats-other",
                type: "multipleChoiceMulti",
                headline: { default: "Select features" },
                choices: [
                  { id: "c-speed", label: { default: "Speed" } },
                  { id: "other", label: { default: "Other" } },
                ],
              },
            ],
          },
        ],
      } as unknown as TSurvey;
      const response = buildResponse({ "el-feats-other": ["Speed", "my own idea"] });
      const mappings = [createMapping({ elementId: "el-feats-other", hubFieldType: "categorical" })];

      const result = transformResponseToFeedbackRecords(response, otherSurvey, mappings, mockTenantId);

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ value_text: "Speed", value_id: "c-speed" });
      // The free-text entry groups under the stable "other" id and keeps the submitted text.
      expect(result[1]).toMatchObject({
        field_id: "el-feats-other__other",
        value_text: "my own idea",
        value_id: "other",
      });
    });

    test("omits value_id for non-choice elements", () => {
      const response = buildResponse({ "el-text": "free text" });
      const mappings = [createMapping({ elementId: "el-text", hubFieldType: "text" })];

      const result = transformResponseToFeedbackRecords(response, survey, mappings, mockTenantId);

      expect(result[0].value_id).toBeUndefined();
    });

    test("sets value_id to the matched column id for matrix answers; value_text is the default-language label (canonical)", () => {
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

      expect(result[0]).toMatchObject({
        field_id: "el-matrix__row-1",
        // value_text = default-language label (canonical); value_id = stable column id.
        value_text: "Good",
        value_id: "col-1",
      });
    });
  });
});

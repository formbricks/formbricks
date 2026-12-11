import { describe, expect, test } from "vitest";
import {
  type TFeedbackSourceFormbricksMapping,
  type TResponse,
  type TSurvey,
  createMapping,
  mockResponse,
  mockSurvey,
  mockTenantId,
  transformResponseToFeedbackRecords,
} from "./transform-test-fixtures";

describe("transformResponseToFeedbackRecords", () => {
  describe("convertValueToHubFields edge cases", () => {
    test("parses numeric string for nps field", () => {
      const response = {
        ...mockResponse,
        data: { "el-nps": "7" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-nps", hubFieldType: "nps" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_number).toBe(7);
    });

    test("returns empty fields for non-parseable numeric string", () => {
      const response = {
        ...mockResponse,
        data: { "el-nps": "not-a-number" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-nps", hubFieldType: "nps" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_number).toBeUndefined();
    });

    test("handles object value for text field", () => {
      const response = {
        ...mockResponse,
        data: { "el-text": { nested: "value" } },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-text", hubFieldType: "text" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_text).toBe(JSON.stringify({ nested: "value" }));
    });

    test("handles invalid date string gracefully", () => {
      const response = {
        ...mockResponse,
        data: { "el-date": "not-a-date" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-date", hubFieldType: "date" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_date).toBeUndefined();
    });

    test("converts boolean string '1' to true", () => {
      const response = {
        ...mockResponse,
        data: { "el-bool": "1" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-bool", hubFieldType: "boolean" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_boolean).toBe(true);
    });

    test("converts boolean string 'false' to false", () => {
      const response = {
        ...mockResponse,
        data: { "el-bool": "false" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-bool", hubFieldType: "boolean" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_boolean).toBe(false);
    });

    test("handles array value for text field", () => {
      const response = {
        ...mockResponse,
        data: { "el-text": ["a", "b", "c"] },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-text", hubFieldType: "text" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_text).toBe("a, b, c");
    });

    test("handles single string value for categorical field", () => {
      // Provide an element with a choices array so the choice-lookup path does not crash.
      // The submitted value does not match any choice, so it passes through unchanged.
      const surveyWithChoices = {
        ...mockSurvey,
        blocks: [
          {
            elements: [
              {
                id: "el-multi",
                type: "multipleChoiceMulti",
                headline: { default: "Select features" },
                choices: [{ id: "ch-a", label: { default: "Option A" } }],
              },
            ],
          },
        ],
      } as unknown as TSurvey;
      const response = {
        ...mockResponse,
        data: { "el-multi": "single-choice" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-multi", hubFieldType: "categorical" })];
      const result = transformResponseToFeedbackRecords(response, surveyWithChoices, mappings, mockTenantId);
      expect(result[0].value_text).toBe("single-choice");
    });

    // ENG-1939: stored survey.blocks JSON is not re-validated on this path, so a choice element
    // can arrive with choices absent even though the schema requires min(2). A single string
    // answer routes through normalizeElementValue; with no choices and no otherOptionPlaceholder
    // it must fall through, not throw on choices.some(...). Covers both types because a
    // multipleChoiceMulti with a non-array value falls through the same as multipleChoiceSingle.
    test.each(["multipleChoiceSingle", "multipleChoiceMulti"] as const)(
      "does not crash when a %s element has no choices array (unmatched free-text answer)",
      (type) => {
        const surveyNoChoices = {
          ...mockSurvey,
          blocks: [{ elements: [{ id: "el-choice", type, headline: { default: "Pick one" } }] }],
        } as unknown as TSurvey;
        const response = {
          ...mockResponse,
          data: { "el-choice": "free text answer" },
        } as unknown as TResponse;
        const mappings = [createMapping({ elementId: "el-choice", hubFieldType: "categorical" })];

        const result = transformResponseToFeedbackRecords(response, surveyNoChoices, mappings, mockTenantId);

        expect(result).toHaveLength(1);
        expect(result[0].value_text).toBe("free text answer");
        expect(result[0].value_id).toBeUndefined();
      }
    );

    test("JSON-stringifies object value for categorical field (matrix/ranking responses)", () => {
      const response = {
        ...mockResponse,
        data: { "el-multi": { row1: "col1", row2: "col2" } },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-multi", hubFieldType: "categorical" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_text).toBe(JSON.stringify({ row1: "col1", row2: "col2" }));
      expect(result[0].value_text).not.toBe("[object Object]");
    });

    test("joins array values to comma-separated text for non-choice elements", () => {
      // `el-text` is a real openText element: the generic path stores the raw array joined, because
      // the per-option split only applies to multipleChoiceMulti. This used to use an element absent
      // from the survey to reach the same path, which stopped working once the transform started
      // skipping mappings whose element is gone (ENG-2064) — and that fixture was asserting the
      // orphan-publishing behaviour that guard exists to remove.
      const response = {
        ...mockResponse,
        data: { "el-text": ["LabelA", "LabelB", "LabelC"] },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-text", hubFieldType: "categorical" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result).toHaveLength(1);
      expect(result[0].field_id).toBe("el-text");
      expect(result[0].value_text).toBe("LabelA, LabelB, LabelC");
    });

    test("joins an empty array to an empty string for non-choice elements", () => {
      const response = {
        ...mockResponse,
        data: { "el-text": [] },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-text", hubFieldType: "categorical" })];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result).toHaveLength(1);
      expect(result[0].value_text).toBe("");
    });

    // ENG-2064: the guard the reconciler's hold-back depends on. `resolveDeletions` keeps orphaned
    // mappings when deleting them would leave a survey with none, on the stated grounds that they are
    // inert — and they were not, because every branch here tolerated a missing element and published
    // a record labelled "Untitled". `importHistoricalResponses` replays through the same loop, so a
    // deleted question kept exporting on every historical import too.
    test("publishes nothing for a mapping whose element is gone from the survey", () => {
      const response = {
        ...mockResponse,
        data: { "el-deleted": "an answer submitted before the question was removed" },
      } as unknown as TResponse;
      const mappings = [createMapping({ elementId: "el-deleted", hubFieldType: "text" })];

      expect(transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId)).toEqual([]);
    });

    test("still publishes the surviving mappings alongside an orphaned one", () => {
      // The guard must skip the orphan, not abandon the response.
      const response = {
        ...mockResponse,
        data: { "el-deleted": "orphaned", "el-text": "kept" },
      } as unknown as TResponse;
      const mappings = [
        createMapping({ elementId: "el-deleted", hubFieldType: "text" }),
        createMapping({ elementId: "el-text", hubFieldType: "text" }),
      ];

      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result).toHaveLength(1);
      expect(result[0].field_id).toBe("el-text");
    });

    test("JSON-stringifies object value for unknown hubFieldType (default branch)", () => {
      const response = {
        ...mockResponse,
        data: { "el-multi": { row1: "col1" } },
      } as unknown as TResponse;
      const mappings = [
        createMapping({
          elementId: "el-multi",
          hubFieldType: "unknown-type" as TFeedbackSourceFormbricksMapping["hubFieldType"],
        }),
      ];
      const result = transformResponseToFeedbackRecords(response, mockSurvey, mappings, mockTenantId);
      expect(result[0].value_text).toBe(JSON.stringify({ row1: "col1" }));
      expect(result[0].value_text).not.toBe("[object Object]");
    });
  });
});

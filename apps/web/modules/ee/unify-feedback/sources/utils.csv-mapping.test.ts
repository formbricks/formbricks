import { makeUnifySurvey } from "./__mocks__/utils-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TFeedbackSourceWithMappings } from "@formbricks/types/feedback-source";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { TSourceField } from "./types";
import {
  areAllRequiredCsvFieldsMapped,
  autoMapCsvSourceFields,
  canReimportHistoricalData,
  getMappedSurveyIds,
  getSelectableQuestionIds,
  getSelectionElementScope,
  notifyImportResult,
  sumImportTotals,
  toggleQuestionId,
} from "./utils";

vi.mock("react-hot-toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const { toast } = await import("react-hot-toast");

describe("autoMapCsvSourceFields", () => {
  const buildSourceFields = (names: string[]): TSourceField[] =>
    names.map((name) => ({ id: name, name, type: "string", sampleValue: "" }));

  test("maps timestamp column to collected_at with high confidence", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["timestamp", "answer"]),
      sampleRow: { timestamp: "2026-01-01", answer: "yes" },
      fileName: "feedback.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "collected_at");
    expect(mapping?.sourceFieldId).toBe("timestamp");
    expect(result.confidence.collected_at).toBe("high");
  });

  test("falls back to $now when no timestamp column is present", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["question", "answer"]),
      sampleRow: { question: "q1", answer: "yes" },
      fileName: "feedback.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "collected_at");
    expect(mapping?.staticValue).toBe("$now");
    expect(result.confidence.collected_at).toBe("high");
  });

  test("maps email to user_id with medium confidence", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["email", "answer"]),
      sampleRow: { email: "x@y.com", answer: "yes" },
      fileName: "feedback.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "user_id");
    expect(mapping?.sourceFieldId).toBe("email");
    expect(result.confidence.user_id).toBe("medium");
  });

  test.each(["submission_id", "response_id", "record_id", "ticket_id", "order_id"])(
    "maps %s to submission_id with high confidence",
    (columnName) => {
      const result = autoMapCsvSourceFields({
        sourceFields: buildSourceFields([columnName, "question", "answer"]),
        sampleRow: { [columnName]: "stable-1", question: "q1", answer: "yes" },
        fileName: "feedback.csv",
      });
      const mapping = result.mappings.find((m) => m.targetFieldId === "submission_id");
      expect(mapping?.sourceFieldId).toBe(columnName);
      expect(result.confidence.submission_id).toBe("high");
    }
  );

  test("prepopulates source_name from titleized filename", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["question", "answer"]),
      sampleRow: { question: "q1", answer: "yes" },
      fileName: "Q1-2026-survey.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "source_name");
    expect(mapping?.staticValue).toBe("Q1 2026 Survey");
    expect(result.confidence.source_name).toBe("high");
  });

  test("keeps source_name filename-derived even when the CSV has a source_name column", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["source_name", "question", "answer"]),
      sampleRow: { source_name: "malicious", question: "q1", answer: "yes" },
      fileName: "trusted-file.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "source_name");
    expect(mapping).toEqual({ targetFieldId: "source_name", staticValue: "Trusted File" });
  });

  test("ambiguous column claimed by highest-confidence target", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["question_id", "id"]),
      sampleRow: { question_id: "q1", id: "u1" },
      fileName: "x.csv",
    });
    const fieldIdMapping = result.mappings.find((m) => m.targetFieldId === "field_id");
    expect(fieldIdMapping?.sourceFieldId).toBe("question_id");
    expect(result.confidence.field_id).toBe("high");
  });

  test("maps realistic QA headers without leaving required basics unresolved", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields([
        "timestamp",
        "response_id",
        "email",
        "question",
        "answer",
        "language",
        "score",
      ]),
      sampleRow: {
        timestamp: "2026-01-01",
        response_id: "resp-1",
        email: "person@example.com",
        question: "How satisfied are you?",
        answer: "Great",
        language: "en",
        score: "9",
      },
      fileName: "google-forms-export.csv",
    });

    const validation = areAllRequiredCsvFieldsMapped(result.mappings);
    expect(validation).toEqual({ valid: true, missing: [] });
    expect(result.mappings.find((m) => m.targetFieldId === "field_id")?.sourceFieldId).toBe("question");
    expect(result.mappings.find((m) => m.targetFieldId === "field_label")?.sourceFieldId).toBe("question");
    expect(result.confidence.field_id).toBe("low");
  });

  test("infers field_type as static via sample sniffing when name has no hint", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["question", "value"]),
      sampleRow: { question: "q1", value: "42" },
      fileName: "x.csv",
    });
    const fieldTypeMapping = result.mappings.find((m) => m.targetFieldId === "field_type");
    expect(fieldTypeMapping?.staticValue).toBe("number");
    expect(result.confidence.field_type).toBe("medium");
  });

  test("infers field_type as 'rating' (high confidence) when response_value column is named 'rating'", () => {
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["question", "rating"]),
      sampleRow: { question: "q1", rating: "garbage" },
      fileName: "x.csv",
    });
    const mapping = result.mappings.find((m) => m.targetFieldId === "field_type");
    expect(mapping?.staticValue).toBe("rating");
    expect(result.confidence.field_type).toBe("high");
  });

  test.each(["field_type", "type"])(
    "auto-maps a %s column to field_type (high confidence) over static inference",
    (columnName) => {
      const result = autoMapCsvSourceFields({
        sourceFields: buildSourceFields(["question", "value", columnName]),
        sampleRow: { question: "q1", value: "9", [columnName]: "nps" },
        fileName: "x.csv",
      });
      const mapping = result.mappings.find((m) => m.targetFieldId === "field_type");
      expect(mapping?.sourceFieldId).toBe(columnName);
      expect(mapping?.staticValue).toBeUndefined();
      expect(result.confidence.field_type).toBe("high");
    }
  );

  test.each(["Embedded Data - DeviceType", "Page Type", "Website Type"])(
    "does not auto-map field_type to an unrelated 'type' column (%s)",
    (typeColumn) => {
      const result = autoMapCsvSourceFields({
        sourceFields: buildSourceFields(["response_id", "question", "answer", typeColumn]),
        sampleRow: {
          response_id: "resp-1",
          question: "How was it?",
          answer: "Great",
          [typeColumn]: "Desktop",
        },
        fileName: "feedback.csv",
      });

      // The column merely contains the word "type" and must not be claimed by field_type.
      expect(result.mappings.some((m) => m.sourceFieldId === typeColumn)).toBe(false);

      // field_type should be inferred as a static hub field type from the response value instead.
      const fieldTypeMapping = result.mappings.find((m) => m.targetFieldId === "field_type");
      expect(fieldTypeMapping?.sourceFieldId).toBeUndefined();
      expect(fieldTypeMapping?.staticValue).toBe("text");
    }
  );

  test("does not auto-map a target to a column that is empty in the sample row", () => {
    // "response_id" matches the submission_id alias, but it has no data in the sample row. Binding
    // it would make every row skip the transform, so it must be left unmapped for the user to fix.
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["response_id", "answer"]),
      sampleRow: { response_id: "", answer: "Great" },
      fileName: "feedback.csv",
    });

    expect(result.mappings.some((m) => m.sourceFieldId === "response_id")).toBe(false);
    expect(result.mappings.find((m) => m.targetFieldId === "submission_id")).toBeUndefined();
  });

  test("does not auto-map field_label/field_id to a descriptive '...Label' column", () => {
    // Descriptive analytics columns ending in "Label" must not be treated as field_label (and then
    // borrowed as field_id) — their values are long free text that fails the hub's field_id limit.
    const labelColumn = "Translated Comments - Topic Sentiment Label";
    const result = autoMapCsvSourceFields({
      sourceFields: buildSourceFields(["response_id", "answer", labelColumn]),
      sampleRow: { response_id: "r1", answer: "Great", [labelColumn]: "Very Negative,Neutral,Positive" },
      fileName: "feedback.csv",
    });

    expect(result.mappings.some((m) => m.sourceFieldId === labelColumn)).toBe(false);
    expect(result.mappings.find((m) => m.targetFieldId === "field_label")).toBeUndefined();
  });
});

describe("toggleQuestionId", () => {
  test("adds id when not present", () => {
    expect(toggleQuestionId(["a", "b"], "c")).toEqual(["a", "b", "c"]);
  });

  test("removes id when present", () => {
    expect(toggleQuestionId(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });

  test("adds to empty selection", () => {
    expect(toggleQuestionId([], "x")).toEqual(["x"]);
  });

  test("returns empty when removing the only id", () => {
    expect(toggleQuestionId(["only"], "only")).toEqual([]);
  });

  test("does not mutate the input array", () => {
    const input = ["a", "b"];
    const result = toggleQuestionId(input, "c");
    expect(input).toEqual(["a", "b"]);
    expect(result).not.toBe(input);
  });

  test("removes only the matching id when duplicates exist", () => {
    expect(toggleQuestionId(["a", "b", "a"], "a")).toEqual(["b"]);
  });
});

describe("getSelectionElementScope", () => {
  const element = (id: string, type: TSurveyElementTypeEnum) => ({ id, type, headline: id, required: false });
  const survey = makeUnifySurvey({
    elements: [
      element("q-open", TSurveyElementTypeEnum.OpenText),
      element("q-nps", TSurveyElementTypeEnum.NPS),
      element("q-file", TSurveyElementTypeEnum.FileUpload),
    ],
  });

  test("returns all when every selectable question is ticked", () => {
    const supportedOnly = makeUnifySurvey({
      elements: [
        element("q-open", TSurveyElementTypeEnum.OpenText),
        element("q-nps", TSurveyElementTypeEnum.NPS),
      ],
    });
    expect(getSelectionElementScope(supportedOnly, ["q-open", "q-nps"])).toBe("all");
  });

  test("returns specific when a selectable question is unticked", () => {
    expect(getSelectionElementScope(survey, ["q-open"])).toBe("specific");
  });

  test("returns specific when nothing is ticked", () => {
    expect(getSelectionElementScope(survey, [])).toBe("specific");
  });

  test("ignores an unticked unsupported question", () => {
    // q-file is a file upload, which the server cannot map, so leaving it out still covers everything.
    expect(getSelectionElementScope(survey, ["q-nps", "q-open"])).toBe("all");
  });

  test("form fields start unticked and never count against `all`", () => {
    const withForm = makeUnifySurvey({
      elements: [
        element("q-nps", TSurveyElementTypeEnum.NPS),
        element("form.company", TSurveyElementTypeEnum.FormFields),
      ],
    });
    expect(getSelectableQuestionIds(withForm)).toEqual(["q-nps"]);
    expect(getSelectionElementScope(withForm, ["q-nps"])).toBe("all");
    expect(getSelectionElementScope(withForm, ["form.company"])).toBe("specific");
  });

  test("a survey with only form fields to map is always specific, like on the server", () => {
    const formOnly = makeUnifySurvey({
      elements: [element("form.company", TSurveyElementTypeEnum.FormFields)],
    });
    expect(getSelectionElementScope(formOnly, ["form.company"])).toBe("specific");
  });

  test("returns null when the survey has no selectable questions", () => {
    const unsupportedOnly = makeUnifySurvey({
      elements: [
        element("q-file", TSurveyElementTypeEnum.FileUpload),
        element("q-sig", TSurveyElementTypeEnum.Signature),
      ],
    });
    expect(getSelectionElementScope(unsupportedOnly, [])).toBeNull();
    expect(getSelectionElementScope(makeUnifySurvey(), [])).toBeNull();
  });
});

describe("re-import historic data", () => {
  const buildSource = (overrides: Partial<TFeedbackSourceWithMappings> = {}): TFeedbackSourceWithMappings =>
    ({
      id: "fs1",
      type: "formbricks_survey",
      status: "active",
      formbricksMappings: [],
      ...overrides,
    }) as TFeedbackSourceWithMappings;

  const mapping = (surveyId: string, elementId: string) =>
    ({ surveyId, elementId }) as TFeedbackSourceWithMappings["formbricksMappings"][number];

  describe("getMappedSurveyIds", () => {
    test("collapses the one-row-per-question mappings to a single survey", () => {
      const source = buildSource({
        formbricksMappings: [mapping("survey1", "q1"), mapping("survey1", "q2"), mapping("survey1", "q3")],
      });

      expect(getMappedSurveyIds(source)).toEqual(["survey1"]);
    });

    test("returns every distinct survey rather than only the first", () => {
      const source = buildSource({
        formbricksMappings: [mapping("survey1", "q1"), mapping("survey2", "q1"), mapping("survey1", "q2")],
      });

      expect(getMappedSurveyIds(source)).toEqual(["survey1", "survey2"]);
    });

    test("returns nothing when the source has no mappings", () => {
      expect(getMappedSurveyIds(buildSource())).toEqual([]);
    });
  });

  describe("canReimportHistoricalData", () => {
    test("applies to a Formbricks source with a mapped survey", () => {
      expect(canReimportHistoricalData(buildSource({ formbricksMappings: [mapping("survey1", "q1")] }))).toBe(
        true
      );
    });

    test("does not apply to a Formbricks source with nothing mapped", () => {
      expect(canReimportHistoricalData(buildSource())).toBe(false);
    });

    test("does not apply to a CSV source, which importHistoricalResponses rejects", () => {
      const csvSource = buildSource({ type: "csv", formbricksMappings: [mapping("survey1", "q1")] });

      expect(canReimportHistoricalData(csvSource)).toBe(false);
    });

    test("does not apply to a paused source, whose owner switched off writes to the directory", () => {
      const paused = buildSource({ status: "paused", formbricksMappings: [mapping("survey1", "q1")] });

      expect(canReimportHistoricalData(paused)).toBe(false);
    });

    test("does not apply to an errored source, which the live pipeline also skips", () => {
      const errored = buildSource({ status: "error", formbricksMappings: [mapping("survey1", "q1")] });

      expect(canReimportHistoricalData(errored)).toBe(false);
    });
  });

  describe("sumImportTotals", () => {
    test("adds each count across surveys", () => {
      expect(
        sumImportTotals([
          { successes: 12, failures: 1, skipped: 3 },
          { successes: 5, failures: 0, skipped: 2 },
        ])
      ).toEqual({ successes: 17, failures: 1, skipped: 5 });
    });

    test("passes a single result through unchanged", () => {
      expect(sumImportTotals([{ successes: 7, failures: 2, skipped: 1 }])).toEqual({
        successes: 7,
        failures: 2,
        skipped: 1,
      });
    });

    test("is zero for no results", () => {
      expect(sumImportTotals([])).toEqual({ successes: 0, failures: 0, skipped: 0 });
    });
  });
});

describe("notifyImportResult", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A Hub outage does not throw: per-record errors are folded into `failures` and the action
  // resolves, so "resolved" is not evidence anything was written.
  test("reports an import that wrote nothing as a failure", () => {
    const imported = notifyImportResult({ successes: 0, failures: 412, skipped: 0 }, "message");

    expect(imported).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("message");
    expect(toast.success).not.toHaveBeenCalled();
  });

  test("reports a partial failure as a failure too", () => {
    const imported = notifyImportResult({ successes: 400, failures: 12, skipped: 0 }, "message");

    expect(imported).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("message");
  });

  test("reports a clean run as a success", () => {
    const imported = notifyImportResult({ successes: 6, failures: 0, skipped: 2 }, "message");

    expect(imported).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("message");
    expect(toast.error).not.toHaveBeenCalled();
  });

  // The create modal's success toast carries a link to the feedback records. Routing a failure
  // through it would invite the user to go and look at records that were never written.
  test("uses the caller's success toast only when the import succeeded", () => {
    const showSuccess = vi.fn();

    notifyImportResult({ successes: 6, failures: 0, skipped: 0 }, "ok", showSuccess);
    notifyImportResult({ successes: 0, failures: 6, skipped: 0 }, "failed", showSuccess);

    expect(showSuccess).toHaveBeenCalledTimes(1);
    expect(showSuccess).toHaveBeenCalledWith("ok");
    expect(toast.error).toHaveBeenCalledWith("failed");
  });
});

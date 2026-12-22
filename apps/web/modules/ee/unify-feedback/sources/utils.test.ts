import { beforeEach, describe, expect, test, vi } from "vitest";
import { TFeedbackSourceWithMappings } from "@formbricks/types/feedback-source";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { MAX_CSV_VALUES, TFieldMapping, TSourceField, TUnifySurvey } from "./types";
import {
  areAllRequiredCsvFieldsMapped,
  autoMapCsvSourceFields,
  canReimportHistoricalData,
  getCsvIdentityMappingAlert,
  getFeedbackSourceOptions,
  getMappedSurveyIds,
  getSelectableQuestionIds,
  getSelectionElementScope,
  getSuggestedSurveys,
  inferFieldType,
  isCsvUserDefinedStaticValueMapping,
  isFeedbackSourceNameValid,
  notifyImportResult,
  parseCSVColumnsToFields,
  sumImportTotals,
  titleizeFromFileName,
  toggleQuestionId,
  validateCsvFile,
} from "./utils";

vi.mock("react-hot-toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const { toast } = await import("react-hot-toast");

const mockT = (key: string) => key;

const makeUnifySurvey = (overrides: Partial<TUnifySurvey> = {}): TUnifySurvey => ({
  id: "survey-1",
  name: "Survey 1",
  status: "active",
  elements: [],
  createdAt: new Date("2026-01-01T00:00:00Z"),
  visibility: "workspace",
  ...overrides,
});

describe("getSuggestedSurveys", () => {
  test("excludes surveys already backing a feedback source", () => {
    const surveys = [makeUnifySurvey({ id: "connected" }), makeUnifySurvey({ id: "unconnected" })];
    const result = getSuggestedSurveys(surveys, ["connected"]);
    expect(result.map((s) => s.id)).toEqual(["unconnected"]);
  });

  test("excludes draft surveys", () => {
    const surveys = [
      makeUnifySurvey({ id: "draft", status: "draft" }),
      makeUnifySurvey({ id: "active", status: "active" }),
      makeUnifySurvey({ id: "paused", status: "paused" }),
      makeUnifySurvey({ id: "completed", status: "completed" }),
    ];
    const result = getSuggestedSurveys(surveys, []);
    expect(result.map((s) => s.id)).toEqual(["active", "paused", "completed"]);
  });

  test("excludes surveys that are both connected and drafts", () => {
    const surveys = [
      makeUnifySurvey({ id: "connected-draft", status: "draft" }),
      makeUnifySurvey({ id: "connected-active", status: "active" }),
      makeUnifySurvey({ id: "suggestable", status: "active" }),
    ];
    const result = getSuggestedSurveys(surveys, ["connected-draft", "connected-active"]);
    expect(result.map((s) => s.id)).toEqual(["suggestable"]);
  });

  test("returns an empty array when every survey is a draft or connected", () => {
    const surveys = [
      makeUnifySurvey({ id: "draft", status: "draft" }),
      makeUnifySurvey({ id: "connected", status: "active" }),
    ];
    expect(getSuggestedSurveys(surveys, ["connected"])).toEqual([]);
  });
});

describe("getFeedbackSourceOptions", () => {
  test("returns formbricks, csv, api ingestion, and mcp options", () => {
    const options = getFeedbackSourceOptions(mockT as never);
    expect(options).toHaveLength(4);
    expect(options[0].id).toBe("formbricks_survey");
    expect(options[1].id).toBe("csv");
    expect(options[2].id).toBe("api_ingestion");
    expect(options[3].id).toBe("feedback_record_mcp");
  });

  test("uses translation keys for name and description", () => {
    const options = getFeedbackSourceOptions(mockT as never);
    expect(options[0].name).toBe("workspace.unify.formbricks_surveys");
    expect(options[0].description).toBe("workspace.unify.source_connect_formbricks_description");
    expect(options[1].name).toBe("workspace.unify.csv_import");
    expect(options[1].description).toBe("workspace.unify.source_connect_csv_description");
    expect(options[2].name).toBe("workspace.unify.api_ingestion");
    expect(options[2].description).toBe("workspace.unify.api_ingestion_settings_description");
    expect(options[3].name).toBe("workspace.unify.feedback_record_mcp");
    expect(options[3].description).toBe("workspace.unify.source_connect_feedback_record_mcp_description");
  });
});

describe("parseCSVColumnsToFields", () => {
  test("parses comma-separated column names into source fields", () => {
    const result = parseCSVColumnsToFields("name,email,score");
    expect(result).toHaveLength(3);
    expect(result).toEqual<TSourceField[]>([
      { id: "name", name: "name", type: "string", sampleValue: "Sample name" },
      { id: "email", name: "email", type: "string", sampleValue: "Sample email" },
      { id: "score", name: "score", type: "string", sampleValue: "Sample score" },
    ]);
  });

  test("trims whitespace from column names", () => {
    const result = parseCSVColumnsToFields(" name , email , score ");
    expect(result[0].id).toBe("name");
    expect(result[1].id).toBe("email");
    expect(result[2].id).toBe("score");
  });

  test("handles single column", () => {
    const result = parseCSVColumnsToFields("feedback");
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("feedback");
  });

  test("generates sample values from column names", () => {
    const result = parseCSVColumnsToFields("rating,comment");
    expect(result[0].sampleValue).toBe("Sample rating");
    expect(result[1].sampleValue).toBe("Sample comment");
  });
});

const createMockFile = (name: string, size: number, type: string): File => {
  const file = new File([], name, { type });
  Object.defineProperty(file, "size", { value: size });

  return file;
};

describe("validateCsvFile", () => {
  test("accepts a valid .csv file", () => {
    const file = createMockFile("data.csv", 1024, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: true });
  });

  test("rejects a file without .csv extension", () => {
    const file = createMockFile("data.xlsx", 1024, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: false, error: "workspace.unify.csv_files_only" });
  });

  test("rejects a file with wrong MIME type", () => {
    const file = createMockFile("data.csv", 1024, "application/json");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: false, error: "workspace.unify.csv_files_only" });
  });

  test("accepts a .csv file with empty MIME type", () => {
    const file = createMockFile("data.csv", 1024, "");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: true });
  });

  test("accepts a .csv file with alternative csv MIME type", () => {
    const file = createMockFile("report.csv", 512, "application/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: true });
  });

  test("rejects a file exceeding the size limit", () => {
    const file = createMockFile("big.csv", MAX_CSV_VALUES.FILE_SIZE + 1, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: false, error: "workspace.unify.csv_file_too_large" });
  });

  test("accepts a file exactly at the size limit", () => {
    const file = createMockFile("exact.csv", MAX_CSV_VALUES.FILE_SIZE, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: true });
  });

  test("accepts a CSV file larger than 14MB", () => {
    const file = createMockFile("large.csv", 14 * 1024 * 1024, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: true });
  });

  test("checks extension before MIME type", () => {
    const file = createMockFile("data.txt", 100, "text/csv");
    const result = validateCsvFile(file, mockT as never);
    expect(result).toEqual({ valid: false, error: "workspace.unify.csv_files_only" });
  });
});

describe("isFeedbackSourceNameValid", () => {
  test("returns true for non-empty name", () => {
    expect(isFeedbackSourceNameValid("My FeedbackSource")).toBe(true);
  });

  test("returns false for empty string", () => {
    expect(isFeedbackSourceNameValid("")).toBe(false);
  });

  test("returns false for whitespace-only string", () => {
    expect(isFeedbackSourceNameValid("   ")).toBe(false);
    expect(isFeedbackSourceNameValid("\t\n  ")).toBe(false);
  });

  test("returns true for name with surrounding whitespace", () => {
    expect(isFeedbackSourceNameValid("  name  ")).toBe(true);
  });

  test("returns true for single character", () => {
    expect(isFeedbackSourceNameValid("a")).toBe(true);
  });
});

describe("getCsvIdentityMappingAlert", () => {
  test("returns both_fixed when submission_id and field_id use fixed values", () => {
    expect(
      getCsvIdentityMappingAlert([
        { targetFieldId: "submission_id", staticValue: "batch-1" },
        { targetFieldId: "field_id", staticValue: "nps-score" },
      ])
    ).toEqual({ type: "both_fixed" });
  });

  test("returns submission_id when only submission_id uses a fixed value", () => {
    expect(
      getCsvIdentityMappingAlert([
        { targetFieldId: "submission_id", staticValue: "batch-1" },
        { targetFieldId: "field_id", sourceFieldId: "question_id" },
      ])
    ).toEqual({ type: "single_fixed", field: "submission_id" });
  });

  test("returns field_id when only field_id uses a fixed value", () => {
    expect(
      getCsvIdentityMappingAlert([
        { targetFieldId: "submission_id", sourceFieldId: "response_id" },
        { targetFieldId: "field_id", staticValue: "nps-score" },
      ])
    ).toEqual({ type: "single_fixed", field: "field_id" });
  });

  test("returns null when both identity fields are column-mapped", () => {
    expect(
      getCsvIdentityMappingAlert([
        { targetFieldId: "submission_id", sourceFieldId: "response_id" },
        { targetFieldId: "field_id", sourceFieldId: "question_id" },
      ])
    ).toBeNull();
  });
});

describe("isCsvUserDefinedStaticValueMapping", () => {
  test("returns false for $now timestamp mappings", () => {
    expect(isCsvUserDefinedStaticValueMapping({ targetFieldId: "collected_at", staticValue: "$now" })).toBe(
      false
    );
  });

  test("returns false for column mappings", () => {
    expect(
      isCsvUserDefinedStaticValueMapping({ targetFieldId: "submission_id", sourceFieldId: "response_id" })
    ).toBe(false);
  });
});

describe("areAllRequiredCsvFieldsMapped", () => {
  const fullMappings: TFieldMapping[] = [
    { targetFieldId: "submission_id", sourceFieldId: "response_id" },
    { targetFieldId: "field_id", sourceFieldId: "qid" },
    { targetFieldId: "field_label", sourceFieldId: "label" },
    { targetFieldId: "field_type", staticValue: "text" },
    { targetFieldId: "response_value", sourceFieldId: "answer" },
  ];

  test("returns valid=true and missing=[] when every required UI field is resolved", () => {
    expect(areAllRequiredCsvFieldsMapped(fullMappings)).toEqual({ valid: true, missing: [] });
  });

  test.each(["submission_id", "field_id", "field_type", "response_value"])(
    "returns valid=false and lists %s when missing",
    (missingId) => {
      const partial = fullMappings.filter((m) => m.targetFieldId !== missingId);
      const result = areAllRequiredCsvFieldsMapped(partial);
      expect(result.valid).toBe(false);
      expect(result.missing).toContain(missingId);
    }
  );

  test("treats whitespace-only staticValue as unmapped", () => {
    const incomplete: TFieldMapping[] = [
      ...fullMappings.filter((m) => m.targetFieldId !== "field_type"),
      { targetFieldId: "field_type", staticValue: "   " },
    ];
    expect(areAllRequiredCsvFieldsMapped(incomplete).missing).toContain("field_type");
  });

  test("treats invalid static field_type as unmapped", () => {
    const invalidFieldType: TFieldMapping[] = [
      ...fullMappings.filter((m) => m.targetFieldId !== "field_type"),
      { targetFieldId: "field_type", staticValue: "not_a_field_type" },
    ];
    expect(areAllRequiredCsvFieldsMapped(invalidFieldType).missing).toContain("field_type");
  });

  test("does not require collected_at (defaults to $now)", () => {
    expect(areAllRequiredCsvFieldsMapped(fullMappings).missing).not.toContain("collected_at");
  });

  test("does not require source_id", () => {
    expect(areAllRequiredCsvFieldsMapped(fullMappings).missing).not.toContain("source_id");
  });

  test("does not require field_label", () => {
    const withoutFieldLabel = fullMappings.filter((m) => m.targetFieldId !== "field_label");

    expect(areAllRequiredCsvFieldsMapped(withoutFieldLabel)).toEqual({ valid: true, missing: [] });
  });
});

describe("titleizeFromFileName", () => {
  test.each([
    ["feedback.csv", "Feedback"],
    ["q1-2026-survey.csv", "Q1 2026 Survey"],
    ["customer_feedback_data.csv", "Customer Feedback Data"],
    ["Mixed Case File.CSV", "Mixed Case File"],
    ["nps results", "Nps Results"],
    ["", ""],
  ])("titleizes %s to %s", (input, expected) => {
    expect(titleizeFromFileName(input)).toBe(expected);
  });
});

describe("inferFieldType", () => {
  test("detects integer numbers from samples", () => {
    expect(inferFieldType({ samples: ["3", "5", "10"] })).toBe("number");
  });

  test("detects floating-point numbers from samples", () => {
    expect(inferFieldType({ samples: ["3.14", "-2.5"] })).toBe("number");
  });

  test("detects booleans from samples", () => {
    expect(inferFieldType({ samples: ["true", "false", "yes", "no"] })).toBe("boolean");
  });

  test("detects ISO dates from samples", () => {
    expect(inferFieldType({ samples: ["2026-01-01", "2026-02-15T10:00:00Z"] })).toBe("date");
  });

  test("falls back to text for arbitrary strings", () => {
    expect(inferFieldType({ samples: ["hello", "world"] })).toBe("text");
  });

  test("returns text for empty samples", () => {
    expect(inferFieldType({ samples: [] })).toBe("text");
    expect(inferFieldType({ samples: ["", "  "] })).toBe("text");
  });

  test("name hint wins over sample sniff (rating column with garbage samples)", () => {
    expect(inferFieldType({ columnName: "rating", samples: ["asdf", "qwer"] })).toBe("rating");
  });

  test.each([
    ["nps", "nps"],
    ["nps_score", "nps"],
    ["csat", "csat"],
    ["ces", "ces"],
    ["stars", "rating"],
    ["score", "rating"],
    ["comment", "text"],
    ["category", "categorical"],
    ["is_promoter", "boolean"],
    ["has_responded", "boolean"],
    ["submitted_at", "date"],
  ])("name hint %s → %s", (columnName, expected) => {
    expect(inferFieldType({ columnName, samples: [] })).toBe(expected);
  });

  test("name with no hint falls back to sample sniffing", () => {
    expect(inferFieldType({ columnName: "anonymous", samples: ["42"] })).toBe("number");
  });
});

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

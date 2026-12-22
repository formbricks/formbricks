import { describe, expect, test, vi } from "vitest";
import { MAX_CSV_VALUES, TFieldMapping, TSourceField, TUnifySurvey } from "./types";
import {
  areAllRequiredCsvFieldsMapped,
  getCsvIdentityMappingAlert,
  getFeedbackSourceOptions,
  getSuggestedSurveys,
  inferFieldType,
  isCsvUserDefinedStaticValueMapping,
  isFeedbackSourceNameValid,
  parseCSVColumnsToFields,
  titleizeFromFileName,
  validateCsvFile,
} from "./utils";

vi.mock("react-hot-toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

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

const createMockFile = (name: string, size: number, type: string): File => {
  const file = new File([], name, { type });
  Object.defineProperty(file, "size", { value: size });

  return file;
};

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

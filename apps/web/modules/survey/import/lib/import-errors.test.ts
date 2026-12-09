import { describe, expect, test } from "vitest";
import enUS from "@/locales/en-US.json";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  getSurveyImportErrorMessage,
  getSurveyImportFieldProblemHeadline,
  getSurveyImportRequestErrorCode,
} from "./import-errors";

const refusal = (status: number, code?: string, invalidParamNames: string[] = []) =>
  new V3ApiError({
    status,
    detail: "refused",
    code,
    invalid_params: invalidParamNames.map((name) => ({ name, reason: "bad" })),
  });

/** A refusal of the uploaded file, coded the way the import route codes it. */
const fileRefusal = (status: number, paramCode: string, identifier?: string) =>
  new V3ApiError({
    status,
    detail: "refused",
    code: status === 415 ? "unsupported_media_type" : "unprocessable_content",
    invalid_params: [{ name: "file", reason: "bad", code: paramCode, ...(identifier ? { identifier } : {}) }],
  });

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

describe("getSurveyImportRequestErrorCode", () => {
  test.each([
    [
      "an array past the JSON budget",
      fileRefusal(422, "file_limit_exceeded", "array_items"),
      "file_too_complex",
    ],
    ["nesting past the cap", fileRefusal(422, "file_limit_exceeded", "nesting_depth"), "file_too_complex"],
    ["a file too slow to read", fileRefusal(422, "file_limit_exceeded", "read_time"), "file_too_complex"],
    ["a broken file", fileRefusal(422, "file_unreadable"), "file_unreadable"],
    ["a body the dialog sent wrong", refusal(400, "bad_request", ["fileName"]), "file_unreadable"],
    ["a body that is not multipart", refusal(415, "unsupported_media_type"), "file_type_unsupported"],
    [
      "a kind of file the import does not read",
      fileRefusal(415, "file_type_unsupported", "csv"),
      "file_type_unsupported",
    ],
    ["a .doc or .xls", fileRefusal(415, "file_type_unsupported", "legacy_office"), "file_type_unsupported"],
    [
      "a Formbricks file whose survey is too large",
      fileRefusal(413, "file_limit_exceeded", "survey_size"),
      "survey_too_large",
    ],
    [
      "a malformed Formbricks file",
      refusal(422, "formbricks_file_invalid", ["file.survey.blocks.0.elements.0.headline"]),
      "formbricks_file_invalid",
    ],
    [
      "a Formbricks file from a newer Formbricks",
      refusal(422, "formbricks_file_too_new", ["file.formbricks.format"]),
      "formbricks_file_too_new",
    ],
    ["a missing session", refusal(401, "not_authenticated"), "not_authenticated"],
    ["a body over the route's limit", refusal(413, "payload_too_large"), "file_too_large"],
    ["an archive past a zip limit", fileRefusal(413, "file_limit_exceeded", "zip_entries"), "file_too_large"],
    ["valid JSON that is not a QSF", fileRefusal(422, "qsf_not_recognized"), "qsf_not_recognized"],
    [
      "a 422 naming no problem it knows, which no lane's wording fits",
      refusal(422, "unprocessable_content", ["file.SurveyEntry"]),
      "file_unreadable",
    ],
    ["the AI gate", refusal(403, "ai_smart_tools_disabled"), "ai_smart_tools_disabled"],
    ["an import already running", refusal(429, "concurrency_limit_reached"), "concurrency_limit_reached"],
    ["a full pod", refusal(503, "capacity_reached"), "capacity_reached"],
    ["a refusal without a code", refusal(500), "ai_unknown"],
  ])("maps %s", (_case, error, code) => {
    expect(getSurveyImportRequestErrorCode(error)).toBe(code);
  });
  test("names the limit a Qualtrics export is past", () => {
    const error = new V3ApiError({
      status: 422,
      detail: "refused",
      code: "unprocessable_content",
      invalid_params: [
        {
          name: "file.SurveyElements",
          reason: "too many",
          code: "qsf_limit_exceeded",
          identifier: "questions",
        },
      ],
    });

    expect(getSurveyImportRequestErrorCode(error)).toBe("qsf_limit_exceeded:questions");
  });

  test("says where a JSON file stops parsing, from the refusal's details", () => {
    const error = new V3ApiError({
      status: 422,
      detail: "refused",
      code: "unprocessable_content",
      invalid_params: [{ name: "file", reason: "bad", code: "file_unreadable", identifier: "json_syntax" }],
      details: { line: 40, column: 3 },
    });

    expect(getSurveyImportRequestErrorCode(error)).toBe("json_invalid:40:3");
  });

  test.each([
    ["no details", undefined],
    ["a line that is no line", { line: 0, column: 3 }],
    ["a column that is no number", { line: 4, column: "3" }],
  ])("a JSON file that does not parse, with %s, is still not an unreadable one", (_case, details) => {
    const error = new V3ApiError({
      status: 422,
      detail: "refused",
      code: "unprocessable_content",
      invalid_params: [{ name: "file", reason: "bad", code: "file_unreadable", identifier: "json_syntax" }],
      details,
    });

    expect(getSurveyImportRequestErrorCode(error)).toBe("json_invalid");
  });

  test.each([
    "rows",
    "columns",
    "cell_size",
    "xml_depth",
    "xml_elements",
    "paragraphs",
    "tables",
    "table_cells",
    "source_size",
  ])("names the limit a question list is past (%s)", (limit) => {
    expect(getSurveyImportRequestErrorCode(fileRefusal(422, "document_limit_exceeded", limit))).toBe(
      `document_limit_exceeded:${limit}`
    );
  });
});

describe("getSurveyImportErrorMessage for a JSON file that does not parse", () => {
  test("names the line and column, rather than asking for a new export that would lose the edits", () => {
    expect(getSurveyImportErrorMessage("json_invalid:40:3", t)).toBe(
      'workspace.surveys.import.errors.invalid_json_at {"line":40,"column":3}'
    );
    expect(getSurveyImportErrorMessage("json_invalid", t)).toBe(
      "workspace.surveys.import.errors.invalid_json"
    );
  });
});

describe("getSurveyImportErrorMessage for a question list past a limit", () => {
  test.each([
    "rows",
    "columns",
    "cell_size",
    "xml_depth",
    "xml_elements",
    "paragraphs",
    "tables",
    "table_cells",
    "source_size",
    "text_size",
  ])("says which limit for %s", (limit) => {
    expect(getSurveyImportErrorMessage(`document_limit_exceeded:${limit}`, t)).toBe(
      `workspace.surveys.import.errors.document_limits.${limit}`
    );
  });

  test("says the document holds too much content for too many attributes, as for too many elements", () => {
    expect(getSurveyImportErrorMessage("document_limit_exceeded:xml_attributes", t)).toBe(
      "workspace.surveys.import.errors.document_limits.xml_elements"
    );
  });

  test("falls back to a general line for a limit this client does not know yet", () => {
    expect(getSurveyImportErrorMessage("document_limit_exceeded:something_new", t)).toBe(
      "workspace.surveys.import.errors.document_limits.other"
    );
  });
});

describe("getSurveyImportErrorMessage for a file past a limit", () => {
  test.each([
    "questions",
    "options",
    "languages",
    "language_keys",
    "blocks",
    "block_entries",
    "flow_nodes",
    "flow_depth",
    "embedded_data",
    "texts",
    "formatted_texts",
    "prompt_size",
  ])("says which limit for %s", (limit) => {
    expect(getSurveyImportErrorMessage(`qsf_limit_exceeded:${limit}`, t)).toBe(
      `workspace.surveys.import.errors.limits.${limit}`
    );
  });

  test("falls back to a general line for a limit this client does not know yet", () => {
    expect(getSurveyImportErrorMessage("qsf_limit_exceeded:something_new", t)).toBe(
      "workspace.surveys.import.errors.limits.other"
    );
  });
});

describe("getSurveyImportErrorMessage for each refusal and stream error", () => {
  test.each([
    ["file_wrong_extension", "wrong_extension"],
    ["file_empty", "empty_file"],
    ["file_too_large", "file_too_large"],
    ["qsf_not_recognized", "not_a_qsf"],
    ["file_needs_ai", "needs_ai"],
    ["file_earlier_excel_export", "earlier_excel_export"],
    ["file_type_unsupported", "file_type_unsupported"],
    ["survey_too_large", "survey_too_large"],
    ["formbricks_file_invalid", "formbricks_file_invalid"],
    ["formbricks_file_too_new", "formbricks_file_too_new"],
    ["idempotency_key_in_use", "still_creating"],
    ["survey_active", "survey_active"],
    ["survey_changed_again", "survey_changed_again"],
    ["file_too_complex", "too_complex"],
    ["file_unreadable", "unreadable"],
    ["not_authenticated", "session_expired"],
    ["forbidden", "not_allowed"],
    ["concurrency_limit_reached", "already_importing"],
    ["capacity_reached", "busy"],
    ["import_timed_out", "timed_out"],
    ["import_failed", "failed"],
    ["import_too_large", "too_many_questions"],
    ["import_nothing_importable", "nothing_importable"],
    ["import_no_questions", "no_questions"],
    ["import_too_large_for_ai", "too_large_for_ai"],
    ["import_partly_unread", "partly_unread"],
  ])("%s", (code, key) => {
    expect(getSurveyImportErrorMessage(code, t)).toBe(`workspace.surveys.import.errors.${key}`);
  });
});

describe("getSurveyImportErrorMessage", () => {
  test("says when to retry a rate-limited import", () => {
    expect(getSurveyImportErrorMessage("too_many_requests", t, 42)).toBe(
      'workspace.surveys.import.errors.rate_limited {"seconds":42}'
    );
  });

  test("falls back to Create with AI's wording without a Retry-After", () => {
    expect(getSurveyImportErrorMessage("too_many_requests", t)).toBe(
      "workspace.surveys.ai_create.too_many_requests"
    );
  });

  test("says when to retry once the AI provider's quota frees up", () => {
    expect(getSurveyImportErrorMessage("ai_quota_exceeded", t, 30)).toBe(
      'workspace.surveys.import.errors.ai_busy {"seconds":30}'
    );
  });

  test.each([
    ["ai_output_too_long", "workspace.surveys.import.errors.too_complex"],
    ["bad_request", "workspace.surveys.import.errors.failed"],
  ])("words %s for a file, not a prompt", (code, message) => {
    expect(getSurveyImportErrorMessage(code, t)).toBe(message);
  });

  test("tells an import already running apart from the rate limit", () => {
    expect(getSurveyImportErrorMessage("concurrency_limit_reached", t, 15)).toBe(
      "workspace.surveys.import.errors.already_importing"
    );
  });

  test.each([
    ["qsf_not_recognized", "workspace.surveys.import.errors.not_a_qsf"],
    ["import_timed_out", "workspace.surveys.import.errors.timed_out"],
    ["ai_quota_exceeded", "workspace.surveys.ai_create.ai_rate_limited"],
    ["something_new", "common.something_went_wrong_please_try_again"],
    // Names every object carries find no message of their own.
    ["constructor", "common.something_went_wrong_please_try_again"],
    ["__proto__", "common.something_went_wrong_please_try_again"],
  ])("words %s", (code, message) => {
    expect(getSurveyImportErrorMessage(code, t)).toBe(message);
  });
});

describe("getSurveyImportFieldProblemHeadline", () => {
  /** The en-US text of a key, as the dialog shows it; the key itself when en-US has none. */
  const english = (key: string): string => {
    const text = key
      .split(".")
      .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], enUS);
    return typeof text === "string" ? text : key;
  };

  test.each([
    ["missing_required_field", "This field is missing"],
    ["unsupported_field", "This field isn’t part of a survey"],
    ["dangling_reference", "This points at something the file doesn’t include"],
    ["invalid_reference", "This points at something that doesn’t exist"],
    ["misordered_reference", "This refers to a question that comes after it"],
    ["immutable_identifier", "This ID can’t change anymore: the survey is no longer a draft"],
    ["read_only_field", "This can’t be changed by an import"],
    ["duplicate_identifier", "This ID is used twice"],
    ["forbidden_identifier", "This name is reserved"],
    ["missing_translation", "A translation is missing"],
    ["invalid_locale", "This language code isn’t valid"],
    ["unsupported_locale", "This language code isn’t valid"],
    ["duplicate_locale", "This language is listed twice"],
    ["limit_exceeded", "This is over the limit"],
  ])("says what is wrong with a field coded %s, in the user's language", (code, headline) => {
    expect(getSurveyImportFieldProblemHeadline(code, english)).toBe(headline);
  });

  test("says a field without a code, or with one it does not know, is not valid", () => {
    expect(getSurveyImportFieldProblemHeadline(undefined, english)).toBe("This field isn’t valid");
    expect(getSurveyImportFieldProblemHeadline("something_new", english)).toBe("This field isn’t valid");
  });
});

describe("an Excel export whose rows are another survey's (ENG-6809)", () => {
  test("is named and said in its own words", () => {
    const errorCode = getSurveyImportRequestErrorCode(fileRefusal(422, "excel_export_other_survey"));
    expect(errorCode).toBe("excel_export_other_survey");
    expect(getSurveyImportErrorMessage(errorCode, t)).toBe(
      "workspace.surveys.import.errors.excel_export_other_survey"
    );
  });
});

describe("a translations workbook uploaded through the survey import (ENG-4009)", () => {
  test("is pointed at the editor's Languages card instead of being called unreadable", () => {
    const error = new V3ApiError({
      status: 422,
      detail: "This is a translations file. Use the Languages card in the survey editor to apply it.",
      code: "translations_workbook_elsewhere",
    });

    const errorCode = getSurveyImportRequestErrorCode(error);
    expect(errorCode).toBe("file_translations_workbook");
    expect(getSurveyImportErrorMessage(errorCode, t)).toBe(
      "workspace.surveys.import.errors.translations_workbook"
    );
  });
});

describe("getSurveyImportFieldProblemHeadline for the published lock", () => {
  test.each([
    "immutable_question_code",
    "immutable_answer_code",
    "immutable_question_type",
    "immutable_option_text",
    "immutable_option_deletion",
  ] as const)("says %s can’t change once the survey is published", (code) => {
    expect(getSurveyImportFieldProblemHeadline(code, t)).toBe(
      "workspace.surveys.import.errors.field_problems.immutable_published"
    );
  });
});

describe("getSurveyImportFieldProblemHeadline for the date order lock", () => {
  test("names responses, not publishing, as the reason", () => {
    expect(getSurveyImportFieldProblemHeadline("immutable_date_format", t)).toBe(
      "workspace.surveys.import.errors.field_problems.immutable_date_format"
    );
  });
});

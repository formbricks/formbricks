import { describe, expect, test } from "vitest";
import type { TSurveyImportReport } from "@/modules/survey/import/types";
import {
  getSurveyImportIssueLine,
  getSurveyImportIssueSummary,
  sortSurveyImportIssues,
} from "./import-report";
import { getSkippedQuestionReason } from "./skipped-questions";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key.split(".").pop()} ${JSON.stringify(options)}` : (key.split(".").pop() ?? key);

/** A skipped question's line under `t` above: the lead sentence with its reason. */
const skippedLine = (reason: string) => `question_skipped_reason ${JSON.stringify({ reason })}`;
const SKIPPED_AI = skippedLine("ai_skipped");

// ENG-7070: a document's line names its question by where it is and what it says.
describe("getSurveyImportIssueLine, for a document's question", () => {
  const skipped = { code: "question_skipped", severity: "warning", params: { cause: "ai_skipped" } } as const;

  test.each([
    [{ kind: "row", row: 5 }, 'place_row {"row":5}'],
    [{ kind: "paragraph", paragraph: 12 }, 'place_paragraph {"paragraph":12}'],
    [{ kind: "table_row", table: 1, row: 2 }, 'place_table_row {"table":1,"row":2}'],
  ] as const)("names %o", (place, expected) => {
    expect(getSurveyImportIssueLine({ ...skipped, place }, t)).toBe(`${expected}: ${SKIPPED_AI}`);
  });

  test("quotes the question's text after the place", () => {
    const line = getSurveyImportIssueLine(
      { ...skipped, place: { kind: "row", row: 5 }, questionText: "How often do you visit?" },
      t
    );
    expect(line).toBe(
      'subject_with_text {"subject":"place_row {\\"row\\":5}","text":"How often do you visit?"}: ' +
        SKIPPED_AI
    );
  });

  test("names the ID the file gives the question rather than its place", () => {
    const line = getSurveyImportIssueLine(
      { code: "logic_imported", severity: "warning", place: { kind: "row", row: 9 }, questionTag: "03" },
      t
    );
    expect(line).toBe('question_tag {"tag":"03"}: logic_imported_no_description');
  });

  test("keeps a Qualtrics tag as it is, and quotes a text with no other subject", () => {
    expect(getSurveyImportIssueLine({ ...skipped, questionTag: "Q12" }, t)).toBe(`Q12: ${SKIPPED_AI}`);
    expect(getSurveyImportIssueLine({ ...skipped, questionText: "Why?" }, t)).toBe(
      `subject_text {"text":"Why?"}: ${SKIPPED_AI}`
    );
  });

  test("leaves out a place of a kind this client does not know yet", () => {
    const place = { kind: "slide", slide: 3 } as unknown as { kind: "row"; row: number };
    expect(getSurveyImportIssueLine({ ...skipped, place }, t)).toBe(SKIPPED_AI);
  });
});

describe("getSurveyImportIssueSummary", () => {
  const issue = (code: string, severity: "warning" | "info" = "warning") =>
    ({ code, severity }) as TSurveyImportReport["issues"][number];

  test("says what the warnings are, in the order the lines are listed, then the notes", () => {
    const issues = [
      issue("ending_added", "info"),
      issue("question_skipped"),
      issue("logic_imported"),
      issue("text_not_split"),
      issue("logic_not_imported"),
      issue("logic_imported"),
      issue("logic_imported"),
    ];

    expect(getSurveyImportIssueSummary(issues, t)).toEqual([
      'logic_to_check {"count":3}',
      'logic_not_imported {"count":1}',
      'summary_questions_skipped {"count":1}',
      'summary_other_warnings {"count":1}',
      'summary_notes {"count":1}',
    ]);
    expect(sortSurveyImportIssues(issues).map((sorted) => sorted.code)).toEqual([
      "logic_imported",
      "logic_imported",
      "logic_imported",
      "logic_not_imported",
      "question_skipped",
      "text_not_split",
      "ending_added",
    ]);
  });

  test("counts warnings of no named kind as warnings when they are the only ones", () => {
    expect(getSurveyImportIssueSummary([issue("text_not_split"), issue("image_dropped")], t)).toEqual([
      'summary_warnings {"count":2}',
    ]);
  });

  test("counts an imported rule sent as a note as a rule to check, like the facts row, and is empty for no line", () => {
    expect(getSurveyImportIssueSummary([issue("logic_imported", "info")], t)).toEqual([
      'logic_to_check {"count":1}',
    ]);
    expect(getSurveyImportIssueSummary([], t)).toEqual([]);
  });
});

describe("getSurveyImportIssueLine", () => {
  test("fills in the AI's rule and names the Qualtrics question", () => {
    const line = getSurveyImportIssueLine(
      {
        code: "logic_not_imported",
        severity: "warning",
        questionTag: "Q12",
        params: { description: 'Skip to Q7 if Q3 is "No"' },
      },
      t
    );

    expect(line).toBe('Q12: logic_not_imported {"description":"Skip to Q7 if Q3 is \\"No\\""}');
  });

  test.each([
    ["column_missing", 'sheet_language_skipped_column_missing {"code":"de"}'],
    ["not_in_survey", 'sheet_language_skipped_not_in_survey {"code":"de"}'],
    ["duplicate", 'sheet_language_skipped_duplicate {"code":"de"}'],
  ])("says why a sheet's language column was left out: %s", (cause, line) => {
    expect(
      getSurveyImportIssueLine(
        { code: "sheet_language_skipped", severity: "warning", params: { code: "de", cause } },
        t
      )
    ).toBe(line);
  });

  test("names every header of a language more than one column names", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "sheet_language_skipped",
          severity: "warning",
          params: { code: "de", cause: "ambiguous", headers: "Comments (de) · German (de)" },
        },
        t
      )
    ).toBe('sheet_language_skipped_ambiguous {"code":"de","headers":"Comments (de) · German (de)"}');
  });

  test("passes both names of a renamed field", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "field_renamed", severity: "info", params: { from: "Customer ID", to: "customer_id" } },
        t
      )
    ).toBe('field_renamed {"from":"Customer ID","to":"customer_id"}');
  });

  test.each([
    [{ cause: "unsupported_type", qualtricsType: "CS" }, 'unsupported_type {"type":"constant_sum"}'],
    [{ cause: "unsupported_type", qualtricsType: "NewType" }, 'unsupported_type {"type":"NewType"}'],
    [{ cause: "ai_skipped", description: "Too many options" }, "Too many options"],
    [{ cause: "ai_skipped" }, "ai_skipped"],
    [{ cause: "ai_budget" }, "ai_budget"],
    [{ cause: "ai_timeout" }, "ai_timeout"],
    [{ cause: "draft_too_large" }, "draft_too_large"],
    [{ cause: "plan_invalid" }, "plan_invalid"],
    [{ cause: "not_in_flow" }, "not_in_flow"],
    [{ cause: "invalid_id" }, "invalid_id"],
    [{ cause: "validation_failed" }, "validation_failed"],
    [{ cause: "cells_taken" }, "cells_taken"],
    [{ cause: "something_new" }, "unknown"],
  ])("says why a question was skipped: %j", (params, reason) => {
    const issue = { code: "question_skipped", severity: "warning", params } as const;
    expect(getSkippedQuestionReason(issue, t)).toBe(reason);
    expect(getSurveyImportIssueLine(issue, t)).toBe(skippedLine(reason));
  });

  test.each([
    [{ code: "de" }, 'language_skipped {"code":"de"}'],
    [
      { code: "fr", cause: "draft_too_large", order: "last_declared_first" },
      'language_skipped_too_large {"code":"fr"}',
    ],
    [
      { code: "de_DE", cause: "duplicate_language", language: "de-DE" },
      'language_skipped_duplicate {"code":"de_DE","language":"de-DE"}',
    ],
    [{ code: "xx", fallback: "en-US" }, 'language_skipped_default {"code":"xx","fallback":"en-US"}'],
    [{}, "language_skipped_unnamed"],
  ])("names the language left out: %j", (params, expected) => {
    expect(getSurveyImportIssueLine({ code: "language_skipped", severity: "warning", params }, t)).toBe(
      expected
    );
  });

  test("passes the count and language of texts missing in a language", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "translation_missing", severity: "info", params: { language: "de-DE", count: 12 } },
        t
      )
    ).toBe('translation_missing {"count":12,"language":"de-DE"}');
  });

  test("names the options left out, and a slider's old and new size", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "options_left_out",
          severity: "warning",
          questionTag: "Q1",
          params: { count: 2, options: "N/A, N/A" },
        },
        t
      )
    ).toBe('Q1: options_left_out {"count":2,"options":"N/A, N/A"}');
    expect(
      getSurveyImportIssueLine(
        { code: "scale_changed", severity: "warning", questionTag: "Q7", params: { from: 8, to: 10 } },
        t
      )
    ).toBe('Q7: scale_changed {"from":"8","to":"10"}');
  });

  test("says a logic rule was not imported even without its description", () => {
    expect(
      getSurveyImportIssueLine({ code: "logic_not_imported", severity: "warning", questionTag: "Q4" }, t)
    ).toBe("Q4: logic_not_imported_no_description");
  });

  test("flags each imported logic rule for checking, and names a cell imported whole and the sheets skipped", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "logic_imported",
          severity: "warning",
          questionTag: "10",
          params: { description: "Skip to 18" },
        },
        t
      )
    ).toBe('10: logic_imported {"description":"Skip to 18"}');
    expect(
      getSurveyImportIssueLine({ code: "logic_imported", severity: "warning", questionTag: "10" }, t)
    ).toBe("10: logic_imported_no_description");
    expect(
      getSurveyImportIssueLine(
        { code: "text_not_split", severity: "warning", questionTag: "01", params: { cell: "C3" } },
        t
      )
    ).toBe('01: text_not_split {"cell":"C3"}');
    expect(
      getSurveyImportIssueLine(
        { code: "consent_label_from_headline", severity: "warning", questionTag: "terms" },
        t
      )
    ).toBe("terms: consent_label_from_headline");
    expect(
      getSurveyImportIssueLine(
        { code: "sheets_skipped", severity: "info", params: { sheets: "Notes, Archive", count: 2 } },
        t
      )
    ).toBe('sheets_skipped {"sheets":"Notes, Archive"}');
  });

  test("names a question a Word table became a matrix of, and counts the images left out", () => {
    expect(
      getSurveyImportIssueLine({ code: "table_as_matrix", severity: "warning", questionTag: "Q4" }, t)
    ).toBe("Q4: table_as_matrix");
    expect(
      getSurveyImportIssueLine({ code: "images_not_imported", severity: "warning", params: { count: 3 } }, t)
    ).toBe('images_not_imported {"count":3}');
  });

  test("says which encoding a text file was read as", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "file_encoding", severity: "info", params: { encoding: "windows-1252" } },
        t
      )
    ).toBe('file_encoding {"encoding":"windows_1252"}');
    expect(
      getSurveyImportIssueLine(
        { code: "file_encoding", severity: "info", params: { encoding: "utf-16le" } },
        t
      )
    ).toBe('file_encoding {"encoding":"utf_16"}');
  });

  test("names the languages whose ending shows a stand-in", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "ending_not_translated",
          severity: "warning",
          params: { subject: "ending", languages: "de-DE, nb-NO" },
        },
        t
      )
    ).toBe('ending: ending_not_translated {"languages":"de-DE, nb-NO"}');
  });

  test("names the end message for the default ending it added", () => {
    expect(
      getSurveyImportIssueLine({ code: "ending_added", severity: "info", params: { subject: "ending" } }, t)
    ).toBe("ending: ending_added");
  });

  test("names the end message for a piped text removed from it", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "piped_text_removed", severity: "warning", params: { count: 2, subject: "ending" } },
        t
      )
    ).toBe('ending: piped_text_removed {"count":2}');
  });

  test("names the block for a page rule with no imported question", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "logic_not_imported",
          severity: "warning",
          params: { block: "Screening", description: "Branch to the end" },
        },
        t
      )
    ).toBe('Screening: logic_not_imported {"description":"Branch to the end"}');
  });

  test("says why a sheet's edit was left out: a text cut on export, or one recalling too many answers", () => {
    const line = (cause: string) =>
      getSurveyImportIssueLine(
        { code: "sheet_text_not_imported", severity: "warning", params: { row: 7, language: "de", cause } },
        t
      );

    expect(line("cut_on_export")).toBe('sheet_text_not_imported {"row":"7","language":"de"}');
    expect(
      getSurveyImportIssueLine(
        {
          code: "sheet_text_not_imported",
          severity: "warning",
          params: { row: 7, language: "de", cause: "too_many_recalls", max: 64 },
        },
        t
      )
    ).toBe('sheet_text_not_imported_recalls {"row":"7","language":"de","max":"64"}');
    expect(line("ambiguous_recalls")).toBe(
      'sheet_text_not_imported_ambiguous_recalls {"row":"7","language":"de"}'
    );
  });

  test("still renders a line for a code this client does not know yet", () => {
    const unknownIssue = {
      code: "something_new",
      severity: "info",
    } as unknown as TSurveyImportReport["issues"][number];

    expect(getSurveyImportIssueLine(unknownIssue, t)).toBe("unknown");
  });
});

import { describe, expect, test } from "vitest";
import type { TSurveyImportReport } from "@/modules/survey/import/types";
import { getSurveyImportFileExtensions } from "./import-file";
import {
  formatSurveyImportReport,
  getSurveyImportFacts,
  getSurveyImportIssueLine,
  getSurveyImportIssueSummary,
  getSurveyImportReportFileName,
  getSwitchedOffLanguages,
  getUnreadLineCount,
  hasSurveyImportWarnings,
  sortSurveyImportIssues,
} from "./import-report";
import { getSkippedQuestionItem, getSkippedQuestionReason } from "./skipped-questions";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key.split(".").pop()} ${JSON.stringify(options)}` : (key.split(".").pop() ?? key);

const report = (issues: TSurveyImportReport["issues"]): TSurveyImportReport => ({
  source: { kind: "qsf", fileName: "Customer survey.qsf" },
  summary: {
    blocks: 2,
    questions: 12,
    languages: ["en-US", "de-DE"],
    logicRules: 3,
    importedLogicRules: 0,
    hiddenFields: 1,
  },
  issues,
});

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

describe("code_not_kept (ENG-8078)", () => {
  const line = (params: Record<string, string>) =>
    getSurveyImportIssueLine(
      { code: "code_not_kept", severity: "warning", questionTag: "1. Age", params },
      t
    );

  test("names the label and the code the question got, by why it was not kept", () => {
    expect(line({ label: "1. Age", code: "q9", cause: "invalid" })).toBe(
      '1. Age: code_not_kept_invalid {"label":"1. Age","code":"q9"}'
    );
    expect(line({ label: "Q1", code: "q9", cause: "taken" })).toBe(
      '1. Age: code_not_kept_taken {"label":"Q1","code":"q9"}'
    );
    expect(line({ label: "Q1", code: "q9", cause: "reset" })).toBe(
      '1. Age: code_not_kept_reset {"label":"Q1","code":"q9"}'
    );
  });

  test("names the option codes and the codes they got, after the label when both were not kept", () => {
    expect(line({ values: "-99", codes: "6" })).toBe(
      '1. Age: answer_code_not_kept {"values":"-99","codes":"6"}'
    );
    expect(line({ label: "1. Age", code: "q9", cause: "invalid", values: "-99", codes: "6" })).toBe(
      '1. Age: code_not_kept_invalid {"label":"1. Age","code":"q9"} answer_code_not_kept {"values":"-99","codes":"6"}'
    );
  });

  test("names several option codes in the plural, counted by the codes they got", () => {
    expect(line({ values: "-99, 1,5", codes: "100, 101" })).toBe(
      '1. Age: answer_codes_not_kept {"values":"-99, 1,5","codes":"100, 101"}'
    );
  });

  test("counts the labels when several were folded into one line", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "code_not_kept",
          severity: "warning",
          params: { cause: "invalid", count: 12, label: "01", code: "q1" },
        },
        t
      )
    ).toBe('code_not_kept_invalid_many {"count":12,"label":"01","code":"q1"}');
  });

  test("reads as an unknown line when it names nothing", () => {
    expect(line({})).toBe("1. Age: unknown");
  });
});

describe("every report code", () => {
  test.each([
    "image_dropped",
    "script_dropped",
    "formatting_dropped",
    "headline_fallback",
    "external_url_removed",
    "choice_label_renamed",
    "choice_dropped",
    "text_too_long",
    "markup_escaped",
    "matrix_single_answer",
    "custom_css_removed",
    "targeting_removed",
    "content_only",
  ] as const)("%s has a line of its own", (code) => {
    expect(getSurveyImportIssueLine({ code, severity: "info" }, t)).toBe(code);
  });

  test.each(["field_dropped", "piped_text_removed"] as const)("%s passes its count", (code) => {
    expect(getSurveyImportIssueLine({ code, severity: "warning", params: { count: 3 } }, t)).toBe(
      `${code} {"count":3}`
    );
  });

  test("names a dropped key by its path in the file, and counts the ones past the first fifty", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "unknown_key_dropped", severity: "warning", params: { field: "survey.theme" } },
        t
      )
    ).toBe('unknown_key_dropped {"field":"survey.theme"}');
    expect(
      getSurveyImportIssueLine({ code: "unknown_key_dropped", severity: "warning", params: { count: 7 } }, t)
    ).toBe('unknown_keys_dropped {"count":7}');
  });

  test("names the action or attribute an import creates, and counts the filters it removes", () => {
    expect(
      getSurveyImportIssueLine(
        { code: "action_class_created", severity: "info", params: { name: "Checkout" } },
        t
      )
    ).toBe('action_class_created {"name":"Checkout"}');
    expect(
      getSurveyImportIssueLine(
        { code: "attribute_key_created", severity: "info", params: { key: "plan" } },
        t
      )
    ).toBe('attribute_key_created {"key":"plan"}');
    expect(
      getSurveyImportIssueLine(
        { code: "targeting_filter_removed", severity: "warning", params: { count: 2 } },
        t
      )
    ).toBe('targeting_filter_removed {"count":2}');
  });

  test("names what an Update removes under the question it is about", () => {
    expect(
      getSurveyImportIssueLine(
        {
          code: "question_removed",
          severity: "warning",
          questionTag: "feedback",
          params: { headline: "Anything else?" },
        },
        t
      )
    ).toBe('feedback: question_removed {"headline":"Anything else?"}');
    expect(
      getSurveyImportIssueLine(
        { code: "question_removed", severity: "warning", questionTag: "feedback", params: { headline: "" } },
        t
      )
    ).toBe("feedback: question_removed_no_headline");
    expect(
      getSurveyImportIssueLine(
        { code: "option_removed", severity: "warning", questionTag: "color", params: { option: "Green" } },
        t
      )
    ).toBe('color: option_removed {"option":"Green"}');
  });

  test("names every Qualtrics type the import skips, each differently", () => {
    const types = ["CS", "SBS", "HeatMap", "HotSpot", "DD", "PGR", "Highlight", "Draw", "GAP"];
    const lines = [...types, "Timing", "Meta", "Captcha"].map((qualtricsType) =>
      getSurveyImportIssueLine(
        {
          code: "question_skipped",
          severity: "warning",
          params: { cause: "unsupported_type", qualtricsType },
        },
        t
      )
    );

    expect(new Set(lines).size).toBe(lines.length);
    for (const line of lines)
      expect(line).toMatch(
        /^question_skipped_reason \{"reason":"unsupported_type \{\\"type\\":\\"[a-z_]+\\"\}"\}$/
      );
  });
});

describe("getSwitchedOffLanguages", () => {
  test("names each language with missing texts once, in the report's order", () => {
    expect(
      getSwitchedOffLanguages(
        report([
          { code: "translation_missing", severity: "warning", params: { language: "zh-Hant-TW", count: 7 } },
          { code: "image_dropped", severity: "warning", questionTag: "Q1" },
          { code: "translation_missing", severity: "warning", params: { language: "zh-Hans-CN", count: 1 } },
        ])
      )
    ).toEqual(["zh-Hant-TW", "zh-Hans-CN"]);
    expect(getSwitchedOffLanguages(report([]))).toEqual([]);
  });
});

describe("getUnreadLineCount", () => {
  test("is what raises the review's alert, and 0 when every line was read", () => {
    expect(
      getUnreadLineCount(
        report([
          { code: "image_dropped", severity: "warning", questionTag: "Q1" },
          { code: "lines_unread", severity: "warning", params: { count: 33 } },
        ])
      )
    ).toBe(33);
    expect(getUnreadLineCount(report([]))).toBe(0);
  });

  test("its report line counts the lines", () => {
    expect(
      getSurveyImportIssueLine({ code: "lines_unread", severity: "warning", params: { count: 33 } }, t)
    ).toBe('lines_unread {"count":33}');
  });
});

describe("hasSurveyImportWarnings", () => {
  test("is what opens the report by itself", () => {
    expect(hasSurveyImportWarnings(report([{ code: "image_dropped", severity: "warning" }]))).toBe(true);
    expect(hasSurveyImportWarnings(report([{ code: "field_renamed", severity: "info" }]))).toBe(false);
  });
});

describe("getSurveyImportFacts", () => {
  test("lists questions, blocks, languages, Embedded Data fields and the logic left out", () => {
    expect(getSurveyImportFacts(report([]).summary, t)).toEqual([
      'questions {"count":12}',
      'blocks {"count":2}',
      "en-US, de-DE",
      'passed_in_fields {"count":1}',
      'logic_not_imported {"count":3}',
    ]);
  });

  test("counts the logic rules imported, to check, before the ones left out", () => {
    const summary = { ...report([]).summary, importedLogicRules: 5 };

    expect(getSurveyImportFacts(summary, t).slice(-2)).toEqual([
      'logic_to_check {"count":5}',
      'logic_not_imported {"count":3}',
    ]);
  });

  test("leaves out Embedded Data fields and logic when there are none", () => {
    const summary = {
      blocks: 1,
      questions: 1,
      languages: [],
      logicRules: 0,
      importedLogicRules: 0,
      hiddenFields: 0,
    };

    expect(getSurveyImportFacts(summary, t)).toEqual(['questions {"count":1}', 'blocks {"count":1}']);
  });
});

describe("sortSurveyImportIssues", () => {
  test("puts warnings before notes, keeping the server's order inside each", () => {
    const sorted = sortSurveyImportIssues([
      { code: "field_renamed", severity: "info", params: { from: "a b", to: "a_b" } },
      { code: "image_dropped", severity: "warning", questionTag: "Q2" },
      { code: "markup_escaped", severity: "info", questionTag: "Q3" },
      { code: "script_dropped", severity: "warning", questionTag: "Q4" },
    ]);

    expect(sorted.map((issue) => issue.code)).toEqual([
      "image_dropped",
      "script_dropped",
      "field_renamed",
      "markup_escaped",
    ]);
  });
});

describe("formatSurveyImportReport", () => {
  test("puts warnings before notes, each with its severity", () => {
    const text = formatSurveyImportReport(
      report([
        { code: "field_renamed", severity: "info", params: { from: "a b", to: "a_b" } },
        { code: "image_dropped", severity: "warning", questionTag: "Q2" },
      ]),
      t
    );

    expect(text.split("\n")).toEqual([
      'text_title {"fileName":"Customer survey.qsf"}',
      'questions {"count":12} · blocks {"count":2} · en-US, de-DE · passed_in_fields {"count":1} · logic_not_imported {"count":3}',
      "",
      "- warning: Q2: image_dropped",
      '- note: field_renamed {"from":"a b","to":"a_b"}',
      "",
    ]);
  });

  test("says so when nothing was left out", () => {
    expect(formatSurveyImportReport(report([]), t)).toContain("\nempty\n");
  });
});

describe("getSurveyImportReportFileName", () => {
  test.each([
    ["Customer survey.qsf", "Customer survey-import-report.txt"],
    ["export.QSF", "export-import-report.txt"],
    [".qsf", "survey-import-report.txt"],
    ["Onboarding NPS.formbricks.json", "Onboarding NPS-import-report.txt"],
    ["edited.json", "edited-import-report.txt"],
    ["Visitor Survey.xlsx", "Visitor Survey-import-report.txt"],
    ["list.CSV", "list-import-report.txt"],
    ["Questionnaire v2.DOCX", "Questionnaire v2-import-report.txt"],
    ["coffee.md", "coffee-import-report.txt"],
    ["notes.v2.md", "notes.v2-import-report.txt"],
    ["no-extension", "no-extension-import-report.txt"],
  ])("names %s's report %s", (fileName, expected) => {
    expect(getSurveyImportReportFileName(fileName)).toBe(expected);
  });

  // ENG-7071: `.md` was accepted by the drop zone and missing from a second list here.
  test.each(getSurveyImportFileExtensions(true))(
    "strips %s, as every extension the drop zone accepts",
    (extension) => {
      expect(getSurveyImportReportFileName(`survey${extension}`)).toBe("survey-import-report.txt");
    }
  );
});

// ENG-7429: the editor lists each skipped question by the file's own label, its text and a plain reason.
describe("getSkippedQuestionItem", () => {
  const skipped = { code: "question_skipped", severity: "warning", params: { cause: "ai_skipped" } } as const;

  test("names a document's question by its label, with its place, text and reason apart", () => {
    expect(
      getSkippedQuestionItem(
        {
          ...skipped,
          questionTag: "B4",
          place: { kind: "paragraph", paragraph: 7 },
          questionText: "Click on the shelf",
        },
        t
      )
    ).toEqual({
      label: "B4",
      place: 'place_paragraph {"paragraph":7}',
      text: "Click on the shelf",
      reason: "ai_skipped",
    });
  });

  test("falls back to the place when the file gives the question no label", () => {
    expect(getSkippedQuestionItem({ ...skipped, place: { kind: "row", row: 5 } }, t)).toEqual({
      label: 'place_row {"row":5}',
      reason: "ai_skipped",
    });
  });

  test("keeps a Qualtrics tag, and an unnamed question has a reason alone", () => {
    expect(getSkippedQuestionItem({ ...skipped, questionTag: "Q12" }, t)).toEqual({
      label: "Q12",
      reason: "ai_skipped",
    });
    expect(getSkippedQuestionItem(skipped, t)).toEqual({ reason: "ai_skipped" });
  });
});

import { describe, expect, test } from "vitest";
import type { TSurveyImportReport } from "@/modules/survey/import/types";
import { getSurveyImportFileExtensions } from "./import-file";
import {
  formatSurveyImportReport,
  getSurveyImportFacts,
  getSurveyImportIssueLine,
  getSurveyImportReportFileName,
  getSwitchedOffLanguages,
  getUnreadLineCount,
  hasSurveyImportWarnings,
  sortSurveyImportIssues,
} from "./import-report";
import { getSkippedQuestionItem } from "./skipped-questions";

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
  test("keeps the report suffix within 255 bytes without splitting a Unicode character", () => {
    expect(getSurveyImportReportFileName(`${"a".repeat(251)}.qsf`)).toBe(
      `${"a".repeat(237)}-import-report.txt`
    );
    expect(getSurveyImportReportFileName(`${"🌐".repeat(120)}.qsf`)).toBe(
      `${"🌐".repeat(59)}-import-report.txt`
    );
  });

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

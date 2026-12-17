/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  SURVEY_IMPORT_MAX_NOTE_CHARS,
  SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS,
  SURVEY_IMPORT_REMEMBERED_SURVEYS,
  SURVEY_IMPORT_REMEMBERED_TEXT_CHARS,
} from "@/modules/survey/import/limits";
import type { TSurveyImportIssue, TSurveyImportReport } from "@/modules/survey/import/types";
import {
  SKIPPED_QUESTIONS_STORAGE_KEY,
  forgetSkippedQuestions,
  getStoredSkippedQuestions,
  readSkippedQuestionsSnapshot,
  rememberSkippedQuestions,
  subscribeToSkippedQuestions,
  toSkippedQuestionIssue,
} from "./skipped-questions-store";

const skipped = (questionTag: string, questionText: string): TSurveyImportIssue => ({
  code: "question_skipped",
  severity: "warning",
  questionTag,
  place: { kind: "paragraph", paragraph: 5 },
  questionText,
  params: { cause: "ai_skipped" },
});

const report = (issues: TSurveyImportIssue[], fileName = "store-visit.docx"): TSurveyImportReport => ({
  source: { kind: "docx", fileName },
  summary: {
    blocks: 1,
    questions: 1,
    languages: ["en-US"],
    logicRules: 0,
    importedLogicRules: 0,
    hiddenFields: 0,
  },
  issues,
});

const stored = (surveyId: string) => getStoredSkippedQuestions(readSkippedQuestionsSnapshot(), surveyId);

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("the skipped questions kept for the editor (ENG-7429)", () => {
  test("keeps an import's skipped questions for the survey it saved, and nothing else of the report", () => {
    rememberSkippedQuestions(
      "survey_1",
      report([
        skipped("Q4", "Please draw the route"),
        { code: "ending_added", severity: "info", params: { subject: "ending" } },
        skipped("B4", "Click on the shelf"),
      ])
    );

    const list = stored("survey_1");
    expect(list).toMatchObject({ fileName: "store-visit.docx", count: 2 });
    expect(list?.questions.map(toSkippedQuestionIssue)).toEqual([
      skipped("Q4", "Please draw the route"),
      skipped("B4", "Click on the shelf"),
    ]);
    expect(stored("survey_2")).toBeNull();
  });

  test("an import that skipped nothing keeps no list, and clears an earlier one for the survey", () => {
    rememberSkippedQuestions("survey_1", report([skipped("Q4", "Draw")]));
    rememberSkippedQuestions("survey_1", report([]));

    expect(stored("survey_1")).toBeNull();
    expect(window.localStorage.getItem(SKIPPED_QUESTIONS_STORAGE_KEY)).toBeNull();
  });

  test("dismissing a survey's list leaves the others", () => {
    rememberSkippedQuestions("survey_1", report([skipped("Q4", "Draw")]));
    rememberSkippedQuestions("survey_2", report([skipped("Q9", "Rank")]));

    forgetSkippedQuestions("survey_1");

    expect(stored("survey_1")).toBeNull();
    expect(stored("survey_2")?.count).toBe(1);
  });

  test("keeps at most the newest surveys, and the first questions of a long list with their count", () => {
    for (let index = 0; index <= SURVEY_IMPORT_REMEMBERED_SURVEYS; index += 1) {
      rememberSkippedQuestions(`survey_${index}`, report([skipped("Q1", "Text")]));
    }
    expect(stored("survey_0")).toBeNull();
    expect(stored(`survey_${SURVEY_IMPORT_REMEMBERED_SURVEYS}`)).not.toBeNull();

    const many = Array.from({ length: SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS + 5 }, (_, index) =>
      skipped(`Q${index}`, "Text")
    );
    rememberSkippedQuestions("long", report(many));
    expect(stored("long")?.count).toBe(SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS + 5);
    expect(stored("long")?.questions).toHaveLength(SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS);
  });

  test("cuts a long text to what the list keeps rather than dropping the list, and keeps only the reason's params", () => {
    const long = "x".repeat(SURVEY_IMPORT_REMEMBERED_TEXT_CHARS + 10);
    rememberSkippedQuestions(
      "survey_1",
      report(
        [
          {
            code: "question_skipped",
            severity: "warning",
            questionTag: long,
            questionText: long,
            // A kind of place a newer server may send: left out, the question kept.
            place: { kind: "slide", slide: 3 } as unknown as TSurveyImportIssue["place"],
            params: {
              cause: "ai_skipped",
              description: "d".repeat(SURVEY_IMPORT_MAX_NOTE_CHARS + 10),
              internal: "dropped",
            },
          },
        ],
        long
      )
    );

    const list = stored("survey_1");
    expect(list?.fileName).toHaveLength(SURVEY_IMPORT_REMEMBERED_TEXT_CHARS);
    expect(list?.questions).toEqual([
      {
        questionTag: "x".repeat(SURVEY_IMPORT_REMEMBERED_TEXT_CHARS),
        questionText: "x".repeat(SURVEY_IMPORT_REMEMBERED_TEXT_CHARS),
        params: { cause: "ai_skipped", description: "d".repeat(SURVEY_IMPORT_MAX_NOTE_CHARS) },
      },
    ]);
  });

  test.each([
    ["text that is no JSON", "{not json"],
    ["a shape it does not know", JSON.stringify({ surveys: [{ surveyId: "survey_1" }] })],
    ["a prototype key", JSON.stringify({ surveys: [], __proto__: { polluted: true } })],
  ])("reads %s as no list", (_name, value) => {
    window.localStorage.setItem(SKIPPED_QUESTIONS_STORAGE_KEY, value);
    expect(stored("survey_1")).toBeNull();
  });

  test("storage the browser refuses reads as no list and writes nothing, without an error", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(() => rememberSkippedQuestions("survey_1", report([skipped("Q4", "Draw")]))).not.toThrow();
    expect(readSkippedQuestionsSnapshot()).toBeNull();
  });

  test("a list on this page hears a change made here and one from another tab", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeToSkippedQuestions(onChange);

    rememberSkippedQuestions("survey_1", report([skipped("Q4", "Draw")]));
    window.dispatchEvent(new StorageEvent("storage", { key: SKIPPED_QUESTIONS_STORAGE_KEY }));
    // Another tab cleared all of storage.
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    window.dispatchEvent(new StorageEvent("storage", { key: "another-key" }));
    unsubscribe();
    forgetSkippedQuestions("survey_1");

    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

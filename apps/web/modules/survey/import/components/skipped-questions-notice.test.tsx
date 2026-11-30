import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { rememberSkippedQuestions } from "@/modules/survey/import/lib/skipped-questions-store";
import type { TSurveyImportIssue, TSurveyImportReport } from "@/modules/survey/import/types";
import { SkippedQuestionsNotice } from "./skipped-questions-notice";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key.split(".").pop()} ${JSON.stringify(options)}` : (key.split(".").pop() ?? key),
  }),
}));

const skipped = (
  questionTag: string,
  paragraph: number,
  questionText: string,
  cause: string
): TSurveyImportIssue => ({
  code: "question_skipped",
  severity: "warning",
  questionTag,
  place: { kind: "paragraph", paragraph },
  questionText,
  params: { cause },
});

const report = (issues: TSurveyImportIssue[]): TSurveyImportReport => ({
  source: { kind: "docx", fileName: "store-visit.docx" },
  summary: {
    blocks: 5,
    questions: 5,
    languages: ["en-US"],
    logicRules: 0,
    importedLogicRules: 0,
    hiddenFields: 0,
  },
  issues,
});

describe("SkippedQuestionsNotice (ENG-7429)", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  test("lists each skipped question by its label, its text and a plain reason, until dismissed", () => {
    rememberSkippedQuestions(
      "survey_1",
      report([
        skipped("Q4", 5, "Please draw the route", "ai_skipped"),
        skipped("B4", 7, "Click on the shelf", "ai_skipped"),
        skipped("Q7", 8, "Pick the picture", "plan_invalid"),
      ])
    );
    render(<SkippedQuestionsNotice surveyId="survey_1" />);

    const notice = screen.getByTestId("import-skipped-questions");
    expect(within(notice).getByText(/^title /)).toHaveTextContent(
      'title {"count":3,"fileName":"store-visit.docx"}'
    );
    const rows = within(notice).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      'Q4subject_text {"text":"Please draw the route"}place_paragraph {"paragraph":5}ai_skipped',
      'B4subject_text {"text":"Click on the shelf"}place_paragraph {"paragraph":7}ai_skipped',
      'Q7subject_text {"text":"Pick the picture"}place_paragraph {"paragraph":8}plan_invalid',
    ]);

    act(() => {
      fireEvent.click(within(notice).getByRole("button", { name: "dismiss" }));
    });
    expect(screen.queryByTestId("import-skipped-questions")).toBeNull();
  });

  test("shows nothing for a survey whose import skipped nothing, or another survey's list", () => {
    rememberSkippedQuestions("survey_1", report([]));
    rememberSkippedQuestions("survey_2", report([skipped("Q4", 5, "Draw", "ai_skipped")]));

    render(<SkippedQuestionsNotice surveyId="survey_1" />);

    expect(screen.queryByTestId("import-skipped-questions")).toBeNull();
  });

  test("renders a file's text as text, never as markup", () => {
    rememberSkippedQuestions(
      "survey_1",
      report([skipped('<img src=x onerror="alert(1)">', 5, "<b>bold</b>", "ai_skipped")])
    );

    const { container } = render(<SkippedQuestionsNotice surveyId="survey_1" />);

    expect(container.querySelector("img, b")).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
  });
});

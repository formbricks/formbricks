import type { TSurveyImportIssue, TSurveyImportIssuePlace } from "@/modules/survey/import/types";

/**
 * How the import names and explains a skipped question (ENG-7429): the reason the report's line gives and
 * the editor's list shows, and the parts that list names the question by. Apart from `import-report.ts`,
 * which builds the report's lines from these.
 */

export type TTranslate = (key: string, options?: Record<string, unknown>) => string;

export const param = (issue: TSurveyImportIssue, name: string): string => String(issue.params?.[name] ?? "");

/** Qualtrics' own name for a question type the import cannot bring over; an unknown code as sent. */
const getQualtricsTypeName = (type: string, t: TTranslate): string => {
  switch (type) {
    case "CS":
      return t("workspace.surveys.import.qualtrics_types.constant_sum");
    case "SBS":
      return t("workspace.surveys.import.qualtrics_types.side_by_side");
    case "HeatMap":
      return t("workspace.surveys.import.qualtrics_types.heat_map");
    case "HotSpot":
      return t("workspace.surveys.import.qualtrics_types.hot_spot");
    case "DD":
      return t("workspace.surveys.import.qualtrics_types.drill_down");
    case "PGR":
      return t("workspace.surveys.import.qualtrics_types.pick_group_rank");
    case "Highlight":
      return t("workspace.surveys.import.qualtrics_types.highlight");
    case "Draw":
      return t("workspace.surveys.import.qualtrics_types.drawing");
    case "GAP":
      return t("workspace.surveys.import.qualtrics_types.gap_analysis");
    case "Timing":
      return t("workspace.surveys.import.qualtrics_types.timing");
    case "Meta":
      return t("workspace.surveys.import.qualtrics_types.meta_info");
    case "Captcha":
      return t("workspace.surveys.import.qualtrics_types.captcha");
    default:
      return type;
  }
};

/**
 * Why a question was left out, from the server's `params.cause`, as a sentence of its own: the report's
 * line leads with "Question skipped.", the editor's list of skipped questions shows it alone (ENG-7429).
 * Never an internal id or type name: a Qualtrics type reads as Qualtrics' own name for it.
 */
export const getSkippedQuestionReason = (issue: TSurveyImportIssue, t: TTranslate): string => {
  switch (param(issue, "cause")) {
    case "unsupported_type":
      return t("workspace.surveys.import.skipped_reasons.unsupported_type", {
        type: getQualtricsTypeName(param(issue, "qualtricsType"), t),
      });
    case "ai_skipped":
      // A Qualtrics import passes on the AI's own reason, plain text; a document import never does.
      return param(issue, "description") || t("workspace.surveys.import.skipped_reasons.ai_skipped");
    case "plan_invalid":
      return t("workspace.surveys.import.skipped_reasons.plan_invalid");
    case "ai_budget":
      return t("workspace.surveys.import.skipped_reasons.ai_budget");
    case "ai_timeout":
      return t("workspace.surveys.import.skipped_reasons.ai_timeout");
    case "draft_too_large":
      return t("workspace.surveys.import.skipped_reasons.draft_too_large");
    case "not_in_flow":
      return t("workspace.surveys.import.skipped_reasons.not_in_flow");
    case "invalid_id":
      return t("workspace.surveys.import.skipped_reasons.invalid_id");
    case "validation_failed":
      return t("workspace.surveys.import.skipped_reasons.validation_failed");
    case "cells_taken":
      return t("workspace.surveys.import.skipped_reasons.cells_taken");
    default:
      return t("workspace.surveys.import.skipped_reasons.unknown");
  }
};

/** Where a document's question starts: "Row 5", "Paragraph 12", "Table 1, row 2". */
export const getPlaceText = (place: TSurveyImportIssuePlace, t: TTranslate): string => {
  switch (place.kind) {
    case "row":
      return t("workspace.surveys.import.report.place_row", { row: place.row });
    case "paragraph":
      return t("workspace.surveys.import.report.place_paragraph", { paragraph: place.paragraph });
    case "table_row":
      return t("workspace.surveys.import.report.place_table_row", { table: place.table, row: place.row });
    default:
      // A server newer than this client can send a kind it does not know.
      return "";
  }
};

/** One skipped question as the editor lists it: what the file calls it, where, what it says, and why. */
export interface TSkippedQuestionItem {
  /** The file's own number or label for it (`Q12`, `B4`), else where it starts ("Paragraph 12"). */
  label?: string;
  /** Where it starts, when the label is the file's own. */
  place?: string;
  /** The start of its text in the file. */
  text?: string;
  reason: string;
}

/**
 * A `question_skipped` line taken apart for the editor's list (ENG-7429). Everything but the reason is
 * text from the file: render it as plain text.
 */
export const getSkippedQuestionItem = (issue: TSurveyImportIssue, t: TTranslate): TSkippedQuestionItem => {
  const place = issue.place ? getPlaceText(issue.place, t) || undefined : undefined;
  return {
    ...(issue.questionTag || place ? { label: issue.questionTag ?? place } : {}),
    ...(issue.questionTag && place ? { place } : {}),
    ...(issue.questionText ? { text: issue.questionText } : {}),
    reason: getSkippedQuestionReason(issue, t),
  };
};

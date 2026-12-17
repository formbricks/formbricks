import type { TSurveyImportIssue, TSurveyImportIssuePlace } from "@/modules/survey/import/types";

/** What the report's helpers translate with: `t` from `react-i18next`. */
export type TTranslate = (key: string, options?: Record<string, unknown>) => string;

/** A line's param as text, or empty when it has none. */
export const param = (issue: TSurveyImportIssue, name: string): string => String(issue.params?.[name] ?? "");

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

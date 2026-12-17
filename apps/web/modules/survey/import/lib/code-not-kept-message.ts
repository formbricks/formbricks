import { type TTranslate, param } from "@/modules/survey/import/lib/report-text";
import type { TSurveyImportIssue } from "@/modules/survey/import/types";

const count = (issue: TSurveyImportIssue): number => Number(issue.params?.count ?? 0);

const getLabelMessage = (cause: string, values: { label: string; code: string }, t: TTranslate): string => {
  switch (cause) {
    case "taken":
      return t("workspace.surveys.import.issues.code_not_kept_taken", values);
    case "reset":
      return t("workspace.surveys.import.issues.code_not_kept_reset", values);
    default:
      return t("workspace.surveys.import.issues.code_not_kept_invalid", values);
  }
};

/** A question's file label and option codes that did not become its codes, and the codes they got. */
export const getCodeNotKeptMessage = (issue: TSurveyImportIssue, t: TTranslate): string => {
  const parts: string[] = [];
  const label = param(issue, "label");
  if (issue.params?.count !== undefined) {
    parts.push(
      t("workspace.surveys.import.issues.code_not_kept_invalid_many", {
        count: count(issue),
        label,
        code: param(issue, "code"),
      })
    );
  } else if (label) {
    const values = { label, code: param(issue, "code") };
    parts.push(getLabelMessage(param(issue, "cause"), values, t));
  }
  const optionValues = param(issue, "values");
  if (optionValues) {
    const codes = param(issue, "codes");
    const values = { values: optionValues, codes };
    // Counted by the codes given: unlike the file's own values, they never hold a comma.
    parts.push(
      codes.includes(", ")
        ? t("workspace.surveys.import.issues.answer_codes_not_kept", values)
        : t("workspace.surveys.import.issues.answer_code_not_kept", values)
    );
  }
  return parts.length > 0 ? parts.join(" ") : t("workspace.surveys.import.issues.unknown");
};

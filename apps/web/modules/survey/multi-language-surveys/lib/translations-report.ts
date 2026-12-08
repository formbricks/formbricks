import type { TFunction } from "i18next";
import type { TTranslationsIssue } from "@/modules/survey/translations-excel/types";

const languageNotInWorkspaceLine = (
  params: TTranslationsIssue["params"],
  language: string,
  t: TFunction
): string => {
  const code = String(params?.code ?? language);
  switch (params?.reason) {
    case "create_failed":
      return t("workspace.surveys.translations.import.issues.language_create_failed", { code });
    case "unsupported":
      return t("workspace.surveys.translations.import.issues.language_not_supported", { code });
    default:
      return t("workspace.surveys.translations.import.issues.language_not_in_workspace", { code });
  }
};

/**
 * One report line for a translations preview (ENG-4009). Params can come from the file, so every line is
 * rendered as text by React; nothing here builds HTML.
 */
export const getTranslationsIssueLine = (issue: TTranslationsIssue, t: TFunction): string => {
  const params = issue.params ?? {};
  const row = issue.row === undefined ? "" : String(issue.row);
  const language = issue.language ?? String(params.code ?? "");

  switch (issue.code) {
    case "language_skipped": {
      const header = String(params.header ?? "");
      return params.reason === "survey_default"
        ? t("workspace.surveys.translations.import.issues.language_survey_default", { header })
        : t("workspace.surveys.translations.import.issues.language_skipped", { header });
    }
    case "language_empty":
      return t("workspace.surveys.translations.import.issues.language_empty", { code: language });
    case "language_not_applied":
      return t("workspace.surveys.translations.import.issues.language_not_applied", { code: language });
    case "locator_skipped": {
      const reason = String(params.reason ?? "invalid");
      if (reason === "missing") {
        return t("workspace.surveys.translations.import.issues.locator_missing", { row });
      }
      if (reason === "duplicate") {
        return t("workspace.surveys.translations.import.issues.locator_duplicate", { row });
      }
      if (reason === "unknown") {
        return t("workspace.surveys.translations.import.issues.locator_unknown", { row });
      }
      return t("workspace.surveys.translations.import.issues.locator_invalid", { row });
    }
    case "translation_locked":
      return t("workspace.surveys.translations.import.issues.translation_locked", {
        row,
        language,
      });
    case "recall_tokens_changed":
      return t("workspace.surveys.translations.import.issues.recall_tokens_changed", {
        row,
        language,
      });
    case "cell_truncated":
      return t("workspace.surveys.translations.import.issues.cell_truncated", { row, language });
    case "cell_too_long":
      return t("workspace.surveys.translations.import.issues.cell_too_long", { row, language });
    case "markup_escaped":
      return t("workspace.surveys.translations.import.issues.markup_escaped", { row, language });
    case "formatting_stripped":
      return t("workspace.surveys.translations.import.issues.formatting_stripped", {
        row,
        language,
      });
    case "script_stripped":
      return t("workspace.surveys.translations.import.issues.script_stripped", { row, language });
    case "link_stripped":
      return params.attribute === "href"
        ? t("workspace.surveys.translations.import.issues.link_unsafe_removed", {
            row,
            language,
          })
        : t("workspace.surveys.translations.import.issues.link_stripped", { row, language });
    case "duplicate_labels":
      return params.source
        ? t("workspace.surveys.translations.import.issues.duplicate_labels_source", {
            element: String(params.elementId ?? ""),
            language,
          })
        : t("workspace.surveys.translations.import.issues.duplicate_labels", {
            element: String(params.elementId ?? ""),
            language,
          });
    case "info_mismatch":
      return t("workspace.surveys.translations.import.issues.info_mismatch", {
        field: String(params.field ?? ""),
      });
    case "format_unsupported":
      return t("workspace.surveys.translations.import.issues.format_unsupported", {
        format: String(params.format ?? ""),
      });
    case "source_text_changed":
      return t("workspace.surveys.translations.import.issues.source_text_changed", { row });
    case "default_language_changed":
      return t("workspace.surveys.translations.import.issues.default_language_changed", {
        file: String(params.file ?? ""),
        survey: String(params.survey ?? ""),
      });
    case "language_added_to_survey":
      return t("workspace.surveys.translations.import.issues.language_added_to_survey", {
        code: String(params.code ?? language),
      });
    case "language_added_to_workspace":
      return t("workspace.surveys.translations.import.issues.language_added_to_workspace", {
        code: String(params.code ?? language),
      });
    case "language_not_in_workspace":
      return languageNotInWorkspaceLine(params, language, t);
    case "removed_language":
      return t("workspace.surveys.translations.import.issues.removed_language", {
        code: String(params.code ?? language),
      });
    default: {
      // A code this switch does not know is a compile error; the line keeps the runtime fallback.
      const unhandled: never = issue.code;
      return t("workspace.surveys.translations.import.issues.unknown", { code: unhandled });
    }
  }
};

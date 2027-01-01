import type { TFunction } from "i18next";
import { SURVEY_IMPORT_MAX_TEXT_CHARS, SURVEY_IMPORT_MAX_TEXT_TAGS } from "@/modules/survey/import/limits";
import type { TTranslationsIssue } from "@/modules/survey/translations-excel/types";

type TNameLanguage = (code: string) => string;
const asCode: TNameLanguage = (code) => code;

const languageNotInWorkspaceLine = (
  params: TTranslationsIssue["params"],
  language: string,
  t: TFunction,
  nameLanguage: TNameLanguage
): string => {
  const code = nameLanguage(String(params?.code ?? language));
  switch (params?.reason) {
    case "create_failed":
      return t("workspace.surveys.translations.import.issues.language_create_failed", { code });
    case "unsupported":
      return t("workspace.surveys.translations.import.issues.language_not_supported", { code });
    default:
      return t("workspace.surveys.translations.import.issues.language_not_in_workspace", { code });
  }
};

// A copy's translation is unlocked in the Translations dialog; its source text has no unlock of its own there.
const translationLockedLine = (
  issue: TTranslationsIssue,
  row: string,
  language: string,
  t: TFunction
): string => {
  const element = issue.params?.elementId;
  if (element === undefined) {
    return t("workspace.surveys.translations.import.issues.translation_locked", { row, language });
  }
  return issue.language === "default"
    ? t("workspace.surveys.translations.import.issues.translation_locked_copy_source", {
        row,
        element: String(element),
      })
    : t("workspace.surveys.translations.import.issues.translation_locked_copy", {
        row,
        language,
        element: String(element),
      });
};

const locatorSkippedLine = (reason: unknown, row: string, t: TFunction): string => {
  switch (reason) {
    case "missing":
      return t("workspace.surveys.translations.import.issues.locator_missing", { row });
    case "duplicate":
      return t("workspace.surveys.translations.import.issues.locator_duplicate", { row });
    case "unknown":
      return t("workspace.surveys.translations.import.issues.locator_unknown", { row });
    case "carried":
      return t("workspace.surveys.translations.import.issues.locator_carried", { row });
    default:
      return t("workspace.surveys.translations.import.issues.locator_invalid", { row });
  }
};

/**
 * One report line for a translations preview (ENG-4009). Params can come from the file, so every line is
 * rendered as text by React; nothing here builds HTML. `nameLanguage` turns a code into what people read
 * ("German (de-DE)"); without it the code is shown.
 */
export const getTranslationsIssueLine = (
  issue: TTranslationsIssue,
  t: TFunction,
  nameLanguage: TNameLanguage = asCode
): string => {
  const params = issue.params ?? {};
  const row = issue.row === undefined ? "" : String(issue.row);
  const language = nameLanguage(issue.language ?? String(params.code ?? ""));
  const codeParam = (): string => nameLanguage(String(params.code ?? issue.language ?? ""));

  switch (issue.code) {
    case "language_skipped": {
      const header = String(params.header ?? "");
      return params.reason === "survey_default"
        ? t("workspace.surveys.translations.import.issues.language_survey_default", { header })
        : t("workspace.surveys.translations.import.issues.language_skipped", { header });
    }
    case "language_empty":
      return t("workspace.surveys.translations.import.issues.language_empty", { code: codeParam() });
    case "language_not_applied":
      return t("workspace.surveys.translations.import.issues.language_not_applied", { code: codeParam() });
    case "locator_skipped":
      return locatorSkippedLine(params.reason, row, t);
    case "translation_locked":
      return translationLockedLine(issue, row, language, t);
    case "recall_tokens_changed":
      return t("workspace.surveys.translations.import.issues.recall_tokens_changed", {
        row,
        language,
      });
    case "cell_truncated":
      return t("workspace.surveys.translations.import.issues.cell_truncated", { row, language });
    case "cell_emptied":
      return t("workspace.surveys.translations.import.issues.cell_emptied", { row, language });
    case "cell_too_long":
      return t("workspace.surveys.translations.import.issues.cell_too_long", {
        row,
        language,
        chars: SURVEY_IMPORT_MAX_TEXT_CHARS,
        tags: SURVEY_IMPORT_MAX_TEXT_TAGS,
      });
    case "recall_dropped":
      return t("workspace.surveys.translations.import.issues.recall_dropped", {
        row,
        language,
        recalls: String(params.recalls ?? ""),
      });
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
        survey: nameLanguage(String(params.survey ?? "")),
      });
    case "language_added_to_survey":
      return t("workspace.surveys.translations.import.issues.language_added_to_survey", {
        code: codeParam(),
      });
    case "language_added_to_workspace":
      return t("workspace.surveys.translations.import.issues.language_added_to_workspace", {
        code: codeParam(),
      });
    case "language_not_in_workspace":
      return languageNotInWorkspaceLine(params, issue.language ?? "", t, nameLanguage);
    case "removed_language":
      return t("workspace.surveys.translations.import.issues.removed_language", { code: codeParam() });
    default: {
      // A code this switch does not know is a compile error; the line keeps the runtime fallback.
      const unhandled: never = issue.code;
      return t("workspace.surveys.translations.import.issues.unknown", { code: unhandled });
    }
  }
};

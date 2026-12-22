import { TFunction } from "i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import {
  TDescribableIssue,
  getElementFieldLabel,
  humanizeFieldName,
  isZodGeneratedMessage,
} from "./validation";
import { INLINE_FIELD_PATTERN } from "./validation-issue-types";

const I18N_FIELDS = new Set([
  "headline",
  "subheader",
  "html",
  "label",
  "placeholder",
  "upperLabel",
  "lowerLabel",
  "buttonLabel",
  "backButtonLabel",
  "dismissButtonLabel",
  "ctaButtonLabel",
  "imageAltText",
]);

export const COLLECTION_FIELDS = new Set(["choices", "rows", "columns", "images", "fields"]);

export type TPath = (string | number)[];

// A choice, row or column that is missing its text is reported on the entry itself (`choices.2`), while the
// input that edits it is the entry's label.
export const toSchemaFieldKey = (field: string | null): string | null =>
  field && /^(choices|rows|columns|fields)\.\d+$/.test(field) ? `${field}.label` : field;

/**
 * Splits what follows an element in an issue path into the field and, for a translated field, the
 * language the issue is about (`headline.de` is the German headline).
 */
export const splitFieldPath = (fieldPath: TPath): { field: string | null; languageCode?: string } => {
  const parts: string[] = [];
  let languageCode: string | undefined;

  fieldPath.forEach((segment, index) => {
    if (typeof segment === "string" && index > 0 && I18N_FIELDS.has(String(fieldPath[index - 1]))) {
      languageCode = segment;
      return;
    }
    parts.push(String(segment));
  });

  return { field: parts.length ? parts.join(".") : null, languageCode };
};

// A language added to the survey has no entry at all on a field until it is translated; the schema words that
// as "... is not present for the following languages: de", with no params to read the language from.
const ABSENT_TRANSLATION_PATTERN = /is not present for the following languages: (.+)$/;

export const getInvalidLanguageCodes = (issue: TDescribableIssue & { params?: unknown }): string[] => {
  // "Choice labels are duplicated in German" names languages too, but it is about duplicates, not translations.
  if (/duplicate/i.test(issue.message)) return [];
  const codes = (issue.params as { invalidLanguageCodes?: unknown } | undefined)?.invalidLanguageCodes;
  if (Array.isArray(codes)) return codes.filter((code): code is string => typeof code === "string");
  const absent = ABSENT_TRANSLATION_PATTERN.exec(issue.message)?.[1];
  return absent ? absent.split(",").map((code) => code.trim()) : [];
};

const DUPLICATE_LABELS_PATTERN = /duplicate (choice|row|column) labels/i;

/**
 * "Two rows have the same label in German": the schema's English sentence names the question (the row already
 * says where it is) and leaves the languages as codes in its params, so both are rebuilt here.
 */
export const withDuplicateLabelsMessage = (
  issue: TDescribableIssue,
  t: TFunction,
  locale: string
): TDescribableIssue => {
  const kind = DUPLICATE_LABELS_PATTERN.exec(issue.message)?.[1]?.toLowerCase();
  if (!kind) return issue;

  const codes = (issue as { params?: { invalidLanguageCodes?: unknown } }).params?.invalidLanguageCodes;
  const languages = (Array.isArray(codes) ? codes : [])
    .filter((code): code is string => typeof code === "string" && code !== "default")
    .map((code) => getLanguageLabel(code, locale) ?? code)
    .join(", ");

  // Literal t() calls, so the translation scanner sees every key in use.
  let message: string;
  if (kind === "choice") {
    message = languages
      ? t("workspace.surveys.edit.issue_duplicate_choices_in", { languages })
      : t("workspace.surveys.edit.issue_duplicate_choices");
  } else if (kind === "row") {
    message = languages
      ? t("workspace.surveys.edit.issue_duplicate_rows_in", { languages })
      : t("workspace.surveys.edit.issue_duplicate_rows");
  } else {
    message = languages
      ? t("workspace.surveys.edit.issue_duplicate_columns_in", { languages })
      : t("workspace.surveys.edit.issue_duplicate_columns");
  }
  return { ...issue, message };
};

/** Inline text for a field the author left empty. Literal t() calls so the translation scanner sees every key. */
const getMissingTextMessage = (field: string, isCard: boolean, t: TFunction): string | null => {
  if (field === "headline") {
    return isCard
      ? t("workspace.surveys.edit.issue_enter_headline")
      : t("workspace.surveys.edit.issue_enter_question");
  }
  if (field === "subheader" || field === "html") return t("workspace.surveys.edit.issue_enter_description");
  if (/^choices\.\d+\.label$/.test(field)) return t("workspace.surveys.edit.issue_enter_option");
  if (/^rows\.\d+\.label$/.test(field)) return t("workspace.surveys.edit.issue_enter_row");
  if (/^columns\.\d+\.label$/.test(field)) return t("workspace.surveys.edit.issue_enter_column");
  if (field === "otherOptionPlaceholder" || /^(fields\.\d+\.)?placeholder$/.test(field)) {
    return t("workspace.surveys.edit.issue_enter_placeholder");
  }
  if (field === "imageAltText" || /^choices\.\d+\.imageAltText$/.test(field)) {
    return t("workspace.surveys.edit.issue_enter_alt_text");
  }
  if (INLINE_FIELD_PATTERN.test(field)) return t("workspace.surveys.edit.issue_enter_label");
  return null;
};

// The schema words an empty translated field as "... is missing" (see validateElementLabels).
const isMissingTextIssue = (issue: TDescribableIssue): boolean =>
  (issue.code === "custom" && issue.message.endsWith(" is missing")) ||
  issue.code === "invalid_type" ||
  (issue.code === "too_small" && issue.origin === "string");

export const getFieldIssueMessage = (
  issue: TDescribableIssue,
  field: string | null,
  options: { isCard: boolean; elementType?: string },
  t: TFunction
): string => {
  if (field && isMissingTextIssue(issue)) {
    const missing = getMissingTextMessage(field, options.isCard, t);
    if (missing) return missing;
  }

  if (issue.code === "invalid_format" && (issue.format === "url" || field?.toLowerCase().endsWith("url"))) {
    return t("workspace.surveys.edit.issue_enter_valid_url");
  }

  if (issue.code === "too_small" && issue.origin === "array") {
    const count = Number(issue.minimum ?? 1);
    return options.elementType === "pictureSelection"
      ? t("workspace.surveys.edit.issue_add_at_least_images", { count })
      : t("workspace.surveys.edit.issue_add_at_least_options", { count });
  }

  // A message the schema authored ("Cal user name is required") is already about this field.
  if (issue.code === "custom" && !isZodGeneratedMessage(issue)) return issue.message;

  if (!field) return t("workspace.surveys.edit.issue_this_is_required");
  return t("workspace.surveys.edit.issue_check_field", {
    field: getElementFieldLabel(field.split(".")[0], t) ?? humanizeFieldName(field.split(".")[0]),
  });
};

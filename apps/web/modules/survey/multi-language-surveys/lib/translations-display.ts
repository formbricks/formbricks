import type { TFunction } from "i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { recallToHeadline } from "@/lib/utils/recall";
import { createReservedFieldLabeler } from "@/modules/embedded-data/lib/field-display";
import { type TSurveyText, getSurveyTextFieldLabel } from "@/modules/survey/lib/survey-texts";
import type { TTranslationsIssue } from "@/modules/survey/translations-excel/types";

/**
 * How the translations upload dialog names things for people (ENG-4009): a text by its question and field,
 * as the editor shows them, a language by its name and code, and each report line by what happened to its
 * cell. The Locator stays in the file, where it matches rows; it means nothing in the editor.
 */

const QUESTION_CHARS = 80;

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** A stored text as the editor shows it: its words, with each recall as `@Label`. */
export const toDisplayText = (value: string, survey: TSurvey, isRichText: boolean, t: TFunction): string => {
  const recalled = value.includes("#recall:")
    ? (recallToHeadline({ default: value }, survey, false, "default", createReservedFieldLabeler(t))
        .default ?? value)
    : value;
  return (isRichText ? getTextContent(recalled) : recalled).replaceAll(/\s+/g, " ").trim();
};

const defaultWords = (
  value: TI18nString | undefined,
  survey: TSurvey,
  isRichText: boolean,
  t: TFunction
): string => (value?.default ? toDisplayText(value.default, survey, isRichText, t) : "");

type TOptionLists = Record<
  "choices" | "rows" | "columns" | "fields",
  { id: string; label?: TI18nString }[] | undefined
>;

/** An option, row, column or form field's own words in the default language, when the field is one. */
const optionWords = (text: Pick<TSurveyText, "owner" | "field">, survey: TSurvey, t: TFunction): string => {
  if (text.owner.kind !== "element") return "";
  const lists = text.owner.element as unknown as TOptionLists;
  const { field } = text;
  let option: { label?: TI18nString } | undefined;
  if (field.kind === "choice" && field.property === "label") {
    option = lists.choices?.find(({ id }) => id === field.choiceId);
  } else if (field.kind === "matrixRow") {
    option = lists.rows?.find(({ id }) => id === field.rowId);
  } else if (field.kind === "matrixColumn") {
    option = lists.columns?.find(({ id }) => id === field.columnId);
  } else if (field.kind === "formField" && field.property === "label") {
    option = lists.fields?.find(({ id }) => id === field.fieldId);
  }
  return defaultWords(option?.label, survey, false, t);
};

/** A question by its headline's words in the default language, or its id when the headline is empty. */
export const describeQuestion = (element: TSurveyElement, survey: TSurvey, t: TFunction): string =>
  clip(defaultWords(element.headline, survey, true, t), QUESTION_CHARS) || element.id;

/**
 * Where a text lives, as the editor would name it: "Which plan are you on? › Pro" for an option,
 * "Which plan are you on? › Subheader" for another field, the headline alone for the headline, and the
 * welcome card, block or ending by name.
 */
export const describeSurveyText = (
  text: Pick<TSurveyText, "owner" | "field">,
  survey: TSurvey,
  t: TFunction
): string => {
  const field = getSurveyTextFieldLabel(text.field, t);
  switch (text.owner.kind) {
    case "element": {
      const headline = describeQuestion(text.owner.element, survey, t);
      if (text.field.kind === "property" && text.field.property === "headline") return headline;
      return `${headline} › ${clip(optionWords(text, survey, t), QUESTION_CHARS) || field}`;
    }
    case "welcomeCard":
      return t("workspace.surveys.export.excel.welcome_card_field", { field });
    case "block": {
      const blockIndex = text.owner.blockIndex;
      return t("workspace.surveys.export.excel.block_field", {
        block: survey.blocks[blockIndex]?.name ?? "",
        field,
      });
    }
    case "ending":
      return t("workspace.surveys.export.excel.ending_field", { n: text.owner.endingIndex + 1, field });
  }
  throw new Error("Unhandled survey text owner", { cause: text.owner satisfies never });
};

/**
 * A language as people read it: "German (de-DE)". `default`, which is how the survey stores its source
 * text, names the survey's default language.
 */
export const createLanguageNamer = (survey: TSurvey, locale: string) => {
  const defaultCode = survey.languages.find(({ default: isDefault }) => isDefault)?.language.code;
  return (code: string): string => {
    const resolved = code === "default" ? (defaultCode ?? "") : code;
    if (!resolved) return code;
    const name = getLanguageLabel(resolved, locale) ?? getLanguageLabel(resolved, "en-US");
    return name ? `${name} (${resolved})` : resolved;
  };
};

/** The dialog's report sections. Every issue code belongs to exactly one, or to none it shows elsewhere. */
export type TTranslationsIssueGroup = "skipped" | "applied" | "check" | "unchanged" | "hidden";

export const getTranslationsIssueGroup = (code: TTranslationsIssue["code"]): TTranslationsIssueGroup => {
  switch (code) {
    // The cell, row or column did not come in.
    case "locator_skipped":
    case "translation_locked":
    case "recall_tokens_changed":
    case "cell_truncated":
    case "cell_emptied":
    case "cell_too_long":
    case "language_skipped":
    case "language_not_in_workspace":
    case "default_language_changed":
      return "skipped";
    // The cell came in, after something in it was cleaned or with something worth knowing.
    case "formatting_stripped":
    case "script_stripped":
    case "link_stripped":
    case "markup_escaped":
    case "recall_dropped":
      return "applied";
    // Nothing was skipped, but the result needs a look before Save.
    case "duplicate_labels":
    case "info_mismatch":
    case "format_unsupported":
      return "check";
    case "removed_language":
    case "language_empty":
    case "language_not_applied":
      return "unchanged";
    // Shown by their own sections: the source-text table and the languages list.
    case "source_text_changed":
    case "language_added_to_survey":
    case "language_added_to_workspace":
      return "hidden";
    default: {
      const unhandled: never = code;
      return unhandled;
    }
  }
};

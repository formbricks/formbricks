import type { TFunction } from "i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TTranslationResult,
  type TTranslationText,
  isBlankTranslation,
} from "@/modules/translations/lib/translation-texts";
import type { TranslatableString } from "./types";
import { extractTranslatableStrings, setTranslationAtPathMutable } from "./utils";

/** The survey's texts as the languages table and the Translations dialog read them. */
export const toTranslationTexts = (strings: readonly TranslatableString[]): TTranslationText[] =>
  strings.map(({ path, elementId, displayId, ownerLabel, fieldLabel, value, isRichText, isRequired }) => ({
    key: path,
    group: { id: elementId, label: ownerLabel, displayId },
    label: fieldLabel,
    original: value.default,
    isRichText,
    isRequired,
    translations: value,
  }));

/** The survey with `value` as the text's wording in one language. */
export const withTranslation = (
  survey: TSurvey,
  { path, value: { default: original } }: TranslatableString,
  code: string,
  value: string
): TSurvey => {
  const next = structuredClone(survey);
  setTranslationAtPathMutable(next, path, code, value, original);
  return next;
};

/**
 * The survey with an AI run's translations in the texts still empty in `code`. The run read the survey a
 * while ago, so a text translated, reworded or removed since then keeps what it has now.
 */
export const fillTranslations = (
  survey: TSurvey,
  code: string,
  results: readonly TTranslationResult[],
  t: TFunction
): TSurvey => {
  if (!survey.languages.some(({ language }) => language.code === code)) return survey;
  const strings = new Map(extractTranslatableStrings(survey, t).map((string) => [string.path, string]));
  const next = structuredClone(survey);
  for (const { key, original, value } of results) {
    const string = strings.get(key);
    if (string?.value.default !== original || !isBlankTranslation(string.value[code], string.isRichText)) {
      continue;
    }
    setTranslationAtPathMutable(next, key, code, value, original);
  }
  return next;
};

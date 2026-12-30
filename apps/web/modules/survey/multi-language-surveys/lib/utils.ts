import { type TFunction } from "i18next";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import {
  type TSurveyText,
  type TSurveyTextOwner,
  type TSurveyTextProperty,
  type TSurveyTextSubField,
  getSurveyTextFieldLabel,
  hasDefaultText,
  isRichTextProperty,
  walkSurveyTexts,
} from "@/modules/survey/lib/survey-texts";
import { isBlankTranslation } from "@/modules/translations/lib/translation-texts";
import { describeQuestion } from "./translations-display";
import type { TranslatableString, TranslationProgress } from "./types";

const DISPLAY_ID_WELCOME_CARD = "W";

/** The short position the Translations dialog shows: "W", "2" (a block), "2.1" (an element), "E1". */
const getDisplayId = (owner: TSurveyTextOwner): string => {
  switch (owner.kind) {
    case "welcomeCard":
      return DISPLAY_ID_WELCOME_CARD;
    case "block":
      return `${owner.blockIndex + 1}`;
    case "element":
      return `${owner.blockIndex + 1}.${owner.elementIndex + 1}`;
    case "ending":
      return `E${owner.endingIndex + 1}`;
  }
  throw new Error("Unhandled survey text owner", { cause: owner satisfies never });
};

const getOwnerId = (owner: TSurveyTextOwner): string => {
  switch (owner.kind) {
    case "welcomeCard":
      return "start";
    case "block":
      return owner.blockId;
    case "element":
      return owner.element.id;
    case "ending":
      return owner.endingId;
  }
  throw new Error("Unhandled survey text owner", { cause: owner satisfies never });
};

/** What the Translations dialog puts an owner's texts under: a question's headline, a block's name. */
const getOwnerLabel = (owner: TSurveyTextOwner, survey: TSurvey, t: TFunction): string => {
  switch (owner.kind) {
    case "welcomeCard":
      return t("common.welcome_card");
    case "block":
      return survey.blocks[owner.blockIndex]?.name ?? "";
    case "element":
      return describeQuestion(owner.element, survey, t);
    case "ending":
      return t("common.ending_card");
  }
  throw new Error("Unhandled survey text owner", { cause: owner satisfies never });
};

const OPTIONAL_ELEMENT_PROPERTIES = new Set<TSurveyTextProperty>([
  "lowerLabel",
  "upperLabel",
  "html",
  "otherOptionPlaceholder",
]);

const isOtherOptionPlaceholder = (text: TSurveyText): boolean =>
  text.field.kind === "property" && text.field.property === "otherOptionPlaceholder";

/**
 * Whether the survey schema refuses a shown language that lacks this text. The rest may stay empty: the
 * respondent then sees the default language's. `utils.required-texts.test.ts` holds this to the schema.
 */
const isRequiredToSave = ({ owner, field }: TSurveyText): boolean => {
  if (owner.kind === "block") return false;
  if (owner.kind !== "element") return true;
  const { element } = owner;
  if (field.kind === "subField") {
    // An address or contact field the question doesn't show.
    const subFields = element as unknown as Partial<Record<TSurveyTextSubField, { show: boolean }>>;
    return subFields[field.subField]?.show === true;
  }
  if (field.kind !== "property") return true;
  if (field.property === "ctaButtonLabel") {
    return element.type === TSurveyElementTypeEnum.CTA && element.buttonExternal;
  }
  return !OPTIONAL_ELEMENT_PROPERTIES.has(field.property);
};

/**
 * The texts the Translations dialog lists: every text of {@link walkSurveyTexts} with a default to
 * translate. An "Other" placeholder is always listed, falling back to the default respondents see when
 * none is stored, so it can be translated before anyone sets one.
 */
export const extractTranslatableStrings = (survey: TSurvey, t: TFunction): TranslatableString[] =>
  walkSurveyTexts(survey).flatMap((text) => {
    let value = text.value;
    if (isOtherOptionPlaceholder(text)) {
      value = {
        ...value,
        default: value?.default?.trim() ? value.default : t("workspace.surveys.edit.please_specify"),
      };
    } else if (!value || !hasDefaultText(text)) {
      return [];
    }

    return [
      {
        path: text.path,
        displayId: getDisplayId(text.owner),
        ownerLabel: getOwnerLabel(text.owner, survey, t),
        fieldLabel: getSurveyTextFieldLabel(text.field, t),
        value,
        isRichText: text.isRichText,
        isRequired: isRequiredToSave(text),
        elementId: getOwnerId(text.owner),
      },
    ];
  });

export const computeTranslationProgress = (
  strings: TranslatableString[],
  languageCode: string
): TranslationProgress => {
  const total = strings.length;
  if (total === 0) return { translated: 0, total: 0, percentage: 100 };
  const translated = strings.filter((s) => {
    const val = s.value[languageCode];
    if (val === undefined || val === "") return false;
    const text = s.isRichText ? getTextContent(val) : val;
    return text.trim() !== "";
  }).length;
  const percentage = Math.round((translated / total) * 100);
  return { translated, total, percentage };
};

/** Calls `visit` with every text the survey stores per language, whatever its default holds, and its field. */
const visitTexts = (
  node: unknown,
  visit: (text: Record<string, unknown>, property: string) => void,
  property = ""
): void => {
  if (Array.isArray(node)) {
    node.forEach((item) => visitTexts(item, visit, property));
  } else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record.default === "string") visit(record, property);
    else Object.entries(record).forEach(([key, value]) => visitTexts(value, visit, key));
  }
};

export const removeLanguageKeysFromSurvey = (survey: TSurvey, languageCode: string): TSurvey => {
  const clone = structuredClone(survey);
  visitTexts(clone, (text) => {
    delete text[languageCode];
  });
  return clone;
};

/**
 * Whether `removeLanguageKeysFromSurvey` would delete anything the author wrote. The languages table
 * lists fewer texts: not a disabled welcome card's, the link preview's, or one whose default is blank.
 */
export const hasTextInLanguage = (survey: TSurvey, languageCode: string): boolean => {
  let hasText = false;
  visitTexts(survey, (text, property) => {
    const value = text[languageCode];
    if (typeof value === "string" && !isBlankTranslation(value, isRichTextProperty(property))) hasText = true;
  });
  return hasText;
};

/**
 * Strips every translation from the survey's i18n strings, keeping only their "default" value —
 * including keys of languages no longer on the survey. The `languages` list itself is left untouched;
 * callers decide what it becomes.
 */
export const removeAllTranslations = (survey: TSurvey): TSurvey => {
  const { languages, metadata, ...content } = survey;
  const clone = structuredClone(content);
  const metadataClone = structuredClone(metadata);

  const stripTranslations = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(stripTranslations);
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.default === "string") {
        for (const key of Object.keys(record)) {
          if (key !== "default" && typeof record[key] === "string") delete record[key];
        }
        return;
      }
      Object.values(record).forEach(stripTranslations);
    }
  };

  stripTranslations(clone);
  // metadata accepts arbitrary extra keys; only its declared i18n fields are translations.
  if (metadataClone) {
    stripTranslations(metadataClone.title);
    stripTranslations(metadataClone.description);
  }
  return { ...clone, metadata: metadataClone, languages };
};

/**
 * Removes all translations and makes `language` the survey's only (and default) language. The
 * promoted language's own code keys go too: the default is always keyed as "default", so a leftover
 * code key next to it is the stale state that breaks the response API (ENG-2001).
 */
export const makeLanguageSoleDefault = (survey: TSurvey, language: TSurveyLanguage["language"]): TSurvey => ({
  ...removeAllTranslations(survey),
  languages: [{ language, default: true, enabled: true }],
});

export type TSwapDefaultLanguageResult =
  | { ok: true; survey: TSurvey }
  | { ok: false; reason: "not_on_survey" | "already_default" }
  | { ok: false; reason: "incomplete"; missingCount: number };

const isBlankText = (text: string): boolean => getTextContent(text).trim() === "";

// Text fields the survey schema marks optional: a blank text there is valid, so a blank translation must
// not block a swap (and the swap back, which promotes the blank text again). Anything not listed, such as
// headlines, choice labels and placeholders, stays required.
const OPTIONAL_TEXT_KEYS = new Set([
  "subheader",
  "buttonLabel",
  "backButtonLabel",
  "imageAltText",
  "otherOptionPlaceholder",
  "lowerLabel",
  "upperLabel",
  "ctaButtonLabel",
  "dismissButtonLabel",
  "html",
  "title",
  "description",
]);

/**
 * Makes the survey language `newDefaultCode` the default without losing a single text. Every i18n
 * string swaps places: the new default's translation moves under `"default"` and the old default text
 * moves under the old default's own code, so the set of (language code, text) pairs is unchanged.
 * Only the `default` flags change; the languages list keeps its entries and order.
 *
 * Refuses, and returns the survey untouched, when a text has default-language content but no
 * translation in the new default yet: swapping it would leave the survey with an empty default text.
 * Callers decide where this is safe to offer. It rewrites which language each stored text is in, so
 * it is only lossless while nothing else (responses, Hub records) has recorded a language against it.
 */
export const swapDefaultLanguage = (survey: TSurvey, newDefaultCode: string): TSwapDefaultLanguageResult => {
  const oldDefault = survey.languages.find((surveyLanguage) => surveyLanguage.default);
  const hasNewDefault = survey.languages.some(
    (surveyLanguage) => surveyLanguage.language.code === newDefaultCode
  );

  if (!oldDefault || !hasNewDefault) return { ok: false, reason: "not_on_survey" };
  if (oldDefault.language.code === newDefaultCode) return { ok: false, reason: "already_default" };

  const oldCode = oldDefault.language.code;
  const { languages, metadata, ...content } = survey;
  const contentClone = structuredClone(content);
  const metadataClone = structuredClone(metadata);
  let missingCount = 0;

  const swapTexts = (value: unknown, key?: string) => {
    if (Array.isArray(value)) {
      value.forEach((item) => swapTexts(item));
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.default === "string") {
        // A translation the new default lacks, while the old default has text: nothing to promote.
        const promoted = typeof record[newDefaultCode] === "string" ? record[newDefaultCode] : "";
        const isOptional = key !== undefined && OPTIONAL_TEXT_KEYS.has(key);
        if (isBlankText(promoted) && !isBlankText(record.default) && !isOptional) {
          missingCount += 1;
          return;
        }
        record[oldCode] = record.default;
        record.default = promoted;
        delete record[newDefaultCode];
        return;
      }
      Object.entries(record).forEach(([childKey, child]) => swapTexts(child, childKey));
    }
  };

  swapTexts(contentClone);
  // metadata accepts arbitrary extra keys; only its declared i18n fields are translations.
  if (metadataClone) {
    swapTexts(metadataClone.title, "title");
    swapTexts(metadataClone.description, "description");
  }

  if (missingCount > 0) return { ok: false, reason: "incomplete", missingCount };

  return {
    ok: true,
    survey: {
      ...contentClone,
      metadata: metadataClone,
      languages: languages.map((surveyLanguage) => ({
        ...surveyLanguage,
        default: surveyLanguage.language.code === newDefaultCode,
        enabled: surveyLanguage.language.code === newDefaultCode ? true : surveyLanguage.enabled,
      })),
    },
  };
};

type Traversable = Record<string, unknown> | unknown[];

const isTraversable = (val: unknown): val is Traversable => val !== null && typeof val === "object";

/**
 * Mutates the given survey in-place, setting a translation value at the
 * specified path. Use this inside a loop after cloning once upfront.
 */
export const setTranslationAtPathMutable = (
  survey: TSurvey,
  path: string,
  languageCode: string,
  value: string,
  defaultValue?: string
): void => {
  const parts = path.split(".");
  if (parts.length === 0) return;

  let current: Traversable = survey;

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const next: unknown = Array.isArray(current) ? current[Number(part)] : current[part];
    if (!isTraversable(next)) return;
    current = next;
  }

  const lastPart = parts.at(-1);
  if (!lastPart || Array.isArray(current)) return;

  const target = current[lastPart];
  if (isTraversable(target) && !Array.isArray(target) && "default" in target) {
    (target as Record<string, string>)[languageCode] = value;
    return;
  }

  if (target === undefined && defaultValue !== undefined && value.trim() !== "") {
    current[lastPart] = { default: defaultValue, [languageCode]: value };
  }
};

import type { ReactNode } from "react";
import { getTextContent } from "@formbricks/types/surveys/validation";

/**
 * The one shape the languages table and the Translations dialog read, whatever is being translated (a
 * survey, a creative). The owner maps its content to these texts and writes a changed text back itself.
 */
export interface TTranslationText {
  /** Unique among the owner's texts; also the path the AI translation returns the text under. */
  key: string;
  /** What the text belongs to: its question, its Section. Texts of one group follow each other. */
  group: { id: string; label: string; displayId?: string } | null;
  /** What the text is within its group: "Headline", "Choice 1". */
  label: string;
  /** The default language's text: plain, or HTML when `isRichText`. */
  original: string;
  isRichText: boolean;
  /** Whether the owner refuses to save a shown language without it. */
  isRequired?: boolean;
  /** The other languages' texts by language code, in the same form as `original`. */
  translations: Readonly<Record<string, string | undefined>>;
  /** Whether a translation breaks a cap its owner refuses on save, so the AI's answer is not taken. */
  exceedsLimit?: (value: string) => boolean;
}

export interface TTranslationLanguage {
  code: string;
  name: string;
}

/** One added language in the languages table. */
export interface TLanguageRow extends TTranslationLanguage {
  isShown: boolean;
  missingCount: number;
  status?: "queued" | "translating" | "failed";
  /** How many of the texts being translated are done, while `status` is "translating". */
  progress?: { done: number; total: number };
  /** A translation breaks a rule that blocks saving, so the row carries a red dot. */
  hasError?: boolean;
}

/** How one text's field in one language differs from a plain, editable one. */
export interface TTranslationField {
  /** Shown but not editable, e.g. an option text of a published survey. */
  isLocked?: boolean;
  /** Marked while it is missing: saving needs it. */
  isRequired?: boolean;
  maxLength?: number;
  /** Beside the field, e.g. the lock that unlocks it. */
  aside?: ReactNode;
  /** Under the field, e.g. its character count. */
  below?: ReactNode;
}

/** A translation an owner applies: `original` is the text it was made from. */
export interface TTranslationResult {
  key: string;
  original: string;
  value: string;
}

/** Whether a text has nothing to read. An emptied rich-text editor still exports markup like `<p></p>`. */
export const isBlankTranslation = (value: string | undefined, isRichText: boolean): boolean =>
  !value || (isRichText ? getTextContent(value) : value).trim() === "";

/**
 * Whether a language still lacks the text. A text that is empty in the default language, such as a
 * decorative image's alternative text, has nothing to translate and is never missing.
 */
export const isTranslationMissing = (text: TTranslationText, code: string): boolean =>
  !isBlankTranslation(text.original, text.isRichText) &&
  isBlankTranslation(text.translations[code], text.isRichText);

export const getMissingTexts = (texts: readonly TTranslationText[], code: string): TTranslationText[] =>
  texts.filter((text) => isTranslationMissing(text, code));

/** Whether removing the language would delete any wording. */
export const hasTranslations = (texts: readonly TTranslationText[], code: string): boolean =>
  texts.some((text) => !isBlankTranslation(text.translations[code], text.isRichText));

/** The texts under their groups, in order. */
export const groupTexts = (
  texts: readonly TTranslationText[]
): { group: TTranslationText["group"]; texts: TTranslationText[] }[] => {
  const groups: { group: TTranslationText["group"]; texts: TTranslationText[] }[] = [];
  for (const text of texts) {
    const last = groups.at(-1);
    if (last && last.group?.id === text.group?.id) last.texts.push(text);
    else groups.push({ group: text.group, texts: [text] });
  }
  return groups;
};

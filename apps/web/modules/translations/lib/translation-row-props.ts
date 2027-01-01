import type { TTranslationField, TTranslationLanguage, TTranslationText } from "./translation-texts";

/** What a row of the Translations dialog shows. Its callbacks are left out: they never change what it shows. */
export interface TTranslationRowProps {
  readonly text: TTranslationText;
  readonly language: TTranslationLanguage;
  readonly field: TTranslationField;
  readonly isBusy: boolean;
}

const FIELD_KEYS = [
  "isLocked",
  "isRequired",
  "maxLength",
  "aside",
  "below",
] as const satisfies readonly (keyof TTranslationField)[];

/** A recall shows the name of another text, so its row follows every change. */
const hasRecall = (value: string | undefined): boolean => !!value?.includes("#recall:");

/** Whether a row would show the same again, so it need not render. */
export const isSameTranslationRow = (previous: TTranslationRowProps, next: TTranslationRowProps): boolean => {
  const { code } = next.language;
  const translation = next.text.translations[code];

  return (
    previous.language.code === code &&
    previous.isBusy === next.isBusy &&
    previous.text.key === next.text.key &&
    previous.text.label === next.text.label &&
    previous.text.original === next.text.original &&
    previous.text.isRichText === next.text.isRichText &&
    previous.text.translations[code] === translation &&
    FIELD_KEYS.every((key) => previous.field[key] === next.field[key]) &&
    !hasRecall(next.text.original) &&
    !hasRecall(translation)
  );
};

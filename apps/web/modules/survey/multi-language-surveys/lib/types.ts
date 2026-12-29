import { TI18nString } from "@formbricks/types/i18n";

export interface TranslatableString {
  path: string;
  displayId: string;
  /** What holds the text, in words: a question's headline, a block's name. */
  ownerLabel: string;
  fieldLabel: string;
  value: TI18nString;
  isRichText: boolean;
  elementId: string;
}

export interface TranslationProgress {
  translated: number;
  total: number;
  percentage: number;
}

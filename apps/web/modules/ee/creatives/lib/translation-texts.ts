import type { TFunction } from "i18next";
import {
  type TTranslationResult,
  type TTranslationText,
  isBlankTranslation,
} from "@/modules/translations/lib/translation-texts";
import { bannerHtmlToRuns, bannerRunsToHtml } from "./banner-text";
import type { TCreativeEditorForm, TCreativeTextRun } from "./editor-form";
import {
  EMPTY_TRANSLATION,
  getTranslatableFields,
  removeCreativeLanguage,
  toDefaultTranslation,
  updateTranslation,
} from "./languages-form";
import { isPopupTextOverLimit } from "./popup";
import { readPopupRichText, readPopupText } from "./popup-editor";
import { POPUP_MAX_PLAIN_TEXT_LENGTH } from "./popup-limits";
import { type TPopupTranslatableText, getPopupTranslatableTexts, withPopupTranslation } from "./popup-texts";

/**
 * A creative's texts as the shared languages table and Translations dialog read them, and a changed text
 * written back. Formatted texts are stored as runs and edited, and translated by AI, as the markup
 * `banner-text.ts` converts them to: whatever markup comes back, only the formatting and links a creative
 * may carry reach the form.
 */

/** A banner's message: the API's `CreativeRichText` and `CreativeTextRun` caps, pinned by the test. */
const BANNER_MAX_RUNS = 100;
const BANNER_MAX_RUN_LENGTH = 2000;

const isBannerMessageOverLimit = (runs: readonly TCreativeTextRun[]): boolean =>
  runs.length > BANNER_MAX_RUNS || runs.some(({ text }) => text.length > BANNER_MAX_RUN_LENGTH);

/** Runs as the dialog reads them: nothing at all for a text with nothing to read. */
const toHtml = (runs: TCreativeTextRun[]): string => {
  const html = bannerRunsToHtml(runs);
  return isBlankTranslation(html, true) ? "" : html;
};

/** The editor's markup as it reads back once stored. */
export const toStoredHtml = (html: string): string => toHtml(bannerHtmlToRuns(html));

const byCode = (codes: readonly string[], read: (code: string) => string): Record<string, string> =>
  Object.fromEntries(codes.map((code) => [code, read(code)]));

const getPopupLabels = (t: TFunction): Record<TPopupTranslatableText["kind"], string> => ({
  accessibleName: t("workspace.creatives.popup.accessible_name"),
  headline: t("workspace.creatives.popup.item_headline"),
  text: t("workspace.creatives.popup.item_text"),
  buttonLabel: t("workspace.creatives.editor.button_label"),
  alt: t("workspace.creatives.popup.image_alt"),
});

type TTextsForm = Pick<TCreativeEditorForm, "content" | "languages">;

/** The creative's texts, top to bottom, a Pop-up's under their Sections. */
export const getCreativeTranslationTexts = (
  { content, languages }: TTextsForm,
  t: TFunction
): TTranslationText[] => {
  const codes = languages.others.map(({ code }) => code);
  const { defaultLanguage } = languages;

  if (content.type === "popup") {
    const labels = getPopupLabels(t);
    return getPopupTranslatableTexts(content, defaultLanguage).map((text): TTranslationText => {
      const isRichText = text.kind === "text";
      const read = (code: string) =>
        isRichText ? toHtml(readPopupRichText(text.map, code)) : readPopupText(text.map, code);
      return {
        key: text.key,
        group:
          text.kind === "accessibleName"
            ? null
            : {
                id: content.sections[text.sectionIndex].id,
                label: t("workspace.creatives.popup.section_number", { number: text.sectionIndex + 1 }),
              },
        label: labels[text.kind],
        original: read(defaultLanguage),
        isRichText,
        translations: byCode(codes, read),
        exceedsLimit: isRichText
          ? (html) => isPopupTextOverLimit(bannerHtmlToRuns(html))
          : (value) => value.length > POPUP_MAX_PLAIN_TEXT_LENGTH,
      };
    });
  }

  const labels = {
    label: t("common.label"),
    message: t("workspace.creatives.editor.message_text"),
    buttonLabel: t("workspace.creatives.editor.button_label"),
    accessibleName: t("workspace.creatives.editor.accessible_name"),
  };
  const defaults = toDefaultTranslation(content);
  return getTranslatableFields(content).map((field): TTranslationText => {
    const isRichText = field === "message";
    const readFrom = (texts: typeof defaults) => (field === "message" ? toHtml(texts.message) : texts[field]);
    return {
      key: field,
      group: null,
      label: labels[field],
      original: readFrom(defaults),
      isRichText,
      translations: byCode(codes, (code) => readFrom(languages.texts[code] ?? EMPTY_TRANSLATION)),
      exceedsLimit: isRichText
        ? (html) => isBannerMessageOverLimit(bannerHtmlToRuns(html))
        : (value) => value.length > POPUP_MAX_PLAIN_TEXT_LENGTH,
    };
  });
};

/** The form with `value`, plain or markup as the text is, as the text's wording in `code`. */
export const withCreativeTranslation = <TForm extends TTextsForm>(
  form: TForm,
  key: string,
  code: string,
  value: string
): TForm => {
  const { content, languages } = form;
  if (content.type === "popup") {
    const text = getPopupTranslatableTexts(content, languages.defaultLanguage).find(
      (candidate) => candidate.key === key
    );
    if (!text) return form;
    const stored = text.kind === "text" ? bannerHtmlToRuns(value) : value;
    return { ...form, content: withPopupTranslation(content, text, code, stored) };
  }
  const field = getTranslatableFields(content).find((candidate) => candidate === key);
  if (!field) return form;
  const patch = field === "message" ? { message: bannerHtmlToRuns(value) } : { [field]: value };
  return { ...form, languages: updateTranslation(languages, code, patch) };
};

/**
 * The form with an AI run's translations in the texts still empty in `code`. The run read the form a while
 * ago, so a text translated, reworded or removed since then keeps what it has now.
 */
export const fillCreativeTranslations = <TForm extends TTextsForm>(
  form: TForm,
  code: string,
  results: readonly TTranslationResult[],
  t: TFunction
): TForm => {
  if (!form.languages.others.some((language) => language.code === code)) return form;
  const texts = new Map(getCreativeTranslationTexts(form, t).map((text) => [text.key, text]));
  return results.reduce((filled, { key, original, value }) => {
    const text = texts.get(key);
    if (text?.original !== original || !isBlankTranslation(text.translations[code], text.isRichText)) {
      return filled;
    }
    return withCreativeTranslation(filled, key, code, value);
  }, form);
};

/**
 * The form without the language and its translation. A Pop-up keeps its texts in its content, so they are
 * emptied there too: added again, the language starts untranslated.
 */
export const removeLanguageWithTexts = <TForm extends TTextsForm>(
  form: TForm,
  code: string,
  t: TFunction
): TForm => {
  const emptied = getCreativeTranslationTexts(form, t).reduce(
    (current, { key }) => withCreativeTranslation(current, key, code, ""),
    form
  );
  return { ...emptied, languages: removeCreativeLanguage(emptied.languages, code) };
};

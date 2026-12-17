import type { CreativeTextRunZodType } from "@formbricks/api-v3-schemas";
import type { TPopupContent, TPopupItem } from "./popup";
import { popupHasHeadline, readPopupRichText, readPopupText, withPopupText } from "./popup-editor";

/**
 * A Pop-up's texts as the Language tab lists them (ENG-4003): every Headline, Text, Button label and Text
 * alternative, and the screen-reader name, each a map keyed by language in the content (`popup-editor.ts`).
 * A translation is written into that map, so it rides with the content whatever the default language is.
 */

type TTextRun = CreativeTextRunZodType;

/** One translatable text, with where it sits so the tab can say which item it belongs to. */
export type TPopupTranslatableText =
  | Readonly<{ key: string; kind: "accessibleName"; map: Record<string, string> | null }>
  | Readonly<{
      key: string;
      kind: "headline" | "buttonLabel" | "alt";
      itemId: string;
      sectionIndex: number;
      map: Record<string, string> | null;
    }>
  | Readonly<{
      key: string;
      kind: "text";
      itemId: string;
      sectionIndex: number;
      map: Record<string, TTextRun[]>;
    }>;

const isBlank = (value: string): boolean => value.trim() === "";
const isBlankRuns = (runs: readonly TTextRun[]): boolean => runs.every((run) => isBlank(run.text));

/**
 * The texts there are to translate, top to bottom: the screen-reader name while the Pop-up has no
 * Headline (with one it is not sent), then each item's. A Text alternative is listed once any language has
 * one: an image without one is decoration in every language.
 */
export const getPopupTranslatableTexts = (content: TPopupContent): TPopupTranslatableText[] => {
  const texts: TPopupTranslatableText[] = [];
  if (!popupHasHeadline(content)) {
    texts.push({ key: "accessibleName", kind: "accessibleName", map: content.accessibleName });
  }
  content.sections.forEach((section, sectionIndex) => {
    for (const item of section.items) {
      const at = { itemId: item.id, sectionIndex };
      if (item.type === "headline")
        texts.push({ key: `${item.id}.text`, kind: "headline", map: item.text, ...at });
      if (item.type === "text") texts.push({ key: `${item.id}.text`, kind: "text", map: item.text, ...at });
      if (item.type === "button") {
        texts.push({ key: `${item.id}.label`, kind: "buttonLabel", map: item.label, ...at });
      }
      if (item.type === "image" && item.alt && !Object.values(item.alt).every(isBlank)) {
        texts.push({ key: `${item.id}.alt`, kind: "alt", map: item.alt, ...at });
      }
    }
  });
  return texts;
};

/** Whether a text has its own wording in `code`; without it visitors in `code` get the default's. */
export const isPopupTextTranslated = (text: TPopupTranslatableText, code: string): boolean =>
  text.kind === "text"
    ? !isBlankRuns(readPopupRichText(text.map, code))
    : !isBlank(readPopupText(text.map, code));

/** How many of the Pop-up's texts `code` has; the rest show visitors the default language's. */
export const getPopupTranslationProgress = (
  content: TPopupContent,
  code: string
): { translated: number; total: number } => {
  const texts = getPopupTranslatableTexts(content);
  return {
    translated: texts.filter((text) => isPopupTextTranslated(text, code)).length,
    total: texts.length,
  };
};

const withItemText = (
  item: TPopupItem,
  kind: TPopupTranslatableText["kind"],
  code: string,
  value: string | TTextRun[]
): TPopupItem => {
  if (item.type === "headline" && kind === "headline" && typeof value === "string") {
    return { ...item, text: withPopupText(item.text, code, value) };
  }
  if (item.type === "text" && kind === "text" && Array.isArray(value)) {
    return { ...item, text: withPopupText(item.text, code, value) };
  }
  if (item.type === "button" && kind === "buttonLabel" && typeof value === "string") {
    return { ...item, label: withPopupText(item.label, code, value) };
  }
  if (item.type === "image" && kind === "alt" && typeof value === "string") {
    return { ...item, alt: withPopupText(item.alt, code, value) };
  }
  return item;
};

/** The content with `value` as the text's wording in `code`; every other language keeps its own. */
export const withPopupTranslation = <TContent extends TPopupContent>(
  content: TContent,
  text: TPopupTranslatableText,
  code: string,
  value: string | TTextRun[]
): TContent => {
  if (text.kind === "accessibleName") {
    return typeof value === "string"
      ? { ...content, accessibleName: withPopupText(content.accessibleName, code, value) }
      : content;
  }
  return {
    ...content,
    sections: content.sections.map((section) => ({
      ...section,
      items: section.items.map((item) =>
        item.id === text.itemId ? withItemText(item, text.kind, code, value) : item
      ),
    })),
  };
};

import type { CreativeTextRunZodType } from "@formbricks/api-v3-schemas";
import {
  type TPopupContent,
  type TPopupItem,
  type TPopupItemType,
  type TPopupSection,
  getPopupItems,
  popupHasButton,
  popupHasSurveyItem,
} from "./popup";

/**
 * The Pop-up editor's Content tab, as pure functions: what Add content offers, what a new Section or item
 * starts as, what a publish needs (`write-rules.ts` is the judge, spec §4), and the `content` a save sends.
 *
 * The form holds the Pop-up's `content` in its API shape, every text a map keyed by language: the Content
 * tab edits the default language's entry, and the other languages' entries ride along untouched, so
 * switching the default language changes only which key is edited.
 */

type TTextRun = CreativeTextRunZodType;
type TLanguages = Readonly<{ defaultLanguage: string; others: readonly { code: string }[] }>;
type TSections = Pick<TPopupContent, "sections">;

/** A plain text (Headline, Button label, Text alternative, the screen-reader name) in one language. */
export const readPopupText = (map: Readonly<Record<string, string>> | null, language: string): string =>
  map?.[language] ?? "";

/** A Text item's runs in one language. */
export const readPopupRichText = (
  map: Readonly<Record<string, TTextRun[]>> | null,
  language: string
): TTextRun[] => map?.[language] ?? [];

/** The map with `language` set to `value`; every other language keeps its own. */
export const withPopupText = <T>(
  map: Readonly<Record<string, T>> | null,
  language: string,
  value: T
): Record<string, T> => ({ ...map, [language]: value });

/** The content background a photo gets when its Section had none: a white card, the same in dark. */
export const PHOTO_CONTENT_BACKGROUND = { light: "#ffffff", dark: null } as const;

/**
 * The Section with `url` as its photo. A Section that gets its first photo without a content background
 * gets a white card behind its items, so the kit's text colours (dark on a light kit) stay readable on any
 * photo; the author can set it to None for text straight on a light photo. A new file for a photo that is
 * already there keeps the content background as the author left it.
 */
export const withSectionPhoto = (section: TPopupSection, url: string): TPopupSection => ({
  ...section,
  background: { type: "photo", url },
  contentBackground:
    section.background.type !== "photo" && section.contentBackground === null
      ? { ...PHOTO_CONTENT_BACKGROUND }
      : section.contentBackground,
});

/** A new Section: no background, content in the middle, no content background, no items. */
export const createPopupSection = (id: string): TPopupSection => ({
  id,
  background: { type: "none" },
  contentPosition: "middle",
  contentBackground: null,
  items: [],
});

/**
 * A new content item of `type`, written in `language`. An Image starts as an upload at full width with
 * no text alternative; a Button starts with `buttonLabel`; the rest start empty.
 */
export const createPopupItem = (
  type: TPopupItemType,
  { id, language, buttonLabel }: Readonly<{ id: string; language: string; buttonLabel: string }>
): TPopupItem => {
  switch (type) {
    case "image":
      return { id, type, source: "upload", url: null, width: "full", alt: null };
    case "headline":
      return { id, type, text: { [language]: "" } };
    case "text":
      return { id, type, text: { [language]: [] } };
    case "survey":
      return { id, type, surveyId: null };
    case "button":
      return { id, type, label: { [language]: buttonLabel } };
  }
};

/** Why Add content shows a type disabled: a Pop-up holds one survey or one Button, never both. */
export type TPopupAddContentBlock = "survey_or_button" | "one_survey" | "one_button";

/** Why `type` can't be added to the Pop-up now, or `null` when it can. */
export const getPopupAddContentBlock = (
  content: TSections,
  type: TPopupItemType
): TPopupAddContentBlock | null => {
  if (type === "survey") {
    if (popupHasButton(content)) return "survey_or_button";
    return popupHasSurveyItem(content) ? "one_survey" : null;
  }
  if (type === "button") {
    if (popupHasSurveyItem(content)) return "survey_or_button";
    return popupHasButton(content) ? "one_button" : null;
  }
  return null;
};

/** Whether the Pop-up has a Headline item, filled or not: then "Name for screen readers" is hidden. */
export const popupHasHeadline = (content: TSections): boolean =>
  getPopupItems(content).some(({ item }) => item.type === "headline");

const isBlank = (value: string): boolean => value.trim() === "";

/** What publishing a Pop-up needs of its content, beyond the Button's Destination (spec §4). */
export type TPopupContentIssue =
  | "popup_content_missing"
  | "popup_name_missing"
  | "popup_survey_missing"
  | "popup_image_missing"
  | "popup_button_label_missing";

/**
 * Each content problem with the row that shows its red dot: the item, the first Section for an empty
 * Pop-up, the first Headline for a missing name; `null` when the screen-reader name field is the fix.
 */
export const getPopupContentIssues = (
  content: TPopupContent,
  defaultLanguage: string
): { issue: TPopupContentIssue; rowId: string | null }[] => {
  const items = getPopupItems(content).map(({ item }) => item);
  const issues: { issue: TPopupContentIssue; rowId: string | null }[] = [];
  if (items.length === 0)
    issues.push({ issue: "popup_content_missing", rowId: content.sections[0]?.id ?? null });
  for (const item of items) {
    if (item.type === "survey" && item.surveyId === null) {
      issues.push({ issue: "popup_survey_missing", rowId: item.id });
    }
    if (item.type === "image" && item.source === "upload" && item.url === null) {
      issues.push({ issue: "popup_image_missing", rowId: item.id });
    }
    if (item.type === "button" && isBlank(readPopupText(item.label, defaultLanguage))) {
      issues.push({ issue: "popup_button_label_missing", rowId: item.id });
    }
  }
  const headlines = items.filter((item) => item.type === "headline");
  // With a Headline the screen-reader name is hidden and not sent (`toPopupContentBody`): only a Headline
  // can name the Pop-up then.
  const isNamed =
    headlines.length > 0
      ? headlines.some((item) => !isBlank(readPopupText(item.text, defaultLanguage)))
      : !isBlank(readPopupText(content.accessibleName, defaultLanguage));
  if (!isNamed) issues.push({ issue: "popup_name_missing", rowId: headlines[0]?.id ?? null });
  return issues;
};

/**
 * A text map as a save sends it: the default language always (blank or not, the API needs the key), every
 * other declared language unless blank, and no language the creative doesn't declare (a removed one takes
 * its texts with it).
 */
const toTextMapBody = <T>(
  map: Readonly<Record<string, T>> | null,
  { defaultLanguage, others }: TLanguages,
  empty: T,
  isBlankValue: (value: T) => boolean
): Record<string, T> => {
  const body: Record<string, T> = { [defaultLanguage]: map?.[defaultLanguage] ?? empty };
  for (const { code } of others) {
    const value = map?.[code];
    if (value !== undefined && !isBlankValue(value)) body[code] = value;
  }
  return body;
};

const isBlankRuns = (runs: TTextRun[]): boolean => runs.every((run) => isBlank(run.text));

/**
 * An optional text (Text alternative, screen-reader name): `null` while no language the creative declares
 * has it. A translation is kept while the default language's is blank, so switching the default to a
 * language not written yet doesn't drop the others; publishing then asks for the default's where needed.
 */
const toOptionalTextBody = (
  map: Readonly<Record<string, string>> | null,
  languages: TLanguages
): Record<string, string> | null => {
  const body = toTextMapBody<string>(map, languages, "", isBlank);
  return Object.values(body).every(isBlank) ? null : body;
};

const toItemBody = (item: TPopupItem, languages: TLanguages): TPopupItem => {
  switch (item.type) {
    case "headline":
      return { ...item, text: toTextMapBody<string>(item.text, languages, "", isBlank) };
    case "text":
      return { ...item, text: toTextMapBody<TTextRun[]>(item.text, languages, [], isBlankRuns) };
    case "button":
      return { ...item, label: toTextMapBody<string>(item.label, languages, "", isBlank) };
    case "image":
      // The kit's logo has no file of its own; a file picked before switching to it is not kept.
      return {
        ...item,
        url: item.source === "brandKitLogo" ? null : item.url,
        alt: toOptionalTextBody(item.alt, languages),
      };
    case "survey":
      return item;
  }
};

/**
 * The `content` a save sends. The screen-reader name goes out only while the Pop-up has no Headline:
 * with one, the first Headline names the dialog, and a name left in the hidden field must not override it.
 */
export const toPopupContentBody = (content: TPopupContent, languages: TLanguages): TPopupContent => ({
  accessibleName: popupHasHeadline(content) ? null : toOptionalTextBody(content.accessibleName, languages),
  sections: content.sections.map((section) => ({
    ...section,
    items: section.items.map((item) => toItemBody(item, languages)),
  })),
});

/** The Destination issues a Button's row shows: it opens the creative's Destination. */
const BUTTON_DESTINATION_ISSUES: ReadonlySet<string> = new Set([
  "survey_missing",
  "survey_not_allowed",
  "link_invalid",
]);

/**
 * The rows that show a red dot for the issues a Save or Publish flagged: each content problem's row, and
 * the Button's row for a problem with its Destination.
 */
export const getPopupErrorRowIds = (
  content: TPopupContent,
  defaultLanguage: string,
  flagged: readonly string[]
): string[] => {
  const rows = getPopupContentIssues(content, defaultLanguage).flatMap(({ issue, rowId }) =>
    rowId !== null && flagged.includes(issue) ? [rowId] : []
  );
  const button = getPopupItems(content).find(({ item }) => item.type === "button")?.item;
  if (button && flagged.some((issue) => BUTTON_DESTINATION_ISSUES.has(issue))) rows.push(button.id);
  return [...new Set(rows)];
};

/**
 * Which rule decides how often the Pop-up shows, for its read-only Recontact options card: the survey it
 * holds (its Recontact options), else the visit (closed, or its Button pressed, it stays closed).
 */
export type TPopupRecontactRule = "survey" | "button" | "neither";

export const getPopupRecontactRule = (content: TSections): TPopupRecontactRule => {
  if (popupHasSurveyItem(content)) return "survey";
  return popupHasButton(content) ? "button" : "neither";
};

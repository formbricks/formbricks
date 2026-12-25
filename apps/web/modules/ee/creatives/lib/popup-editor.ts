import type { CreativeTextRunZodType } from "@formbricks/api-v3-schemas";
import {
  type TPopupContent,
  type TPopupItem,
  type TPopupItemType,
  type TPopupSection,
  getPopupItems,
  isPopupNamed,
  isPopupTextOverLimit,
  popupHasButton,
  popupHasNamingHeadline,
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
  throw new Error("Unhandled Pop-up item type", { cause: type satisfies never });
};

/** A content item's fields other than its id and type, for a patch, per item type. */
export type TPopupItemPatch<T extends TPopupItem = TPopupItem> = T extends TPopupItem
  ? Partial<Omit<T, "id" | "type">>
  : never;

/**
 * The Sections with `patch` merged into the item `itemId`, as it is now: an upload that finishes after
 * other edits changes only its own field, and an item deleted meanwhile stays deleted.
 */
export const patchPopupItem = (
  sections: readonly TPopupSection[],
  itemId: string,
  patch: TPopupItemPatch
): TPopupSection[] =>
  sections.map((section) =>
    section.items.some((item) => item.id === itemId)
      ? {
          ...section,
          items: section.items.map((item) =>
            item.id === itemId ? ({ ...item, ...patch } as TPopupItem) : item
          ),
        }
      : section
  );

/** The Sections with `patch` merged into the Section `sectionId`, as it is now (`patchPopupItem`). */
export const patchPopupSection = (
  sections: readonly TPopupSection[],
  sectionId: string,
  patch: Partial<Omit<TPopupSection, "id" | "items">>
): TPopupSection[] =>
  sections.map((section) => (section.id === sectionId ? { ...section, ...patch } : section));

/**
 * The uploads started for each Image item and Section photo (a `target` id), so only the latest one's
 * file lands: an earlier upload that finishes after it, from a row closed and opened again meanwhile, is
 * dropped rather than replacing the newer file. One tracker serves the editor page, as an upload outlives
 * the row that started it.
 */
export const createPopupUploadTracker = () => {
  let lastAttempt = 0;
  const latestByTarget = new Map<string, number>();
  const attemptByUrl = new Map<string, number>();
  return {
    /** Runs `upload` as the target's latest attempt, remembering which attempt the URL it returns is. */
    track: async <T extends { url?: string }>(target: string, upload: () => Promise<T>): Promise<T> => {
      lastAttempt += 1;
      const attempt = lastAttempt;
      latestByTarget.set(target, attempt);
      const result = await upload();
      if (result.url) attemptByUrl.set(result.url, attempt);
      return result;
    },
    /** Turns down every upload still running for the target: the author chose something else meanwhile. */
    invalidate: (target: string): void => {
      lastAttempt += 1;
      latestByTarget.set(target, lastAttempt);
    },
    /** Whether `url` may land on the target: its latest upload's, or a file no tracked upload returned. */
    accepts: (target: string, url: string): boolean => {
      const attempt = attemptByUrl.get(url);
      return attempt === undefined || attempt === latestByTarget.get(target);
    },
  };
};

export const popupUploads = createPopupUploadTracker();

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

/**
 * Whether the Content tab shows "Name for screen readers": while no Headline filled in `language` names
 * the Pop-up, and while the field holds a name, so a stored name never sits hidden where it can't be
 * cleared.
 */
export const showsPopupAccessibleName = (
  content: Pick<TPopupContent, "sections" | "accessibleName">,
  language: string
): boolean =>
  !popupHasNamingHeadline(content, language) || !isBlank(readPopupText(content.accessibleName, language));

const isBlank = (value: string): boolean => value.trim() === "";

/** What a Pop-up's content must meet, beyond the Button's Destination: publish rules (spec §4) and caps. */
export type TPopupContentIssue =
  | "popup_content_missing"
  | "popup_name_missing"
  | "popup_survey_missing"
  | "popup_survey_not_allowed"
  | "popup_image_missing"
  | "popup_button_label_missing"
  | "popup_text_too_long"
  | "popup_translation_too_long";

/** The issues the server refuses in any status, a Draft's save included: a Text over its caps. */
export const POPUP_ALWAYS_ISSUES: ReadonlySet<TPopupContentIssue> = new Set([
  "popup_text_too_long",
  "popup_translation_too_long",
]);

/** What the content check knows beyond the content. */
export type TPopupIssueContext = Readonly<{
  /** The other languages the creative declares; a Text over its caps in one is the Language tab's. */
  otherLanguages?: readonly string[];
  /** Picked surveys that can no longer be held (Restricted, single-use, PIN-protected). */
  notAllowedSurveyIds?: readonly string[];
}>;

/**
 * The declared other languages in which some Text is over its caps, in declaration order. A blank
 * translation (only spaces) is never sent (`toTextMapBody`), so it never counts.
 */
export const getPopupOverLimitLanguages = (
  content: Pick<TPopupContent, "sections">,
  otherLanguages: readonly string[]
): string[] => {
  const texts = getPopupItems(content).flatMap(({ item }) => (item.type === "text" ? [item.text] : []));
  return otherLanguages.filter((code) =>
    texts.some((text) => {
      const runs = text[code] ?? [];
      return !runs.every((run) => isBlank(run.text)) && isPopupTextOverLimit(runs);
    })
  );
};

const getItemIssue = (
  item: TPopupItem,
  defaultLanguage: string,
  notAllowedSurveyIds: readonly string[]
): TPopupContentIssue | null => {
  if (item.type === "survey") {
    if (item.surveyId === null) return "popup_survey_missing";
    return notAllowedSurveyIds.includes(item.surveyId) ? "popup_survey_not_allowed" : null;
  }
  if (item.type === "image" && item.source === "upload" && item.url === null) return "popup_image_missing";
  if (item.type === "button" && isBlank(readPopupText(item.label, defaultLanguage))) {
    return "popup_button_label_missing";
  }
  if (item.type === "text" && isPopupTextOverLimit(readPopupRichText(item.text, defaultLanguage))) {
    return "popup_text_too_long";
  }
  return null;
};

/**
 * Each content problem with the row that shows its red dot: the item, the first Section for an empty
 * Pop-up, the first Headline for a missing name; `null` when the fix is outside the rows (the
 * screen-reader name field, the Language tab).
 */
export const getPopupContentIssues = (
  content: TPopupContent,
  defaultLanguage: string,
  { otherLanguages = [], notAllowedSurveyIds = [] }: TPopupIssueContext = {}
): { issue: TPopupContentIssue; rowId: string | null }[] => {
  const items = getPopupItems(content).map(({ item }) => item);
  const issues: { issue: TPopupContentIssue; rowId: string | null }[] = [];
  if (items.length === 0)
    issues.push({ issue: "popup_content_missing", rowId: content.sections[0]?.id ?? null });
  for (const item of items) {
    const issue = getItemIssue(item, defaultLanguage, notAllowedSurveyIds);
    if (issue) issues.push({ issue, rowId: item.id });
  }
  if (getPopupOverLimitLanguages(content, otherLanguages).length > 0) {
    issues.push({ issue: "popup_translation_too_long", rowId: null });
  }
  // The server's rule (`isPopupNamed`): a filled Headline, else the screen-reader name, which shows
  // while no Headline is filled.
  if (!isPopupNamed(content, defaultLanguage)) {
    const headline = items.find((item) => item.type === "headline");
    issues.push({ issue: "popup_name_missing", rowId: headline?.id ?? null });
  }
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
  const { type } = item;
  switch (type) {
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
  throw new Error("Unhandled Pop-up item type", { cause: type satisfies never });
};

/**
 * The `content` a save sends. The screen-reader name goes out as written: a filled Headline names the
 * dialog before it (the renderer reads the name only while no Headline is filled), so it never overrides
 * one, and it names the Pop-up in a language whose Headline is blank.
 */
export const toPopupContentBody = (content: TPopupContent, languages: TLanguages): TPopupContent => ({
  accessibleName: toOptionalTextBody(content.accessibleName, languages),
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
  flagged: readonly string[],
  context: TPopupIssueContext = {}
): string[] => {
  const rows = getPopupContentIssues(content, defaultLanguage, context).flatMap(({ issue, rowId }) =>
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

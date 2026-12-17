import type {
  PopupContentZodType,
  PopupItemZodType,
  PopupSectionZodType,
  PopupStylingZodType,
} from "@formbricks/api-v3-schemas";
import { POPUP_DEFAULT_WIDTH, POPUP_MAX_TEXT_LENGTH, POPUP_MAX_TEXT_RUNS } from "./popup-limits";

/**
 * The Pop-up creative's shape and the pure helpers every layer shares: what a create starts from, how
 * its content items are walked, and how the API shape maps to storage. Naming: "popup" here is always
 * the creative type, never the survey card a survey Destination opens in (`opensAs: "popup"`).
 *
 * API shape and storage (decided with the spec): a `survey` item's `surveyId` lives in
 * `Creative.surveyId` and `styling.brandKitId` in `Creative.brandKitId`, so the stored JSON holds
 * neither. `toStoredPopupContent` / `toStoredPopupStyling` strip them on write, `withPopupColumns` puts
 * them back on read, before the JSON is parsed with the API schemas.
 */

export type TPopupContent = PopupContentZodType;
export type TPopupSection = PopupSectionZodType;
export type TPopupItem = PopupItemZodType;
export type TPopupStyling = PopupStylingZodType;
export type TPopupItemType = TPopupItem["type"];

/** A Section's id the empty Pop-up starts with; ids only need to be unique within one creative. */
const FIRST_SECTION_ID = "section-1";

/** What a Pop-up created without `content` shows: one empty Section, no background, content centred. */
export const DEFAULT_POPUP_CONTENT: TPopupContent = {
  accessibleName: null,
  sections: [
    {
      id: FIRST_SECTION_ID,
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [],
    },
  ],
};

/**
 * Styling a Pop-up created without one starts from, `brandKitId` aside (the Workspace default kit,
 * resolved by the service): 480 px, the dark backdrop surveys default to, closed by a click on it.
 */
export const DEFAULT_POPUP_STYLING: Omit<TPopupStyling, "brandKitId"> = {
  width: POPUP_DEFAULT_WIDTH,
  overlay: "dark",
  overlayColor: null,
  overlayOpacity: null,
  closeOnClickOutside: true,
  theme: {
    customStyles: false,
    backgroundColor: null,
    textColor: null,
    borderColor: null,
    borderRadius: null,
    padding: { desktop: null, phone: null },
  },
};

/** Whether a click on the backdrop closes the Pop-up: never without a backdrop to click. */
export const getPopupClosesOnClickOutside = (
  styling: Pick<TPopupStyling, "overlay" | "closeOnClickOutside">
): boolean => styling.overlay !== "none" && styling.closeOnClickOutside;

/** One content item with where it sits, for `invalid_params` names (`content.sections[0].items[1]`). */
export type TLocatedPopupItem = Readonly<{
  item: TPopupItem;
  sectionIndex: number;
  itemIndex: number;
  path: string;
}>;

const getPopupItemPath = (sectionIndex: number, itemIndex: number): string =>
  `content.sections[${sectionIndex}].items[${itemIndex}]`;

/** Every content item of the Pop-up, top to bottom. */
export const getPopupItems = (content: Pick<TPopupContent, "sections">): TLocatedPopupItem[] =>
  content.sections.flatMap((section, sectionIndex) =>
    section.items.map((item, itemIndex) => ({
      item,
      sectionIndex,
      itemIndex,
      path: getPopupItemPath(sectionIndex, itemIndex),
    }))
  );

export const findPopupItem = <T extends TPopupItemType>(
  content: Pick<TPopupContent, "sections">,
  type: T
): Extract<TPopupItem, { type: T }> | null =>
  (getPopupItems(content).find(({ item }) => item.type === type)?.item as
    | Extract<TPopupItem, { type: T }>
    | undefined) ?? null;

/** The survey types a Survey item holds: Intercept surveys, which run on the customer's page. */
export const HELD_SURVEY_TYPES = ["app"] as const;

/** A Pop-up holds a survey (a Survey item) or opens a Destination (a Button), never both. */
export const popupHasSurveyItem = (content: Pick<TPopupContent, "sections">): boolean =>
  findPopupItem(content, "survey") !== null;

export const popupHasButton = (content: Pick<TPopupContent, "sections">): boolean =>
  findPopupItem(content, "button") !== null;

/** The survey the Survey item holds, `null` when it has none or no Survey item. */
export const getPopupHeldSurveyId = (content: Pick<TPopupContent, "sections">): string | null =>
  findPopupItem(content, "survey")?.surveyId ?? null;

const isBlankText = (value: string | undefined): boolean => value === undefined || value.trim() === "";

/** Whether a Headline filled in `language` names the dialog (a blank one doesn't: the renderer skips it). */
export const popupHasNamingHeadline = (content: Pick<TPopupContent, "sections">, language: string): boolean =>
  getPopupItems(content).some(({ item }) => item.type === "headline" && !isBlankText(item.text[language]));

/**
 * Whether screen readers have a name for the dialog in `language`: a filled Headline, else the accessible
 * name. The one rule the server's publish check and the editor both apply.
 */
export const isPopupNamed = (
  content: Pick<TPopupContent, "sections" | "accessibleName">,
  language: string
): boolean => popupHasNamingHeadline(content, language) || !isBlankText(content.accessibleName?.[language]);

/** A Text's characters in one language, summed over its runs. */
export const getPopupTextLength = (runs: readonly { text: string }[]): number =>
  runs.reduce((total, { text }) => total + text.length, 0);

/** Whether a Text in one language is over its caps: characters summed over its runs, or runs. */
export const isPopupTextOverLimit = (runs: readonly { text: string }[]): boolean =>
  getPopupTextLength(runs) > POPUP_MAX_TEXT_LENGTH || runs.length > POPUP_MAX_TEXT_RUNS;

/** One locale-keyed text of the Pop-up with its `invalid_params` path; `publish` when publishing needs it. */
export type TPopupTextMap = Readonly<{
  path: string;
  map: Record<string, unknown>;
  kind: "accessibleName" | "headline" | "text" | "buttonLabel" | "alt";
}>;

/** Every text map the Pop-up has right now, in order: the accessible name, then each item's. */
export const getPopupTextMaps = (content: TPopupContent): TPopupTextMap[] => {
  const maps: TPopupTextMap[] = [];
  if (content.accessibleName) {
    maps.push({ path: "content.accessibleName", map: content.accessibleName, kind: "accessibleName" });
  }
  for (const { item, path } of getPopupItems(content)) {
    if (item.type === "headline") maps.push({ path: `${path}.text`, map: item.text, kind: "headline" });
    if (item.type === "text") maps.push({ path: `${path}.text`, map: item.text, kind: "text" });
    if (item.type === "button") maps.push({ path: `${path}.label`, map: item.label, kind: "buttonLabel" });
    if (item.type === "image" && item.alt) maps.push({ path: `${path}.alt`, map: item.alt, kind: "alt" });
  }
  return maps;
};

/** Every uploaded file the Pop-up shows (Image items and Section photos), with its `invalid_params` path. */
export const getPopupUploadUrls = (content: TPopupContent): { path: string; url: string }[] => {
  const urls: { path: string; url: string }[] = [];
  content.sections.forEach((section, sectionIndex) => {
    if (section.background.type === "photo") {
      urls.push({ path: `content.sections[${sectionIndex}].background.url`, url: section.background.url });
    }
  });
  for (const { item, path } of getPopupItems(content)) {
    if (item.type === "image" && item.url !== null) urls.push({ path: `${path}.url`, url: item.url });
  }
  return urls;
};

type TStoredPopupItem =
  | Exclude<TPopupItem, { type: "survey" }>
  | Omit<Extract<TPopupItem, { type: "survey" }>, "surveyId" | "surveyName">;

/** A Pop-up's `content` as stored: its Survey item without the survey. */
export type TStoredPopupContent = Omit<TPopupContent, "sections"> & {
  sections: (Omit<TPopupSection, "items"> & { items: TStoredPopupItem[] })[];
};

/** A Pop-up's `styling` as stored: without its kit. */
export type TStoredPopupStyling = Omit<TPopupStyling, "brandKitId">;

/**
 * The content as stored: the Survey item without its survey, which lives in `Creative.surveyId`, and
 * without the survey's name, which a response carries read-only and a write ignores.
 */
export const toStoredPopupContent = (content: TPopupContent): TStoredPopupContent => ({
  ...content,
  sections: content.sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.type !== "survey") return item;
      const { surveyId: _surveyId, surveyName: _surveyName, ...stored } = item;
      return stored;
    }),
  })),
});

/**
 * The content as a response shows it: the Survey item names its survey (read-only `surveyName`), so a
 * client can show it without reading the survey. `null` when no survey is chosen.
 */
export const withPopupSurveyName = (content: TPopupContent, surveyName: string | null): TPopupContent => ({
  ...content,
  sections: content.sections.map((section) => ({
    ...section,
    items: section.items.map((item) =>
      item.type === "survey" ? { ...item, surveyName: item.surveyId === null ? null : surveyName } : item
    ),
  })),
});

/** The styling as stored: without the kit, which lives in `Creative.brandKitId`. */
export const toStoredPopupStyling = (styling: TPopupStyling): TStoredPopupStyling => {
  const { brandKitId: _brandKitId, ...stored } = styling;
  return stored;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A stored Pop-up's JSON in its API shape again: the Survey item gets the creative's survey back (a
 * Pop-up whose content has a Survey item holds `Creative.surveyId`; one with a Button opens it), and the
 * styling its kit. Anything that isn't the expected shape is returned as it is, for the schema to refuse.
 */
export const withPopupColumns = (
  stored: { content: unknown; styling: unknown },
  columns: { surveyId: string | null; brandKitId: string | null }
): { content: unknown; styling: unknown } => {
  const content =
    isRecord(stored.content) && Array.isArray(stored.content.sections)
      ? {
          ...stored.content,
          sections: stored.content.sections.map((section: unknown) =>
            isRecord(section) && Array.isArray(section.items)
              ? {
                  ...section,
                  items: section.items.map((item: unknown) =>
                    isRecord(item) && item.type === "survey" ? { ...item, surveyId: columns.surveyId } : item
                  ),
                }
              : section
          ),
        }
      : stored.content;
  const styling =
    isRecord(stored.styling) && columns.brandKitId !== null
      ? { ...stored.styling, brandKitId: columns.brandKitId }
      : stored.styling;
  return { content, styling };
};

/**
 * Whether a Pop-up's stored `content` has an item of `type`, read without parsing it: what a derived
 * status needs of a Pop-up another creative opens, the SQL twin's `jsonb_path_exists` in TypeScript.
 */
export const storedPopupHasItem = (content: unknown, type: "survey" | "button"): boolean =>
  isRecord(content) &&
  Array.isArray(content.sections) &&
  content.sections.some(
    (section: unknown) =>
      isRecord(section) &&
      Array.isArray(section.items) &&
      section.items.some((item: unknown) => isRecord(item) && item.type === type)
  );

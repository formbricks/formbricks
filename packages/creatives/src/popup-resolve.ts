import { type TVisitorLanguage, chooseLanguage } from "./language";
import {
  type TCreativePage,
  type TResolveSurvey,
  isWithinSchedule,
  matchesPage,
  resolve,
  toTime,
  withVisitorLanguage,
} from "./resolve";
import type {
  TCreativeDestination,
  TCreativeText,
  TCreativeTextRun,
  TPopupItemPayload,
  TPopupItemView,
  TPopupOpenerPayload,
  TPopupOpenerView,
  TPopupPayload,
  TPopupSectionBackground,
  TPopupSectionView,
  TPopupView,
} from "./types";

/**
 * Which Pop-ups a page shows, and a Pop-up's texts in the visitor's language. Kept apart from `resolve`,
 * which the old script bundles: none of this may reach its bundle (ADR 0108). The rules a Pop-up shares
 * with the other creatives (schedule, Show when, share of visitors, language) are `resolve`'s own helpers;
 * the loop and the text picking are repeated here rather than shared, because sharing them costs the old
 * script bytes it does not have.
 */

/** The Section backgrounds and content item types this script draws. Anything else skips the Pop-up. */
const SECTION_BACKGROUNDS: readonly string[] = [
  "none",
  "color",
  "photo",
] satisfies TPopupSectionBackground["type"][];
const ITEM_TYPES: readonly string[] = [
  "image",
  "headline",
  "text",
  "survey",
  "button",
] satisfies TPopupItemPayload["type"][];

export interface TResolvePopupsInput {
  /** The Targeting list's `data.popups`, newest first. */
  popups: readonly TPopupPayload[];
  /** The app surveys the SDK can open: a Pop-up whose survey is missing, or skipped for language, is not shown. */
  surveys: readonly TResolveSurvey[];
  page: TCreativePage;
  /** This visitor's share-of-visitors roll for a Pop-up, in [0, 100) (see `createShareRolls`). */
  getShareRoll: (popupId: string) => number;
  /** Told why each Pop-up left out is, for the debug panel. */
  onSkip?: (popupId: string, reason: TPopupSkipReason) => void;
}

/**
 * Why `resolvePopups` leaves a Pop-up out: it opens only from a creative's press, it is outside its
 * schedule, its survey can't be opened (or skips the site's language), the page doesn't match its Show on
 * and Show when, this script can't draw it, or the visitor fell outside its share of visitors.
 */
export type TPopupSkipReason = "creative" | "schedule" | "survey" | "page" | "unknown" | "share";

export interface TResolvePopupsResult {
  /** The Pop-ups that may open on their own on this page, in payload order (newest first). */
  popups: TPopupView[];
  /** The next start or end time still ahead, in epoch ms on the server's clock, or `null`. */
  nextChangeAt: number | null;
}

/** The app survey a Pop-up holds, else the one its Button opens in the website survey card. */
const getPopupSurveyId = ({ survey, destination }: TPopupPayload): string | null =>
  survey?.surveyId ??
  (destination?.type === "survey" && destination.opensAs === "popup" ? destination.surveyId : null);

/**
 * Whether a Pop-up's survey (held, or opened by its Button) can open: listed for the SDK, and not skipped
 * for the language the site set (the browser's never skips one). True for a Pop-up without one.
 */
const canOpenPopupSurvey = (
  popup: TPopupPayload,
  surveyIds: ReadonlySet<string>,
  language: TVisitorLanguage | undefined
): boolean => {
  const surveyId = getPopupSurveyId(popup);
  return (
    surveyId === null ||
    (surveyIds.has(surveyId) && chooseLanguage(popup.surveyLanguageMatch, false, language, "skip") !== null)
  );
};

/**
 * A Pop-up's texts in the visitor's language, or `null` when this script must not draw it: a Section
 * background, a content item or a Destination kind it doesn't know (the whole Pop-up, never in part), or
 * a Button with nothing to open. A missing, disabled or empty translation falls back to the default
 * language, text by text. Used on its own when a creative opens the Pop-up, which skips its show rules.
 */
export const getPopupView = (popup: TPopupPayload, visitor?: TVisitorLanguage): TPopupView | null => {
  const destination = popup.destination as { type: string; opensAs?: string } | null;
  if (
    destination &&
    destination.type !== "link" &&
    (destination.type !== "survey" || (destination.opensAs !== "popup" && destination.opensAs !== "newTab"))
  ) {
    return null;
  }

  const chosen = chooseLanguage(popup.languageMatch, popup.autoSelectLanguage, visitor, "fallback");
  const fallback = popup.defaultLanguage;
  const code = chosen && chosen !== "default" ? chosen : fallback;
  const pick = (text: TCreativeText | null | undefined): string => {
    const own = text?.[code];
    return own?.trim() ? own : (text?.[fallback] ?? "");
  };
  const pickRuns = (runs: Record<string, TCreativeTextRun[]>): TCreativeTextRun[] => {
    const own = runs[code] as TCreativeTextRun[] | undefined;
    return own?.some(({ text }) => text.trim()) ? own : (runs[fallback] ?? []);
  };

  const toItem = (item: TPopupItemPayload): TPopupItemView => {
    switch (item.type) {
      case "image":
        return { ...item, alt: pick(item.alt) };
      case "headline":
        return { ...item, text: pick(item.text) };
      case "text":
        return { id: item.id, type: "text", runs: pickRuns(item.text) };
      case "button":
        return { ...item, label: pick(item.label) };
      default:
        // A Survey item as it is; a Pop-up with an item type this script doesn't know is skipped before.
        return item;
    }
  };

  const sections: TPopupSectionView[] = [];
  let hasButton = false;
  for (const { items, ...section } of popup.content.sections) {
    if (
      !SECTION_BACKGROUNDS.includes(section.background.type) ||
      items.some(({ type }) => !ITEM_TYPES.includes(type))
    ) {
      return null;
    }
    hasButton ||= items.some(({ type }) => type === "button");
    sections.push({ ...section, items: items.map(toItem) });
  }
  if (hasButton && !popup.destination) return null;

  return {
    id: popup.id,
    type: "popup",
    language: code,
    sections,
    accessibleName: pick(popup.accessibleName) || null,
    closeLabel: pick(popup.labels.close) || undefined,
    style: popup.style,
    closeOnClickOutside: popup.closeOnClickOutside,
    survey: popup.survey,
    destination: popup.destination && withVisitorLanguage(popup.destination, visitor),
  };
};

/**
 * Decides which Pop-ups may open on their own on this page right now (spec 8.1, the rules a Banner
 * follows: schedule, page view or action, Show when, share of visitors), and when that can next change.
 * A Pop-up opened only by a creative (`showOn: "creative"`) never is. A Pop-up whose survey (held, or
 * opened by its Button) the SDK can't open, or skips for the language the site set, is left out. The
 * held survey's own Display options, cooldown and segment are the SDK's to apply; so is picking one.
 */
export const resolvePopups = ({
  popups,
  surveys,
  page,
  getShareRoll,
  onSkip,
}: TResolvePopupsInput): TResolvePopupsResult => {
  const surveyIds = new Set(surveys.map(({ id }) => id));
  const shown: TPopupView[] = [];
  let nextChangeAt: number | null = null;

  for (const popup of popups) {
    if (popup.showOn === "creative") {
      onSkip?.(popup.id, "creative");
      continue;
    }
    const startAt = toTime(popup.startAt);
    const endAt = toTime(popup.endAt);
    // `nextChangeAt` is itself still ahead, so this keeps the earliest boundary of every Pop-up.
    const ahead: number[] = [nextChangeAt, startAt, endAt].filter(
      (time): time is number => time !== null && time > page.now
    );
    nextChangeAt = ahead.length > 0 ? Math.min(...ahead) : null;

    const view = getPopupView(popup, page.language);
    let skip: TPopupSkipReason | null = null;
    if (!isWithinSchedule(startAt, endAt, page.now)) skip = "schedule";
    else if (!canOpenPopupSurvey(popup, surveyIds, page.language)) skip = "survey";
    else if (!matchesPage(popup, page)) skip = "page";
    else if (!view) skip = "unknown";
    // Last, so a visitor is only ever rolled for a Pop-up that would otherwise show.
    else if (popup.displayPercentage !== null && getShareRoll(popup.id) >= popup.displayPercentage) {
      skip = "share";
    }
    if (skip || !view) {
      onSkip?.(popup.id, skip ?? "unknown");
      continue;
    }

    shown.push(view);
  }

  return { popups: shown, nextChangeAt };
};

export interface TResolvePopupOpenersInput extends Omit<TResolvePopupsInput, "getShareRoll"> {
  /** The Targeting list's `data.popupOpeners`, newest first. */
  openers: readonly TPopupOpenerPayload[];
  /** This visitor's share-of-visitors roll for an opener, in [0, 100) (see `createShareRolls`). */
  getShareRoll: (creativeId: string) => number;
}

export interface TResolvePopupOpenersResult {
  /** The openers the page shows, in payload order (newest first). */
  openers: TPopupOpenerView[];
  /** The next start or end time still ahead, of an opener or of a Pop-up one opens, or `null`. */
  nextChangeAt: number | null;
}

/** What `resolve` decides an opener with: a Destination it knows. The opener gets its own back. */
const STAND_IN_DESTINATION: TCreativeDestination = { type: "link", url: "" };

/**
 * Which creatives that open a Pop-up the page shows (spec 8.2): the creative's own rules, as `resolve`
 * applies them to any creative, and a Pop-up its press can open: in the list (it is Active), within its
 * schedule, drawable by this script, and with the survey it holds or its Button opens listed and not
 * skipped for the language the site set. The Pop-up's Show on, Show when, share of visitors and delay
 * never apply: a press always opens it.
 */
export const resolvePopupOpeners = ({
  openers,
  popups,
  surveys,
  page,
  getShareRoll,
}: TResolvePopupOpenersInput): TResolvePopupOpenersResult => {
  const surveyIds = new Set(surveys.map(({ id }) => id));
  const boundaries: number[] = [];
  const canOpen = (opener: TPopupOpenerPayload): boolean => {
    const popup = popups.find(({ id }) => id === opener.destination.popupId);
    if (!popup) return false;
    const startAt = toTime(popup.startAt);
    const endAt = toTime(popup.endAt);
    for (const time of [startAt, endAt]) if (time !== null && time > page.now) boundaries.push(time);
    return (
      isWithinSchedule(startAt, endAt, page.now) &&
      canOpenPopupSurvey(popup, surveyIds, page.language) &&
      getPopupView(popup, page.language) !== null
    );
  };

  // An opener whose Destination kind this script doesn't know is skipped, as `resolve` skips one.
  const candidates = openers.filter(
    (opener) => (opener.destination as { type: string } | null)?.type === "popup" && canOpen(opener)
  );
  const { creatives, nextChangeAt } = resolve({
    creatives: candidates.map((opener) => ({ ...opener, destination: STAND_IN_DESTINATION })),
    surveys,
    page,
    getShareRoll,
  });
  if (nextChangeAt !== null) boundaries.push(nextChangeAt);

  return {
    openers: creatives.flatMap((view) => {
      const opener = candidates.find(({ id }) => id === view.id);
      return opener ? [{ ...view, destination: opener.destination }] : [];
    }),
    nextChangeAt: boundaries.length > 0 ? Math.min(...boundaries) : null,
  };
};

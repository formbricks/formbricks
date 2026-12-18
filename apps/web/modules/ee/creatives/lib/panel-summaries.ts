import type { TCreativeStyle, TPopupStyle } from "@formbricks/creatives";
import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TShowConditions } from "@formbricks/types/show-conditions";
import { isShowConditionGroup } from "@formbricks/types/show-conditions-evaluate";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { toCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import { getOriginalFileNameFromUrl } from "@/modules/storage/url-helpers";
import { getOverlayTab } from "@/modules/ui/components/overlay-settings/lib/utils";
import { getBannerPlainText } from "./banner-text";
import type { TCreativeColorKey } from "./creative";
import type { TCreativeDestinationForm } from "./editor-form";
import type { TPopupItem, TPopupSection } from "./popup";
import { readPopupRichText, readPopupText } from "./popup-editor";
import {
  type TBannerPlacement,
  type TCreativeDevice,
  type TCreativeStylingForm,
  type TFeedbackButtonPlacement,
  type TPopupStylingForm,
  getDevicePlacement,
  getOwnColor,
} from "./styling-form";

/*
 * What a folded editor panel says about its values (`EditorPanel`'s `fold.summary`). Each one describes
 * what the preview draws, so it follows the appearance and device being edited. The components turn
 * these into literal `t()` keys, which the i18n scanner needs.
 */

const COLOR_KEYS: readonly TCreativeColorKey[] = ["backgroundColor", "textColor", "borderColor"];

export type TColorsSummary =
  | { kind: "lookAndFeel" }
  | { kind: "colors"; background: string; text: string; border: string | null; ownCount: number };

export const getColorsSummary = (
  styling: TCreativeStylingForm,
  style: TCreativeStyle,
  appearance: TStylingAppearance
): TColorsSummary => {
  if (!styling.theme.customStyles) return { kind: "lookAndFeel" };
  const { backgroundColor, textColor, borderColor } = style.element[appearance];
  return {
    kind: "colors",
    background: backgroundColor,
    text: textColor,
    border: borderColor,
    ownCount: COLOR_KEYS.filter((key) => getOwnColor(styling.theme, key, appearance) !== null).length,
  };
};

export type TShapeSummary =
  | { kind: "lookAndFeel" }
  | { kind: "shape"; pageFont: boolean; fontSize: number; borderRadius: number | null };

export const getShapeSummary = (
  styling: TCreativeStylingForm,
  style: TCreativeStyle,
  device: TCreativeDevice
): TShapeSummary =>
  styling.theme.customStyles
    ? {
        kind: "shape",
        pageFont: style.pageFont,
        fontSize: style.element[device].fontSize,
        // A banner's bar has no corner radius to set.
        borderRadius: styling.type === "feedbackButton" ? style.element.borderRadius : null,
      }
    : { kind: "lookAndFeel" };

/** A Pop-up's Colors card: the frame's colours, which its brand kit gives while custom styles are off. */
export const getPopupColorsSummary = (
  styling: TPopupStylingForm,
  style: TPopupStyle,
  appearance: TStylingAppearance
): TColorsSummary => {
  if (!styling.theme.customStyles) return { kind: "lookAndFeel" };
  const { backgroundColor, textColor, borderColor } = style.frame[appearance];
  return {
    kind: "colors",
    background: backgroundColor,
    text: textColor,
    border: borderColor,
    ownCount: COLOR_KEYS.filter((key) => getOwnColor(styling.theme, key, appearance) !== null).length,
  };
};

export type TPopupShapeSummary =
  | { kind: "lookAndFeel" }
  | { kind: "shape"; borderRadius: number; padding: number };

/** A Pop-up's Shape & size card: its corners and the device's padding, as the preview draws them. */
export const getPopupShapeSummary = (
  styling: TPopupStylingForm,
  style: TPopupStyle,
  device: TCreativeDevice
): TPopupShapeSummary =>
  styling.theme.customStyles
    ? { kind: "shape", borderRadius: style.frame.borderRadius, padding: style.frame.padding[device] }
    : { kind: "lookAndFeel" };

/** A Pop-up's Layout card: its width and backdrop, which apply with custom styles on or off. */
export type TPopupLayoutSummary = Readonly<{
  width: number;
  overlay: "none" | "light" | "dark" | "custom";
}>;

export const getPopupLayoutSummary = (styling: TPopupStylingForm): TPopupLayoutSummary => ({
  width: styling.width,
  overlay: getOverlayTab(styling),
});

export type TPositionSummary =
  | {
      kind: "feedbackButton";
      edge: TFeedbackButtonPlacement["edge"];
      offset: number;
      ownPhonePosition: boolean;
    }
  | {
      kind: "banner";
      edge: TBannerPlacement["placement"];
      layout: TBannerPlacement["layout"];
      ownPhonePosition: boolean;
    };

/** Position applies whether or not custom styles are on, so it never reads "Appearance". */
export const getPositionSummary = (
  styling: TCreativeStylingForm,
  device: TCreativeDevice
): TPositionSummary => {
  // On phone the summary already shows the phone's own placement; on desktop it would stay hidden.
  const ownPhonePosition = device === "desktop" && styling.position.phone !== null;
  if (styling.type === "feedbackButton") {
    const { edge, offset } = getDevicePlacement(styling.position, device);
    return { kind: "feedbackButton", edge, offset, ownPhonePosition };
  }
  const { placement, layout } = getDevicePlacement(styling.position, device);
  return { kind: "banner", edge: placement, layout, ownPhonePosition };
};

export type TCustomCssSummary =
  | { kind: "off" }
  | { kind: "empty" }
  | { kind: "lines"; light: number; dark: number };

const countLines = (css: string): number => css.split("\n").filter((line) => line.trim() !== "").length;

export const getCustomCssSummary = (
  source: TCustomCssInput | null | undefined,
  customStyles: boolean
): TCustomCssSummary => {
  if (!customStyles) return { kind: "off" };
  const draft = toCustomCssDraft(source);
  const light = countLines(draft.light);
  const dark = countLines(draft.dark);
  return light === 0 && dark === 0 ? { kind: "empty" } : { kind: "lines", light, dark };
};

/** The Show when conditions an author wrote, counted through nested groups. */
export const countShowConditions = (conditions: TShowConditions): number =>
  conditions === null
    ? 0
    : conditions.conditions.reduce(
        (count, item) => count + (isShowConditionGroup(item) ? countShowConditions(item) : 1),
        0
      );

const SCHEDULE_SUMMARY_FORMAT: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** The Schedule picker's format, without the year when it is the current one, so the header stays short. */
export const getScheduleSummaryFormat = (date: Date, now: Date): Intl.DateTimeFormatOptions =>
  date.getFullYear() === now.getFullYear()
    ? SCHEDULE_SUMMARY_FORMAT
    : { ...SCHEDULE_SUMMARY_FORMAT, year: "numeric" };

/** A closed Section row of a Pop-up: its background and where its content sits. */
export type TPopupSectionSummary = Readonly<{
  background: TPopupSection["background"]["type"];
  contentPosition: TPopupSection["contentPosition"];
}>;

export const getPopupSectionSummary = (section: TPopupSection): TPopupSectionSummary => ({
  background: section.background.type,
  contentPosition: section.contentPosition,
});

/** What a Button leads to, as its closed row names it. */
export type TPopupButtonTarget =
  | { kind: "survey"; name: string | null }
  | { kind: "link"; url: string }
  | { kind: "popup" }
  | { kind: "none" };

/** A closed content item row of a Pop-up. `text` is empty while nothing is written yet. */
export type TPopupItemSummary =
  | { kind: "brandKitLogo" }
  | { kind: "upload"; fileName: string | null }
  | { kind: "text"; text: string }
  | { kind: "survey"; name: string | null }
  | { kind: "button"; label: string; target: TPopupButtonTarget };

const MAX_SUMMARY_LENGTH = 120;

/** The first line of a text, cut short: a closed row shows one line. */
const toSummaryLine = (text: string): string =>
  (text.split("\n").find((line) => line.trim() !== "") ?? "").trim().slice(0, MAX_SUMMARY_LENGTH);

const toButtonTarget = (
  destination: TCreativeDestinationForm,
  surveyName: (surveyId: string) => string | null
): TPopupButtonTarget => {
  if (destination.type === "survey") {
    return destination.surveyId
      ? { kind: "survey", name: surveyName(destination.surveyId) }
      : { kind: "none" };
  }
  if (destination.type === "popup") return { kind: "popup" };
  const url = destination.url.trim();
  return url ? { kind: "link", url } : { kind: "none" };
};

/**
 * One line about a Pop-up's content item, in the language the Content tab edits: an Image's source or
 * file name, a Headline's or Text's words, the Survey's name, a Button's label and where it leads.
 */
export const getPopupItemSummary = (
  item: TPopupItem,
  {
    language,
    destination,
    surveyName,
  }: Readonly<{
    language: string;
    /** The creative's Destination, which a Button opens. */
    destination: TCreativeDestinationForm;
    /** A survey's name, when the editor knows it. */
    surveyName: (surveyId: string) => string | null;
  }>
): TPopupItemSummary => {
  switch (item.type) {
    case "image":
      if (item.source === "brandKitLogo") return { kind: "brandKitLogo" };
      return { kind: "upload", fileName: item.url ? getOriginalFileNameFromUrl(item.url) || null : null };
    case "headline":
      return { kind: "text", text: toSummaryLine(readPopupText(item.text, language)) };
    case "text":
      return {
        kind: "text",
        text: toSummaryLine(getBannerPlainText(readPopupRichText(item.text, language))),
      };
    case "survey":
      return { kind: "survey", name: item.surveyId ? surveyName(item.surveyId) : null };
    case "button":
      return {
        kind: "button",
        label: toSummaryLine(readPopupText(item.label, language)),
        target: toButtonTarget(destination, surveyName),
      };
  }
};

import type { TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import type { TShowConditions } from "@formbricks/types/show-conditions";

/**
 * The delivery contract (ENG-3994): what the environment payload tells the web SDK about each creative.
 *
 * `GET /api/v1/client/{workspaceId}/environment` answers `{ data: { data, expiresAt, serverTime } }`.
 * `data.creatives` is present only when the workspace has at least one deliverable creative, so SDKs and
 * cached states from before creatives never see the key. A creative is deliverable while it is
 * published and not paused, closed or archived by its author, its end time has not passed, and its
 * Destination survey (if any) is Active. Its start time is NOT applied on the server: the payload is
 * cached for a minute and kept by the SDK for up to an hour, so the SDK decides the schedule to the
 * minute on its own clock, corrected by `serverTime` (see `getClockOffset`).
 *
 * Texts are keyed by locale code, exactly as the v3 API stores them. Everything here is plain JSON.
 */

export type TCreativeType = "feedbackButton" | "banner";

/** Plain text per locale code. Always holds the creative's `defaultLanguage`. */
export type TCreativeText = Record<string, string>;

/**
 * A language a creative's texts are written in (ENG-4003), in the shape survey languages have in the same
 * payload, so one matcher reads both. `alias` is the workspace language's alias, matched like a code.
 * A disabled language is never picked; its visitors get the default language.
 */
export interface TCreativeLanguage {
  default: boolean;
  enabled: boolean;
  language: { code: string; alias: string | null };
}

/**
 * A list of languages precomputed by the server for matching a visitor's language on the page, so the SDK
 * decides at once without the canonical language table the full matcher (`resolveSurveyLanguage` in
 * `@formbricks/i18n-utils`) carries. Each value is what that matcher answers: a stored code, or
 * `"default"` for the default language. Both maps are empty when there is one language: it is always
 * the one shown.
 *
 * - `keys`: a requested code as the matcher compares it (lowercase, `_` as `-`, no `;q=`) → its match:
 *   every stored code, alias and canonical-table spelling that matches one of the languages by code,
 *   alias or canonical equivalence (the matcher's tiers 1–3).
 * - `bases`: a base language, `language` or `language-script` lowercase as `Intl.Locale` reads a tag
 *   (`de`, `zh-hant`; Chinese takes its likely script) → the match for any other tag of that language
 *   (`de-AT` reaches `de-DE`: tier 4).
 */
export interface TLanguageMatch {
  keys: Record<string, string>;
  bases: Record<string, string>;
}

/** One stretch of banner text with the same formatting. Never HTML. */
export interface TCreativeTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** `https://`, `http://`, `mailto:`, `tel:` or a root-relative path. */
  href?: string;
}

export type TCreativeIcon = "messageSquare" | "messageCircle" | "megaphone" | "sparkles";

/** A feedback button's edge, plus its offset along that edge in percent (from the top, or the left). */
export interface TFeedbackButtonPlacement {
  edge: "left" | "right" | "bottom";
  offset: number;
}

export type TBannerPlacement =
  | { placement: "top"; layout: "inPage" | "overlay" }
  | { placement: "bottom"; layout: "overlay" };

/** Desktop placement, plus the one used below 768 px viewport width (`null` keeps the desktop one). */
export interface TCreativePosition<TPlacement> {
  desktop: TPlacement;
  phone: TPlacement | null;
}

/**
 * What pressing a creative opens.
 * - An app survey opens as a popup. It is always in the same payload's `data.surveys`, even when it is
 *   not among the newest app surveys sent, and is sent with `triggers: []` when only creatives open it.
 * - A link survey opens its public link in a new tab, with `?creativeId=` added, and `lang=` with the
 *   language the site set (`setLanguage`), if any; the link page falls back as it always does.
 * - A link opens as given, in a new tab.
 */
export type TCreativeDestination =
  | { type: "survey"; surveyId: string; opensAs: "popup" }
  | { type: "survey"; surveyId: string; opensAs: "newTab"; url: string }
  | { type: "link"; url: string };

interface TCreativePayloadBase {
  id: string;
  /** The locale code the texts fall back to. */
  defaultLanguage: string;
  /**
   * Every language the texts are written in, the default first (ENG-4003). A visitor's language is
   * matched against them as the SDK matches a survey's languages; a visitor whose language is missing
   * or disabled, or whose translation of a text is empty, sees the default language.
   */
  languages: TCreativeLanguage[];
  /** `languages` precomputed for matching on the page: picks the texts' language. */
  languageMatch: TLanguageMatch;
  /**
   * The popup Destination survey's languages, precomputed the same way: a creative whose survey the
   * visitor's language would skip is hidden. `null` for any other Destination.
   */
  surveyLanguageMatch: TLanguageMatch | null;
  /**
   * Whether the browser's languages pick the texts' language when the site set none with `setLanguage`:
   * the creative's own "Use browser language by default" setting (ENG-6871). A popup survey still picks
   * its own language with its own setting.
   */
  autoSelectLanguage: boolean;
  /** The look, computed by the server and only applied by the SDK (ENG-3998). */
  style: TCreativeStyle;
  /** `null` only for a banner without a button. */
  destination: TCreativeDestination | null;
  showOn: "pageView" | "action";
  /** Names of the actions that show it when `showOn` is `action`, as survey triggers name them. */
  triggers: string[];
  /** Show when (`ZShowConditions`, shared with surveys); `null` always passes. */
  conditions: TShowConditions;
  /** Share of visitors in percent; `null` shows it to everyone. */
  displayPercentage: number | null;
  /** ISO instants; `null` is unbounded. */
  startAt: string | null;
  endAt: string | null;
}

export interface TFeedbackButtonPayload extends TCreativePayloadBase {
  type: "feedbackButton";
  content: { label: TCreativeText; icon: TCreativeIcon | null };
  position: TCreativePosition<TFeedbackButtonPlacement>;
}

export interface TBannerPayload extends TCreativePayloadBase {
  type: "banner";
  content: {
    message: Record<string, TCreativeTextRun[]>;
    button: { label: TCreativeText } | null;
    dismissible: boolean;
    accessibleName: TCreativeText | null;
  };
  /**
   * The texts the SDK draws that the author doesn't write (ENG-4003), in every language a visitor can
   * get (the default and the enabled ones), filled in by the server: `siteNotice`, the region name when
   * `accessibleName` is null, and `dismiss`, the Dismiss control's name.
   */
  labels: { siteNotice: TCreativeText; dismiss: TCreativeText };
  position: TCreativePosition<TBannerPlacement>;
}

/** One entry of the environment payload's `data.creatives`. */
export type TCreativePayload = TFeedbackButtonPayload | TBannerPayload;

/**
 * A Pop-up a Feedback button or a Banner opens: its id in the same list's `data.popups`. Never in
 * `TCreativeDestination`, which the old script reads: only `data.popupOpeners` carries it (ADR 0108).
 */
export interface TCreativePopupDestination {
  type: "popup";
  popupId: string;
}

/** `T` (each member of a union on its own) opening a Pop-up. */
type TOpeningPopup<T> = T extends unknown
  ? Omit<T, "destination"> & { destination: TCreativePopupDestination }
  : never;

/**
 * One entry of the Targeting list's `data.popupOpeners` (ADR 0108): a Feedback button or a Banner whose
 * Destination is a Pop-up. Never in `data.creatives`, never in `/environment`. `surveyLanguageMatch` is
 * the languages of the survey its Pop-up holds; whether it hides because its Pop-up's survey would be
 * skipped is read from that Pop-up's own (`resolvePopupOpeners`), which also covers a Button's survey.
 */
export type TPopupOpenerPayload = TOpeningPopup<TCreativePayload>;

/**
 * A colour an author picked for a Section or a content background, `#rrggbb`. `dark` applies in the
 * visitor's dark appearance; without one the light value stays.
 */
export interface TPopupColor {
  light: string;
  dark?: string | null;
}

export type TPopupSectionBackground =
  | { type: "none" }
  | { type: "color"; color: TPopupColor }
  /** A photo that fills the Section behind its content, cropped from its centre. Decorative. */
  | { type: "photo"; url: string };

/**
 * A content item as delivered. Image URLs are absolute and resolved: a "Brand kit logo" Image carries
 * the kit's logo, and one whose kit has no logo is left out by the server.
 */
export type TPopupItemPayload =
  | {
      id: string;
      type: "image";
      url: string;
      /** Small 25 %, Medium 50 %, Full 100 % of the content width. */
      width: "small" | "medium" | "full";
      /** The text alternative; `null` (or empty in a language) makes the image decorative. */
      alt: TCreativeText | null;
      /** A "Brand kit logo" Image: drawn on the kit logo's background colour (`style.logoBackground`). */
      logo?: boolean;
    }
  | { id: string; type: "headline"; text: TCreativeText }
  | { id: string; type: "text"; text: Record<string, TCreativeTextRun[]> }
  /** Where the survey the Pop-up holds shows: the shell mounts it into the Pop-up's survey slot. */
  | { id: string; type: "survey" }
  | { id: string; type: "button"; label: TCreativeText };

export interface TPopupSectionPayload {
  id: string;
  background: TPopupSectionBackground;
  /** Where the content sits; text is centred in the middle and left-aligned otherwise. */
  contentPosition: "left" | "middle" | "right";
  /** A colour behind the items only (a card on a photo); `null` for none. */
  contentBackground: TPopupColor | null;
  items: TPopupItemPayload[];
}

/** The look of the Headline or the Text items: colour per appearance, `#rrggbb`, and size in px. */
export interface TPopupTextStyle {
  light: string;
  dark: string;
  fontSize: number;
  fontWeight: number;
}

/** A Section's Headline and Text colours, `[light, dark]`, fitted to what that Section's content sits on. */
export interface TPopupSectionText {
  headline: [light: string, dark: string];
  text: [light: string, dark: string];
}

/**
 * A Pop-up's look, computed by the server from the Pop-up's own brand kit and its custom styles, and only
 * applied by `renderPopup`. Everything is px, `#rrggbb` or `rgba()`.
 *
 * Part of the drawing contract (ADR 0110), like `TPopupView`: change it add-only, with new fields
 * optional. A page can run a web shell from an earlier build (the CDN keeps `web.umd.cjs` for 30 days)
 * with the newest drawing file, and that file must still draw what the older shell hands it.
 */
export interface TPopupStyle {
  /** The dialog's width in px (320 to 1,200); never wider than the viewport less a margin. */
  width: number;
  /** The backdrop's colour, `rgba()`; `null` for no backdrop, which also makes the Pop-up not modal. */
  overlay: string | null;
  /** The frame: the survey card's look from the kit, or the custom styles. `borderColor: null`: no border. */
  frame: {
    light: TCreativeColors;
    dark: TCreativeColors;
    borderRadius: number;
    /** Space around the content of each Section, and inside a content background, per device. */
    padding: { desktop: number; phone: number };
  };
  headline: TPopupTextStyle;
  text: TPopupTextStyle;
  /** The Button: always the kit's survey button. */
  button: TCreativeElementStyle;
  /** `true`: the host page's font (Page font). `false`: the survey font. */
  pageFont: boolean;
  /** The Pop-up's own CSS, scoped to `.fb-creative-popup`; `null` when it has none or custom styles are off. */
  customCss: TCreativeCustomCss | null;
  /**
   * Per Section, in order: Headline and Text colours fitted to a Section colour or content background they
   * sit on (WCAG AA), where the kit's would not read; `null` (or absent) keeps `headline` and `text`.
   */
  sectionText?: (TPopupSectionText | null)[];
  /**
   * The scrollbar's colour, `#rrggbb`: the kit's brand colour, the same in dark, as in the survey; absent
   * for the browser's own scrollbar.
   */
  scrollbarColor?: string;
  /** The kit logo's background colour, `#rrggbb`, behind each "Brand kit logo" Image; absent for none. */
  logoBackground?: string;
}

/**
 * One entry of the Targeting list's `data.popups` (ADR 0108): never in `data.creatives`, never in
 * `/environment`, so only the web shell with SDK Core draws Pop-ups.
 */
export interface TPopupPayload extends Omit<TCreativePayloadBase, "style" | "showOn"> {
  type: "popup";
  content: { sections: TPopupSectionPayload[] };
  /** The dialog's name when the Pop-up has no Headline; the first Headline names it otherwise. */
  accessibleName: TCreativeText | null;
  /** The words the author doesn't write, in every language a visitor can get: the X's name. */
  labels: { close: TCreativeText };
  style: TPopupStyle;
  /**
   * The survey the Pop-up holds (its Survey item), with the look to draw it in: the Pop-up kit's
   * resolved styling and compiled CSS, which replace the survey's own. `null` without a Survey item.
   * `surveyLanguageMatch` is this survey's then; otherwise the Button's popup survey's, as for a Banner.
   */
  survey: { surveyId: string; look: TSurveyRendererLook } | null;
  /** Seconds between the moment it may show and the moment it shows; `0` for none. */
  delaySeconds: number;
  /** `creative`: only when a Feedback button or a Banner opens it. */
  showOn: "pageView" | "action" | "creative";
  /** Whether a click on the backdrop closes it; never without a backdrop (`style.overlay: null`). */
  closeOnClickOutside: boolean;
  /** The Button's Destination; `null` without a Button. */
  destination: TCreativeDestination | null;
}

/** An element's colours in one appearance, `#rrggbb`. `borderColor: null` draws no border. */
export interface TCreativeColors {
  backgroundColor: string;
  textColor: string;
  borderColor: string | null;
}

/** An element's size on one device, in px. */
export interface TCreativeSize {
  fontSize: number;
  paddingX: number;
  paddingY: number;
}

/**
 * How one element of a creative looks, ready to apply: colours per appearance (light, dark), sizes per
 * device (desktop, and phone below 768 px viewport width). Everything is px or `#rrggbb`; nothing here
 * needs the workspace styling or the creative's custom styles any more.
 */
export interface TCreativeElementStyle {
  light: TCreativeColors;
  dark: TCreativeColors;
  desktop: TCreativeSize;
  phone: TCreativeSize;
  borderRadius: number;
  fontWeight: number;
}

/**
 * Compiled Custom CSS of one creative, scoped to its root element (`.fb-creative-button` or
 * `.fb-creative-banner`), every declaration `!important`, wrapped in the `fb-survey` (light) and
 * `fb-survey-dark` layers, dark rules keyed on the root's `data-appearance="dark"`. Third-party loads are
 * already stripped. Absent keys mean no CSS for that appearance.
 */
export interface TCreativeCustomCss {
  light?: string;
  dark?: string;
}

/**
 * A creative's look (ENG-3998), computed by the server from the workspace Look & Feel and the creative's
 * custom styles: a feedback button starts from the survey button, a banner from the survey card with the
 * survey button inside. The SDK only applies it.
 */
export interface TCreativeStyle {
  /** The feedback button itself, or the banner's bar. */
  element: TCreativeElementStyle;
  /** The banner's button, which always looks like the survey button; `null` for a feedback button. */
  button: TCreativeElementStyle | null;
  /** `true`: the host page's font (Page font). `false`: the survey font. */
  pageFont: boolean;
  /** The creative's own CSS; `null` when it has none or its custom styles are off. */
  customCss: TCreativeCustomCss | null;
}

/** A creative `resolve` decided to show, with its texts picked: what `render` draws. */
export interface TFeedbackButtonView {
  id: string;
  type: "feedbackButton";
  label: string;
  icon: TCreativeIcon | null;
  position: TCreativePosition<TFeedbackButtonPlacement>;
  style: TCreativeStyle;
  destination: TCreativeDestination;
}

export interface TBannerView {
  id: string;
  type: "banner";
  message: TCreativeTextRun[];
  buttonLabel: string | null;
  dismissible: boolean;
  /** The region's name; `null` draws "Site notice" in English (a view built without labels). */
  accessibleName: string | null;
  /** The Dismiss control's name; absent draws "Dismiss" in English (a view built without labels). */
  dismissLabel?: string;
  position: TCreativePosition<TBannerPlacement>;
  style: TCreativeStyle;
  destination: TCreativeDestination | null;
}

export type TCreativeView = TFeedbackButtonView | TBannerView;

/** A creative that opens a Pop-up, as `resolvePopupOpeners` decided to show it. */
export type TPopupOpenerView = TOpeningPopup<TCreativeView>;

/** What `render` draws: it never reads the Destination, so an opener draws as any creative. */
export type TDrawnCreativeView = TCreativeView | TPopupOpenerView;

/** A content item with its texts picked: what `renderPopup` draws. */
export type TPopupItemView =
  | {
      id: string;
      type: "image";
      url: string;
      width: "small" | "medium" | "full";
      /** Empty: the image is decorative. */
      alt: string;
      /** A "Brand kit logo" Image. */
      logo?: boolean;
    }
  | { id: string; type: "headline"; text: string }
  | { id: string; type: "text"; runs: TCreativeTextRun[] }
  | { id: string; type: "survey" }
  | { id: string; type: "button"; label: string };

export interface TPopupSectionView extends Omit<TPopupSectionPayload, "items"> {
  items: TPopupItemView[];
}

/**
 * A Pop-up with its texts picked (`getPopupView`, `resolvePopups`): what `renderPopup` draws.
 *
 * The drawing contract (ADR 0110): `renderPopup`, `loadPopupImages`, this view and everything in it
 * (`TPopupStyle`, the item and Section views) change add-only, with new fields optional. The drawing
 * file has one fixed name, so a web shell from an earlier build, still cached for up to 30 days, loads
 * the newest file: that file must keep drawing the view the older shell builds, and never rename, remove
 * or repurpose a field.
 */
export interface TPopupView {
  id: string;
  type: "popup";
  /** The language its texts are in, for the dialog's `lang`; absent from an earlier shell. */
  language?: string;
  sections: TPopupSectionView[];
  /** The dialog's name when it has no Headline; `null` for none. */
  accessibleName: string | null;
  /** The X's name; absent names it "Close" in English (a view built without labels). */
  closeLabel?: string;
  style: TPopupStyle;
  closeOnClickOutside: boolean;
  survey: TPopupPayload["survey"];
  destination: TCreativeDestination | null;
}

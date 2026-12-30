import type { TCreativePayload, TPopupOpenerPayload, TPopupPayload } from "@formbricks/creatives";
import type { TShowConditions } from "@formbricks/types/show-conditions";

type TJsonObject = Record<string, unknown>;

/** Respondent-facing compiled custom CSS for one scope (mirrors `TCustomCssCompiled` in @formbricks/types). */
export interface TCustomCssCompiled {
  light?: string;
  dark?: string;
}

/** The renderer's explicit `customCss` prop (mirrors `TRendererCustomCss` in @formbricks/types). */
export interface TRendererCustomCss {
  workspace?: TCustomCssCompiled | null;
  survey?: TCustomCssCompiled | null;
}

export type TActionClassPageUrlRule =
  | "exactMatch"
  | "contains"
  | "startsWith"
  | "endsWith"
  | "notMatch"
  | "notContains"
  | "matchesRegex";

export type TActionClassNoCodeConfig =
  | {
      type: "click";
      urlFilters: { value: string; rule: TActionClassPageUrlRule }[];
      urlFiltersConnector?: "or" | "and";
      elementSelector: {
        cssSelector?: string;
        innerHtml?: string;
      };
    }
  | {
      type: "pageView" | "exitIntent" | "fiftyPercentScroll";
      urlFilters: { value: string; rule: TActionClassPageUrlRule }[];
      urlFiltersConnector?: "or" | "and";
    }
  | {
      type: "pageDwell";
      urlFilters: { value: string; rule: TActionClassPageUrlRule }[];
      urlFiltersConnector?: "or" | "and";
      timeInSeconds: number;
    };

interface TWorkspaceStateLanguage {
  surveyId?: string;
  languageId?: string;
  language: {
    id?: string;
    code: string;
    alias?: string | null;
    createdAt?: Date;
    updatedAt?: Date;
    workspaceId?: string;
  };
  default: boolean;
  enabled: boolean;
}

export interface TWorkspaceStateActionClass {
  id: string;
  key: string | null;
  type: "code" | "noCode";
  name: string;
  createdAt?: Date;
  updatedAt?: Date;
  workspaceId?: string;
  description?: string | null;
  noCodeConfig: TActionClassNoCodeConfig | null;
}

export interface TWorkspaceStateSurvey {
  id: string;
  // name intentionally omitted: internal label, not needed by SDK
  welcomeCard: TJsonObject | null;
  questions: TJsonObject[];
  variables: TJsonObject[];
  type: "link" | "app";
  showLanguageSwitch: boolean | null;
  autoSelectLanguage?: boolean | null;
  endings: TJsonObject[];
  autoClose: number | null;
  keepEndingCardOpen?: boolean;
  status: "draft" | "inProgress" | "paused" | "completed";
  // This variable should be called `cooldownPeriod`, not `recontactDays`. It is related to the
  // Survey Cooldown Period feature (across surveys) and not the Recontact Options (per survey).
  recontactDays: number | null;
  displayLimit: number | null;
  displayOption: "displayOnce" | "displayMultiple" | "displaySome" | "respondMultiple";
  // With "displayOnce", the days until the survey may show again (ADR 0128). Not the Cooldown Period.
  // Absent from older servers, and from `/environment`: the survey then shows only once.
  displayIntervalDays?: number | null;
  hiddenFields: {
    enabled: boolean;
    fieldIds?: string[];
  };
  // The survey's Embedded Data definitions, joined and inlined server-side (ENG-1837). The SDK never
  // reads or reconstructs them — it stores the survey object as received and hands it to
  // `renderSurvey` — so this is a structural declaration only, kept loose because the SDK has no
  // stake in the shape.
  embeddedFields?: TJsonObject[];
  delay: number;
  workspaceOverwrites: {
    clickOutsideClose?: boolean | null;
    overlay?: "none" | "light" | "dark" | null;
    placement?: "bottomLeft" | "bottomRight" | "topLeft" | "topRight" | "center" | null;
  } | null;
  isBackButtonHidden: boolean;
  isAutoProgressingEnabled: boolean;
  recaptcha: {
    enabled: boolean;
    threshold?: number;
  } | null;
  languages: TWorkspaceStateLanguage[];
  triggers: { actionClass: TWorkspaceStateActionClass }[];
  // Minimal segment shape; full filter logic is evaluated server-side and must not reach the browser.
  segment?: { id: string; hasFilters: boolean };
  displayPercentage: number | null;
  // Show conditions checked when a trigger fires (ENG-3926). Absent when the server predates them.
  showConditions?: TShowConditions;
  styling?: TSurveyStyling;
  // Per-survey gate for the post-interaction segment refresh: whether an interaction with THIS survey
  // (display / response / finish) can change any live survey's membership. Absent for workspaces
  // without interaction targeting, where no refresh is ever needed.
  interactionRefresh?: {
    onDisplay: boolean;
    onResponse: boolean;
    onFinished: boolean;
  };
  // Finish later, on the Targeting list only while it is on (ENG-8577). `duration` is one of
  // `FINISH_LATER_DURATIONS` in @formbricks/types, or a newer one.
  finishLater?: { enabled: boolean; duration: string };
  // Compiled survey custom CSS (ENG-3552). Forwarded to the renderer untouched; absent when the
  // survey has none or the server withholds it.
  customCss?: TCustomCssCompiled;
}

/**
 * A survey as the Targeting list carries it (ADR 0101): only what SDK Core reads to decide whether it
 * shows, no content. The survey is fetched in full when it shows. On the `/environment` fallback the list
 * holds full surveys, which fit this type too.
 */
export type TTargetingSurvey = Pick<
  TWorkspaceStateSurvey,
  | "id"
  | "triggers"
  | "displayOption"
  | "displayIntervalDays"
  | "displayLimit"
  | "recontactDays"
  | "displayPercentage"
  | "delay"
  | "segment"
  | "languages"
  | "autoSelectLanguage"
  | "showConditions"
  | "interactionRefresh"
  | "workspaceOverwrites"
  | "finishLater"
>;

export interface TWorkspaceStateSettings {
  // This variable should be called `cooldownPeriod`, not `recontactDays`. It is related to the
  // Survey Cooldown Period feature (across surveys) and not the Recontact Options (per survey).
  recontactDays: number;
  clickOutsideClose: boolean;
  overlay: "none" | "light" | "dark";
  placement: "bottomLeft" | "bottomRight" | "topLeft" | "topRight" | "center";
  inAppSurveyBranding: boolean;
  styling: TWorkspaceStyling;
  // Compiled workspace custom CSS (ENG-3552), sent once per workspace state rather than per survey.
  customCss?: TCustomCssCompiled;
}

export interface TWorkspaceState {
  expiresAt: Date;
  /** When the server built the response (ENG-3994). Absent from servers before creatives. */
  serverTime?: string;
  /**
   * What to add to the device clock to read the server's, worked out by the SDK when the state arrived
   * (`getClockOffset`) and kept with it, so creative schedules hold on every page of the hour.
   */
  clockOffset?: number;
  data: {
    surveys: TTargetingSurvey[];
    actionClasses: TWorkspaceStateActionClass[];
    settings: TWorkspaceStateSettings;
    recaptchaSiteKey?: string;
    /** Present only when the workspace has deliverable creatives (`@formbricks/creatives` types). */
    creatives?: TCreativePayload[];
    /** Targeting list only, present only when the workspace has deliverable Pop-ups (ADR 0108). */
    popups?: TPopupPayload[];
    /** Targeting list only: Feedback buttons and Banners that open one of `popups` (ADR 0108). */
    popupOpeners?: TPopupOpenerPayload[];
  };
}

/** The key of a response in progress (Finish later in a mobile app, ADR 0123). Never log it. */
export interface THeldContinueKey {
  key: string;
  /** When the response was created, or its survey last closed, in ms. */
  savedAt: number;
}

export interface TUserState {
  expiresAt: Date | null;
  /** Mobile build: the keys this app holds, by survey ID. */
  continueKeys?: Record<string, THeldContinueKey>;
  data: {
    userId: string | null;
    contactId: string | null;
    segments: string[];
    displays: { surveyId: string; createdAt: Date }[];
    responses: string[];
    lastDisplayAt: Date | null;
    language?: string;
  };
}

export interface TConfig {
  workspaceId: string;
  appUrl: string;
  /**
   * The `/environment` state. Beside a Targeting list it is only kept for older readers and never read:
   * read the state SDK Core targets from with `getActiveState`.
   */
  workspace: TWorkspaceState;
  /** The Targeting list (ADR 0101), on a 6.3+ server. Its surveys have no content. */
  targeting?: TWorkspaceState;
  user: TUserState;
  filteredSurveys: TTargetingSurvey[];
  status: {
    value: "success" | "error";
    expiresAt: Date | null;
  };
}

export type TConfigUpdateInput = Omit<TConfig, "status"> & {
  status?: {
    value: "success" | "error";
    expiresAt: Date | null;
  };
};

export type TAttributes = Record<string, string | number>;

export interface TConfigInput {
  /** @deprecated Use `workspaceId` instead. Still works as a backward-compatible alias. */
  environmentId?: string;
  workspaceId?: string;
  appUrl: string;
  /** Warm the survey renderer cache during setup. Set false when the host CSP blocks prefetch. Defaults to true. */
  prefetch?: boolean;
  /** How surveys and creatives render. Defaults to light; can be changed later with `setAppearance`. */
  appearance?: "light" | "dark" | "system";
  /**
   * iOS/Android `setup(force:)` (ENG-7620 #15): runs even when this run is already set up. With other
   * values it is a clean start right away; with the same values it fetches the workspace and user again.
   */
  force?: boolean;
}

export interface TStylingColor {
  light: string;
  dark?: string | null;
}

type TDimension = number | string | null;

export interface TBaseStyling {
  brandColor?: TStylingColor | null;
  accentBgColor?: TStylingColor | null;
  accentBgColorSelected?: TStylingColor | null;
  fontFamily?: string | null;
  /** Page font (ENG-3864): the page's font instead of the survey font; absent means off. */
  pageFont?: boolean | null;

  // Buttons
  buttonBgColor?: TStylingColor | null;
  buttonTextColor?: TStylingColor | null;
  buttonBorderRadius?: TDimension;
  buttonHeight?: TDimension;
  buttonFontSize?: TDimension;
  buttonFontWeight?: TDimension;
  buttonPaddingX?: TDimension;
  buttonPaddingY?: TDimension;

  // Inputs
  inputBgColor?: TStylingColor | null;
  inputBorderColor?: TStylingColor | null;
  inputBorderRadius?: TDimension;
  inputHeight?: TDimension;
  inputTextColor?: TStylingColor | null;
  inputFontSize?: TDimension;
  inputPlaceholderOpacity?: number | null;
  inputPaddingX?: TDimension;
  inputPaddingY?: TDimension;
  inputShadow?: string | null;

  // Options
  optionBgColor?: TStylingColor | null;
  optionLabelColor?: TStylingColor | null;
  optionBorderColor?: TStylingColor | null;
  optionBorderRadius?: TDimension;
  optionPaddingX?: TDimension;
  optionPaddingY?: TDimension;
  optionFontSize?: TDimension;

  // Headlines & Descriptions
  elementHeadlineFontSize?: TDimension;
  elementHeadlineFontWeight?: TDimension;
  elementHeadlineColor?: TStylingColor | null;
  elementDescriptionFontSize?: TDimension;
  elementDescriptionFontWeight?: TDimension;
  elementDescriptionColor?: TStylingColor | null;
  elementUpperLabelFontSize?: TDimension;
  elementUpperLabelColor?: TStylingColor | null;
  elementUpperLabelFontWeight?: TDimension;

  // Progress Bar
  progressTrackHeight?: TDimension;
  progressTrackBgColor?: TStylingColor | null;
  progressIndicatorBgColor?: TStylingColor | null;

  cardBackgroundColor?: TStylingColor | null;
  cardBorderColor?: TStylingColor | null;
  highlightBorderColor?: TStylingColor | null;
  roundness?: TDimension;
  cardArrangement?: {
    // "cardless" is only supported for link surveys.
    linkSurveys: "casual" | "straight" | "simple" | "cardless";
    appSurveys: "casual" | "straight" | "simple";
  } | null;
  linkSurveyCardWidth?: "narrow" | "default" | "wide" | null;
  background?: {
    bg?: string | null;
    bgType?: "animation" | "color" | "image" | "upload" | null;
    brightness?: number | null;
  } | null;
  hideProgressBar?: boolean | null;
  isLogoHidden?: boolean | null;
}

export interface TWorkspaceStyling extends TBaseStyling {
  allowStyleOverwrite: boolean;
}

export interface TSurveyStyling extends TBaseStyling {
  overwriteThemeStyling?: boolean | null;
}

export interface TUpdates {
  userId: string;
  attributes?: TAttributes;
}

export interface TLegacyConfigInput {
  apiHost: string;
  environmentId: string;
  userId?: string;
  attributes?: Record<string, string>;
}

export type TLegacyConfig = Omit<TConfig, "user"> & {
  // Optional and partial all the way down, unlike TConfig: a legacy blob is unchecked JSON from
  // localStorage — old first-migration formats persisted user-less configs, and a present `user`
  // may still lack `data`/`expiresAt` or carry an incomplete `data`. `Partial<TUserState>` would
  // only make `data` itself optional and type a present one as complete, which is the lie this
  // spells out: nothing inside `data` can be trusted either.
  user?: { expiresAt?: Date | null; data?: Partial<TUserState["data"]> };
  apiHost?: string;
  attributes?: TAttributes;
  // Intermediate format fields (pre-workspace rename)
  environmentId?: string;
  environment?: TWorkspaceState;
};

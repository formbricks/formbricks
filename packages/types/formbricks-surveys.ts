import type { TCustomCssCompiled, TRendererCustomCss } from "./custom-css";
import type { TJsFileUploadParams, TJsWorkspaceStateSurvey } from "./js";
import type {
  TResponseChoiceIds,
  TResponseData,
  TResponseHiddenFieldValue,
  TResponseTtc,
  TResponseUpdate,
} from "./responses";
import type { TVisitSnapshot } from "./show-conditions";
import type { TUploadFileConfig } from "./storage";
import type { TSurveyStyling } from "./surveys/types";
import type { TWorkspaceStyling } from "./workspace";

/**
 * How the survey renders. "system" follows the browser's dark-mode setting on the web; the native
 * SDKs resolve their app's own theme and pass "light" or "dark". Omitted means light.
 */
export type TSurveyAppearance = "light" | "dark" | "system";

/**
 * The earlier answers of an unfinished response the survey continues (ADR 0090): the response's ID,
 * its answers to questions by Question ID, the time spent per question and the language it was
 * started in. No Embedded Data, no computed values and no position: the survey finds its place by
 * replaying its logic over the answers.
 */
export type TSurveyContinuedResponse = {
  id: string;
  data: TResponseData;
  /** Collected identity for the answers being continued; absence remains unknown. */
  choiceIds?: TResponseChoiceIds;
  ttc: TResponseTtc;
  /** The language code the response was started in, as the response stores it. */
  language: string | null;
};

/** What a survey goes on with after a Restart its host carried out. */
export type TSurveyRestartResult = {
  /** The same response, emptied, when the survey goes on in it. Without it the next answer creates a new one. */
  continuedResponse?: TSurveyContinuedResponse;
  /** The hidden fields to start with, when they differ from the ones the survey was opened with. */
  hiddenFieldsRecord?: TResponseHiddenFieldValue;
};

/**
 * Marks a trusted, contained box in a dashboard preview (ENG-3552). An inline survey rendered in
 * preview mode mounts its dropdown portals in the closest ancestor carrying this attribute instead of
 * `<body>`, so customer CSS — which reaches every `#fbjs` root — cannot lay them over the admin app.
 * The element itself must sit outside `#fbjs` (customer CSS cannot select it) and contain its content
 * (`contain: layout paint`, `isolation: isolate`).
 */
export const SURVEY_PREVIEW_BOUNDARY_ATTRIBUTE = "data-fb-preview-boundary";

/**
 * Viewport rect of the survey card, in CSS pixels, as the renderer measures it.
 *
 * Consumed by the native SDKs, which embed the renderer in a full-screen WebView. A platform
 * WebView hit-tests its whole rectangle and ignores the `pointer-events: none` this renderer puts
 * outside the card, so a survey with no overlay freezes the host app unless the host masks touches
 * itself — and the host cannot know where the card is, because CSS decides that inside the page.
 */
export interface TSurveyCardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A look a caller draws a survey in, in place of the survey's own (ADR 0107): a Pop-up draws the survey it
 * holds in the Pop-up's brand kit. Passed as `look`, it wins over `survey.resolvedStyling`, the `styling`
 * prop, `survey.brandKitCustomCss` and the `customCss` prop, so neither the survey's own kit nor its
 * Survey-level styling (theme or custom CSS) applies. Only the progress bar keeps following the survey's
 * own styling, because showing it is a setting of the survey.
 */
export interface TSurveyRendererLook {
  /** The resolved theme to draw the survey in, as `styling` takes it. */
  styling: TSurveyStyling | TWorkspaceStyling;
  /** The caller's compiled kit CSS, applied in the workspace layer; `null` when the kit has none. */
  customCss: TCustomCssCompiled | null;
}

export interface SurveyBaseProps {
  survey: TJsWorkspaceStateSurvey;
  styling: TSurveyStyling | TWorkspaceStyling;
  isBrandingEnabled: boolean;
  getSetIsError?: (getSetError: (value: boolean) => void) => void;
  getSetIsResponseSendingFinished?: (getSetIsResponseSendingFinished: (value: boolean) => void) => void;
  getSetBlockId?: (getSetBlockId: (value: string) => void) => void;
  getSetResponseData?: (getSetResponseData: (value: TResponseData) => void) => void;
  onDisplay?: () => Promise<void>;
  onResponse?: (response: TResponseUpdate) => void;
  /**
   * Fires when the finished response has been sent. `responseId` is the persisted id when one exists
   * (it always does outside preview/offline, since this is gated on the send completing) — ENG-1846.
   */
  onFinished?: (responseId?: string) => void;
  onClose?: () => void;
  /** The survey starts to close, by the respondent or by itself. `onClose` follows once it has animated out. */
  onClosing?: () => void;
  onRetry?: () => void;
  autoFocus?: boolean;
  isRedirectDisabled?: boolean;
  prefillResponseData?: TResponseData;
  skipPrefilled?: boolean;
  languageCode: string;
  dir?: "ltr" | "rtl" | "auto";
  setDir?: (dir: "ltr" | "rtl" | "auto") => void;
  /** Notifies the host of the survey's active language code (e.g. "default", "en-AU", "he").
   *  Link surveys use it to keep the page lang/dir in sync; embedded widgets omit it. */
  onLanguageChange?: (languageCode: string) => void;
  /** Notifies the host which card the respondent is on (initial position + every navigation), so a
   *  link survey can title the document per step (WCAG 2.4.2). `label` is pre-localized in the
   *  SURVEY's active language, which the host does not track — its own i18n is in the viewer's UI
   *  locale. Embedded widgets omit the callback, so a host page is never touched. */
  onPageChange?: (page: { index: number; total: number; label: string }) => void;
  onFileUpload: (file: TJsFileUploadParams["file"], config?: TUploadFileConfig) => Promise<string>;
  responseCount?: number;
  isCardBorderVisible?: boolean;
  startAtQuestionId?: string;
  clickOutside?: boolean;
  hiddenFieldsRecord?: TResponseHiddenFieldValue;
  /**
   * The editor preview only: a page address to run with instead of the one the survey is shown on, so
   * a rule that reads `url` can be tried there (Test values). Ignored when unset or outside
   * `isPreviewMode`.
   */
  previewPageUrl?: string;
  shouldResetQuestionId?: boolean;
  fullSizeCards?: boolean;
  showCardlessPreviewLogoSlot?: boolean;
  /**
   * The brand kit logo to show at the top of every survey card, for a kit whose logo placement is
   * "On the card" (ENG-7668). The host resolves it; `alt` comes localized. Ignored by cardless surveys.
   */
  cardLogo?: TSurveyCardLogo | null;
}

export interface TSurveyCardLogo {
  url: string;
  /** Painted behind the logo. Only a theme color is used; anything else is dropped. */
  bgColor?: string | null;
  alt: string;
}

export interface SurveyInlineProps extends SurveyBaseProps {
  containerId: string;
}

export interface SurveyModalProps extends SurveyBaseProps {
  clickOutside: boolean;
  overlay: "none" | "light" | "dark";
  placement: "bottomLeft" | "bottomRight" | "topLeft" | "topRight" | "center";
}

/** One stored save, as `onResponseSaved` reports it. */
export interface TSurveyResponseSave {
  responseId: string;
  /** Only from the save that created the response, when the server gave a key. Never log it. */
  continueKey?: string;
  /** This save finished the response, or a quota it filled ended the survey. */
  finished: boolean;
}

export interface SurveyContainerProps extends Omit<SurveyBaseProps, "onFileUpload"> {
  appUrl?: string;
  workspaceId?: string;
  /** Legacy alias for `workspaceId`, sent by old SDKs (e.g. Android ≤ v1.2.0). */
  environmentId?: string;
  isPreviewMode?: boolean;
  userId?: string;
  contactId?: string;
  onDisplayCreated?: () => void | Promise<void>;
  /**
   * Fires once per survey lifecycle when the response exists. Outside preview mode that is the
   * server's creation ack, so `responseId` is the persisted id (ENG-1846 — the host uses it to link
   * session replays); in preview mode it fires at submit time with no id, since nothing is stored.
   */
  onResponseCreated?: (responseId?: string) => void | Promise<void>;
  /**
   * Fires on every save the server stored, for a host that keeps this browser's key (Finish later, ADR
   * 0124). Never in preview mode. The promise says whether the browser holds the key for this response now;
   * a host that keeps none returns nothing.
   */
  onResponseSaved?: (save: TSurveyResponseSave) => void | Promise<boolean>;
  onFileUpload?: (file: TJsFileUploadParams["file"], config?: TUploadFileConfig) => Promise<string>;
  onOpenExternalURL?: (url: string) => void | Promise<void>;
  /** Notifies the host where the survey card is, and `null` once no card is on screen (while it
   *  animates out, or before the first paint). Exists so a native host can pass touches outside the
   *  card through to the app — see `TSurveyCardRect` for why it cannot work that out for itself.
   *
   *  Modal mode only, and nothing is measured unless a host passes it: web hosts omit it, because
   *  CSS `pointer-events` already does the job inside a page. Reported on open, on every resize of
   *  the card (each question changes its height), and on viewport resize or rotation. */
  onCardRectChange?: (rect: TSurveyCardRect | null) => void;
  mode?: "modal" | "inline";
  containerId?: string;
  /**
   * Inline mode only (ADR 0107): the survey is drawn inside a frame the caller owns, such as a Pop-up. It
   * draws no card frame (border, rounded corners, card background), no close button, no auto-close bar
   * and timer, no stacked cards and no card logo, and has no inner scroll area: the caller's frame
   * scrolls. It keeps the progress bar, Back, the language switch and the branding as the survey's
   * settings say, opens on whatever the survey shows first (the welcome card included) and, as every
   * inline survey, keeps its ending card until the caller removes it. It never calls `onClose` itself;
   * a survey without an ending card reports its end through `onFinished`. Ignored in modal mode.
   */
  embedded?: boolean;
  /** The look to draw the survey in instead of its own; see `TSurveyRendererLook`. */
  look?: TSurveyRendererLook;
  /** Light by default. Can be changed later without a re-render via `formbricksSurveys.setAppearance`. */
  appearance?: TSurveyAppearance;
  /**
   * Compiled workspace and survey custom CSS (ENG-3552). The ONLY input the renderer applies custom
   * CSS from: CSS found on `survey` or `styling` is ignored, so an SDK that does not pass this prop
   * gets no custom CSS rather than half of it. A missing scope (or field) means no CSS for it. Dark
   * rules are already scoped to `#fbjs[data-appearance="dark"]`, so `setAppearance` switches them.
   */
  customCss?: TRendererCustomCss;
  /**
   * Page font (ENG-3864): the survey renders in the font of the page it is on instead of the survey
   * font. Only an app survey on a web page has a page font to take, so only the web SDK (and the editor
   * preview of an app survey) passes it; it is never read from `styling`, so a mobile SDK's WebView or a
   * link survey keeps the survey font.
   */
  pageFont?: boolean;
  overlay?: "none" | "light" | "dark";
  placement?: "bottomLeft" | "bottomRight" | "topLeft" | "topRight" | "center";
  action?: string;
  /**
   * The creative whose click opened the survey (ENG-4001): js-core for a popup Destination, the link
   * page for a validated `?creativeId=`. Sent with the display and, as `meta.openedByCreativeId`, with
   * the response; the server checks it and stamps the creative's name. An older server ignores both.
   */
  creativeId?: string;
  /** The visit when the survey shows, from the web SDK (ENG-3926); saved as the `visit*` meta fields. */
  visit?: TVisitSnapshot;
  singleUseId?: string;
  singleUseResponseId?: string;
  pinAuthToken?: string;
  /**
   * The token of the survey invite whose link the survey runs on (ADR 0094), sent with every response save
   * and file upload. The server ties the response to the invite. Only the `/i/` page sets it.
   */
  inviteToken?: string;
  /**
   * The distribution whose link the survey runs on (ADR 0113), sent with the display, every response save
   * and file upload. The server refuses them once it isn't open. Only the link and invite pages set it.
   */
  distributionId?: string;
  /**
   * The page can keep the key that lets this browser continue the response later (Finish later, ADR 0124), so
   * the create asks for one. The server decides whether it gives one.
   */
  requestContinueKey?: boolean;
  /**
   * Finish later in a mobile app (ADR 0123): the secret half of this survey's key, which SDK Core got before the
   * survey opened. The create sends it, and the survey itself carries out Restart, so the host passes no
   * `onResponseSaved` or `onRestart`. Never log it.
   */
  continueSecret?: string;
  /** With `continueSecret`: the hidden fields a Restart goes on with, instead of the continued response's. */
  restartHiddenFieldsRecord?: TResponseHiddenFieldValue;
  /**
   * The answers the link itself brought, as it spells them, on a link with `skipPrefilled` that can be continued
   * (ADR 0124). The save that stores one of them sends it, and so does the first save after a Restart, which
   * applies none of them. The server remembers its fingerprint.
   */
  linkAnswers?: string;
  /** With `continuedResponse`: the link is a new click, so `prefillResponseData` replaces the earlier answers. */
  applyLinkAnswers?: boolean;
  /**
   * An unfinished response to continue (ADR 0090): the earlier answers of a survey invite, or of the response
   * this browser has in progress (ADR 0124). The survey opens on the first block that was never submitted, and
   * creates no Display (ADR 0121). `startAtQuestionId` is then ignored, and so are `prefillResponseData` and
   * `skipPrefilled` unless `applyLinkAnswers` is set. One without answers opens like a new survey.
   */
  continuedResponse?: TSurveyContinuedResponse;
  /**
   * The host knows that the respondent can come back to the answers saved so far (Finish later), so the survey
   * may say "Progress saved". The line shows only together with `onRestart`, from the second page on.
   */
  isProgressSaved?: boolean;
  /**
   * Ends the response in progress, or empties it. The survey calls it once its last save has arrived, starts
   * over when it resolves, and stays as it is, with a message, when it rejects.
   */
  onRestart?: () => Promise<TSurveyRestartResult>;
  isWebEnvironment?: boolean;
  isSpamProtectionEnabled?: boolean;
  recaptchaSiteKey?: string;
  getRecaptchaToken?: () => Promise<string | null>;
  offlineSupport?: boolean;
  onOfflineStatusChange?: (status: {
    isOnline: boolean;
    isSyncing: boolean;
    pendingSyncCount: number;
  }) => void;
}

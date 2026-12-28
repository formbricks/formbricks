import type { TSurveyProps } from "@/bridge/types";
import type { TTargetingSurvey, TWorkspaceState, TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import type { Result } from "@/types/error";
import type { TUnfinishedState } from "@/types/survey";

/**
 * Where each build plugs its own rules into the code both share (spec section 1). The web build has the most:
 * show conditions, visit rules, no-code actions and creatives. The mobile build has only how it keeps Finish
 * later's keys (ADR 0123). A call site behaves as if a hook a build doesn't register were absent.
 *
 * Only `src/web.ts` and `src/mobile.ts` register extensions. Add a hook here when a build's own rule needs a new
 * cut point in shared code; never import from `src/web/` or `src/mobile/` in shared code.
 */
export interface TExtensions {
  /** At the start of every `setup`, before anything can wait or bail out (the old visit count). */
  onSetupStarted?: () => void;
  /** Right after a still-matching saved state is found, before any refresh (the old cached creatives). */
  onCachedStateLoaded?: () => void;
  /** When refreshing a saved state fails, so the SDK is not set up (the old creatives removal). */
  onRefreshFailed?: () => void;
  /** Every fetched workspace state passes through here before it is kept (the old clock offset). */
  onWorkspaceFetched?: (state: TWorkspaceState) => TWorkspaceState;
  /** After the 60 s check stored a refreshed workspace state (the old creatives reconcile). */
  onWorkspaceRefreshed?: () => void;
  /**
   * How a survey's show reaches the shell, when the web build sends it its own way (a Pop-up's survey, in
   * `popup.show`): `true` when it took the show, `undefined` to send `survey.show` as usual.
   */
  sendSurveyShow?: (id: string, props: TSurveyProps) => boolean | undefined;
  /**
   * `closeSurvey()` with no survey (logout, a user switch, a forced setup, a creative's press closing
   * what is open), before the open shows are closed: the web build closes an open Pop-up.
   */
  onSurveysClosed?: () => void;
  /** `logout` and a user switch, after the open shows closed: what was decided for the user who left. */
  onUserReset?: () => void;
  /** For every tracked action, before the surveys it triggers (the old creative actions). */
  onActionTracked?: (actionName: string) => void;
  /**
   * The full survey's fetch, before it shows: adds the earlier answers of the response this browser or app
   * has in progress (Finish later, ADR 0119), and an error there skips the survey like a failed fetch.
   */
  onSurveyFetch?: (
    surveyId: string,
    fetching: Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>>
  ) => Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>>;
  /**
   * Whether this browser or app can continue the survey (Finish later, ADR 0121): `"unfinished"` skips its display
   * option, cooldown and percentage, `"closed"` keeps it away, `undefined` leaves the rules as they are.
   */
  getUnfinishedState?: (surveyId: string) => TUnfinishedState | undefined;
  /**
   * The show conditions: once when a trigger fires (`"trigger"`) and again right before the survey shows
   * (`"beforeShow"`). Without the hook every survey passes.
   */
  passesShowConditions?: (
    survey: TTargetingSurvey,
    action: string | undefined,
    stage: "trigger" | "beforeShow"
  ) => boolean;
  /**
   * The build's own props, added to `survey.show` (a shell may add fields, never change one). On the web: the
   * action that fired, the visit, reCAPTCHA, page font, the creative that opened the survey.
   */
  extendSurveyProps?: (
    props: TSurveyProps,
    survey: TWorkspaceStateSurvey,
    action: string | undefined
  ) => TSurveyProps;
  /** Mobile: a show's response was created, before the config records it. Again after a Restart. */
  onResponseCreated?: (surveyId: string, props: TSurveyProps, responseId: string | undefined) => void;
  /** Mobile: a show's response was finished, before the config records it. */
  onResponseFinished?: (surveyId: string, responseId: string | undefined) => void;
  /** Mobile: the respondent closed the survey, before the surveys that can show are worked out again. */
  onSurveyClosed?: (surveyId: string) => void;
}

let extensions: TExtensions = {};

export const registerExtensions = (buildExtensions: TExtensions): void => {
  extensions = buildExtensions;
};

export const getExtensions = (): TExtensions => extensions;

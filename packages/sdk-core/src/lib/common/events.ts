import { sendToShell } from "@/bridge/host";
import type { TDebugEvent } from "@/types/debug";

/**
 * The SDK's outbound events (ENG-1846 / ENG-1814): lifecycle signals the host app can react to. SDK Core
 * sends each one to the shell as an `event` message (ENG-7623 #12). The web shell hands them to
 * `formbricks.on()` subscribers and pushes all but `formbricks_debug` to `window.dataLayer`; Android,
 * React Native and Flutter drop them.
 *
 * No PII: payloads carry ids, the `finished` boolean and fixed reason codes, never response content or scores.
 * `formbricks_debug` is the one exception, so it goes out only in debug mode.
 */

/**
 * Why a `setup()` left the SDK not set up. `error_state`: an earlier first setup failed and its 10-minute
 * error state still holds. `missing_field` and `invalid_input`: the setup call itself is wrong.
 * `forbidden` and `network_error`: the server refused or could not be reached. `unknown`: anything else.
 */
export type TSetupFailedReason =
  | "error_state"
  | "missing_field"
  | "invalid_input"
  | "forbidden"
  | "network_error"
  | "unknown";

/** What each event carries. */
export interface TFormbricksEventPayloads {
  formbricks_setup_successful: { workspaceId: string };
  /** Setup ended with the SDK not set up. A saved state the 60 s check recovers then sends `setup_successful`. */
  formbricks_setup_failed: { reason: TSetupFailedReason };
  /** One web Identify batch needs the app to reconcile its attributes. */
  formbricks_user_update_failed: { reason: "conflict" | "forbidden" | "unconfirmed" };
  formbricks_action_tracked: { action: string };
  formbricks_survey_shown: { surveyId: string };
  /**
   * Fired on the first answer (`finished: false`, once per survey) and again when the finished
   * response has been sent (`finished: true`). `responseId` is the server-acknowledged id — real,
   * not client-minted — absent only offline/preview.
   */
  formbricks_response_submitted: { surveyId: string; responseId?: string; finished: boolean };
  /** Dismissed OR finished — the display is over either way. Fires once per shown survey. */
  formbricks_survey_closed: { surveyId: string };
  /** Debug mode only: for each survey on a fired trigger, whether it showed and why. */
  formbricks_debug: TDebugEvent;
}

export type TFormbricksEventName = keyof TFormbricksEventPayloads;
type THostEventName = Exclude<TFormbricksEventName, "formbricks_debug">;

export const FORMBRICKS_EVENTS = {
  setupSuccessful: "formbricks_setup_successful",
  setupFailed: "formbricks_setup_failed",
  userUpdateFailed: "formbricks_user_update_failed",
  actionTracked: "formbricks_action_tracked",
  surveyShown: "formbricks_survey_shown",
  responseSubmitted: "formbricks_response_submitted",
  surveyClosed: "formbricks_survey_closed",
} as const satisfies Record<string, THostEventName>;

export const FORMBRICKS_DEBUG_EVENT = "formbricks_debug" satisfies TFormbricksEventName;

/**
 * Follows every workspace fetch, ok or not. Internal: the web shell keeps it off `on()`, and iOS posts
 * its two notification names for it (ENG-7623 #12).
 */
export const WORKSPACE_REFRESHED_EVENT = "workspace_refreshed";

export const emitFormbricksEvent = <E extends THostEventName>(
  event: E,
  payload: TFormbricksEventPayloads[E]
): void => {
  sendToShell({ type: "event", name: event, payload });
};

export const emitDebugEventToShell = (payload: TDebugEvent): void => {
  sendToShell({ type: "event", name: FORMBRICKS_DEBUG_EVENT, payload });
};

export const emitWorkspaceRefreshed = (ok: boolean): void => {
  sendToShell({ type: "event", name: WORKSPACE_REFRESHED_EVENT, payload: { ok } });
};

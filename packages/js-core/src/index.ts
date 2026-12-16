import * as Appearance from "@/lib/common/appearance";
import { CommandQueue, CommandType } from "@/lib/common/command-queue";
import { onDebugEvent } from "@/lib/common/debug";
import {
  FORMBRICKS_DEBUG_EVENT,
  type TFormbricksEventName,
  type TFormbricksEventPayloads,
  offFormbricksEvent,
  onFormbricksEvent,
} from "@/lib/common/events";
import * as Setup from "@/lib/common/setup";
import { getIsDebug } from "@/lib/common/utils";
import { reconcileCreatives } from "@/lib/creatives/creatives";
import * as Action from "@/lib/survey/action";
import { EmbeddedDataStore, type TEmbeddedDataInput } from "@/lib/survey/embedded-data";
import {
  checkPageUrlOnRouteChange,
  resetPageUrlCheck,
  schedulePageUrlCheck,
} from "@/lib/survey/no-code-action";
import * as Attribute from "@/lib/user/attribute";
import * as User from "@/lib/user/user";
import { type TConfigInput, type TLegacyConfigInput } from "@/types/config";
import { type Result, okVoid } from "@/types/error";
import { type TTrackProperties } from "@/types/survey";

const queue = CommandQueue.getInstance();

/** `reconcileCreatives` as a queued command, which must report a result. */
const redrawCreatives = (): Result<void, never> => {
  reconcileCreatives();
  return okVoid();
};

const setup = async (setupConfigWithAppearance: TConfigInput): Promise<void> => {
  // Appearance is local, not part of the persisted setup config, and must be in place before the
  // first survey renders, so it is applied here rather than through the queue.
  const { appearance, ...setupConfig } = setupConfigWithAppearance;
  // A fresh setup evaluates the current page once, whether its own check or a `registerRouteChange()`
  // made alongside it runs first.
  resetPageUrlCheck();
  if (appearance !== undefined) setAppearance(appearance);

  // If the initConfig has a userId or attributes, we need to use the legacy init

  if (
    // @ts-expect-error -- userId and attributes were in the older type
    setupConfig.userId ||
    // @ts-expect-error -- attributes were in the older type
    setupConfig.attributes ||
    // @ts-expect-error -- apiHost was in the older type
    setupConfig.apiHost
  ) {
    const isDebug = getIsDebug();
    if (isDebug) {
      console.warn("🧱 Formbricks - Warning: Using legacy init");
    }
    await queue.add(Setup.setup, CommandType.Setup, false, {
      ...setupConfig,
      // @ts-expect-error -- apiHost was in the older type
      ...(setupConfig.apiHost && { appUrl: setupConfig.apiHost as string }),
    });
  } else {
    await queue.add(Setup.setup, CommandType.Setup, false, setupConfig);
  }

  // wait for setup to complete
  await queue.wait();

  // Check the page in the next event loop iteration, so any user actions (like setUserId) called
  // synchronously after setup() are queued BEFORE the page view actions are processed. A
  // `registerRouteChange()` that already evaluated this page since the reset above makes it a no-op.
  schedulePageUrlCheck();
};

const setUserId = async (userId: string): Promise<void> => {
  await queue.add(User.setUserId, CommandType.UserAction, true, userId);
};

const setEmail = async (email: string): Promise<void> => {
  await queue.add(Attribute.setAttributes, CommandType.UserAction, true, { email });
};

const setAttribute = async (key: string, value: string): Promise<void> => {
  await queue.add(Attribute.setAttributes, CommandType.UserAction, true, { [key]: value });
};

const setAttributes = async (attributes: Record<string, string>): Promise<void> => {
  await queue.add(Attribute.setAttributes, CommandType.UserAction, true, attributes);
};

const setLanguage = async (language: string): Promise<void> => {
  await queue.add(Attribute.setAttributes, CommandType.UserAction, true, { language });
  // Creatives follow the visitor's language (ENG-4003). A general action runs only once the language
  // update above has landed in the config.
  await queue.add(redrawCreatives, CommandType.GeneralAction);
};

const logout = async (): Promise<void> => {
  await queue.add(User.logout, CommandType.GeneralAction);
};

/**
 * @param code - The code of the action to track
 * @param properties - Optional properties to set, like the hidden fields (deprecated, hidden fields will be removed in a future version)
 */
const track = async (code: string, properties?: TTrackProperties): Promise<void> => {
  await queue.add(Action.trackCodeAction, CommandType.GeneralAction, true, code, properties);
};

const registerRouteChange = async (): Promise<void> => {
  await queue.add(checkPageUrlOnRouteChange, CommandType.GeneralAction);
};

/**
 * Attach Embedded Data to future responses without tying it to a trigger (ENG-1844). Merges into the
 * in-memory bag, last write wins per key; `{ key: null }` removes a key and `undefined` values are
 * skipped. Values land only on the survey's declared *ingested* fields — anything else is dropped
 * and logged by the renderer, never fatal.
 *
 * Synchronous and network-free on purpose (like `setNonce`, unlike the queued methods): calling it
 * on every SPA route change is free, and routing it through the command queue would silently drop
 * calls made before `setup()` completes — the exact failure the `formbricks_setup_successful`
 * readiness event exists to prevent (ENG-1846).
 */
const setEmbeddedData = (data: TEmbeddedDataInput): void => {
  EmbeddedDataStore.getInstance().setEmbeddedData(data);
};

/**
 * Remove one Embedded Data key, or clear the whole bag when called with no argument — logout, or a
 * hard context switch. Synchronous, no network. A key that evaluated to `undefined` is a no-op, not
 * a full clear: the arity is forwarded, so only a literal zero-argument call wipes everything.
 */
const clearEmbeddedData = (...args: [] | [key: string]): void => {
  EmbeddedDataStore.getInstance().clearEmbeddedData(...args);
};

/**
 * Subscribe to a Formbricks event (ENG-1814).
 *
 * The host application is notified about what the SDK actually did — a survey reached the screen
 * (`formbricks_survey_shown`), was answered (`formbricks_response_submitted`, with the persisted
 * `responseId` and a `finished` flag), was dismissed or completed (`formbricks_survey_closed`), an
 * action was tracked, or setup finished — so it can drive frequency capping and analytics off
 * reality rather than off the `track()` calls it made. The same events, under the same names, go
 * out as `window.dataLayer` pushes for Google Tag Manager.
 *
 * `formbricks_debug` (debug mode only) explains why each survey did or did not show. It stays off the
 * dataLayer, and a new subscriber first receives what already happened on the page.
 *
 * Subscriptions are independent of setup(): registering before or after setup() both work, and a
 * handler stays registered across logout() until it is removed.
 *
 * @param event - Full event name, e.g. "formbricks_survey_shown"
 * @param handler - Called with that event's payload (survey id, and where it applies the response id)
 * @returns A function that removes this subscription. `off()` with the same arguments does the same.
 */
const on = <E extends TFormbricksEventName>(
  event: E,
  handler: (payload: TFormbricksEventPayloads[E]) => void
): (() => void) =>
  event === FORMBRICKS_DEBUG_EVENT
    ? onDebugEvent(handler as (payload: TFormbricksEventPayloads[typeof FORMBRICKS_DEBUG_EVENT]) => void)
    : onFormbricksEvent(event, handler);

/**
 * Remove a subscription registered with on().
 *
 * @param event - The event name the handler was registered for
 * @param handler - The same function reference that was passed to on()
 */
const off = <E extends TFormbricksEventName>(
  event: E,
  handler: (payload: TFormbricksEventPayloads[E]) => void
): void => {
  offFormbricksEvent(event, handler);
};

/**
 * Set the CSP nonce for inline styles
 * @param nonce - The CSP nonce value (without 'nonce-' prefix), or undefined to clear
 */
const setNonce = (nonce: string | undefined): void => {
  // Store nonce on window for access when surveys package loads
  globalThis.window.__formbricksNonce = nonce;

  // Set nonce in surveys package if it's already loaded

  globalThis.window.formbricksSurveys?.setNonce?.(nonce);

  // Creatives already on the page redraw with it: a style element without the nonce stays blocked.
  reconcileCreatives();
};

/**
 * Set how surveys and creatives render: "light" (default), "dark", or "system" to follow the browser
 * setting. Not queued, so it works before setup(), and an open survey or a shown creative switches in place.
 * @param appearance - "light" | "dark" | "system"
 */
const setAppearance = (appearance: Appearance.TAppearance): void => {
  if (!Appearance.setAppearance(appearance)) {
    console.warn(
      // A plain-JS caller can pass anything here, and a template literal throws on a Symbol.
      // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- public SDK input, not checked by TS
      `🧱 Formbricks - Warning: Unknown appearance "${String(appearance)}", keeping the current one`
    );
    return;
  }
  // Creatives follow the survey's appearance (ENG-3998); a no-op before setup.
  reconcileCreatives();
};

const formbricks = {
  /** @deprecated Use setup() instead. This method will be removed in a future version */
  init: (initConfig: TLegacyConfigInput) => setup(initConfig as unknown as TConfigInput),
  setup,
  setEmail,
  setAttribute,
  setAttributes,
  setLanguage,
  setUserId,
  track,
  logout,
  registerRouteChange,
  setNonce,
  setAppearance,
  setEmbeddedData,
  clearEmbeddedData,
  on,
  off,
};

// Explicitly assign to globalThis so the wrapper SDK (@formbricks/js) can
// find us even when the UMD environment detection is fooled by a leaked
// `exports` or `module` global on the page (e.g. from another UMD bundle,
// a tag manager, or a browser extension).  This runs inside the UMD factory,
// so it executes regardless of which branch the wrapper picks.
(globalThis as unknown as Record<string, unknown>).formbricks = formbricks;

type TFormbricks = typeof formbricks;
export type { TFormbricks };
export type { TFormbricksEventName, TFormbricksEventPayloads } from "@/lib/common/events";
export default formbricks;

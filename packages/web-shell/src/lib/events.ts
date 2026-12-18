import type { TFormbricksEventName, TFormbricksEventPayloads } from "@formbricks/sdk-core/web";

/**
 * `formbricks.on()` / `off()` and the `window.dataLayer` push, as the old JS Core had them
 * (`lib/common/events.ts`, `lib/common/debug.ts`). SDK Core sends each event as an `event` message.
 */

export const DEBUG_EVENT = "formbricks_debug" satisfies TFormbricksEventName;

/** The host events: they reach `on()` subscribers and the dataLayer. Any other name SDK Core sends is internal. */
const HOST_EVENTS: ReadonlySet<string> = new Set<TFormbricksEventName>([
  "formbricks_setup_successful",
  "formbricks_setup_failed",
  "formbricks_user_update_failed",
  "formbricks_action_tracked",
  "formbricks_survey_shown",
  "formbricks_response_submitted",
  "formbricks_survey_closed",
]);

/**
 * Every key the event contract can carry, `null` where an event does not set it. GTM merges pushes
 * recursively, so a partial push would let a previous event's `responseId` or `finished` bleed into a
 * later event's reads. `on()` handlers have no merge, so they get only the event's own keys.
 */
const EMPTY_DATALAYER_PAYLOAD: Record<string, null> = {
  workspaceId: null,
  surveyId: null,
  responseId: null,
  finished: null,
  action: null,
  reason: null,
};

const MAX_BUFFERED_DEBUG_EVENTS = 200;

type THandler = (payload: unknown) => void;

const subscribers = new Map<string, Set<THandler>>();
const debugBuffer: unknown[] = [];
const SETUP_SUCCESSFUL_EVENT = "formbricks_setup_successful" satisfies TFormbricksEventName;
const SETUP_FAILED_EVENT = "formbricks_setup_failed" satisfies TFormbricksEventName;
// A tag or module that subscribes after setup is told right away. Cleared by a failed setup (a forced one
// can take a finished setup back), so it always says the SDK is set up now.
let setupSuccessfulPayload: unknown;

// Host code: a throw there must never reach SDK Core's paths that sent the event.
const callHandler = (event: string, handler: THandler, payload: unknown): void => {
  try {
    handler(payload);
  } catch (error) {
    console.error(`Formbricks: a "${event}" event handler threw`, error);
  }
};

// A snapshot: a handler subscribed while this event is being delivered must not see it called for it.
const subscribersOf = (event: string): THandler[] => [...(subscribers.get(event) ?? [])];

const notifySubscribers = (event: string, payload: unknown, recipients = subscribersOf(event)): void => {
  for (const handler of recipients) callHandler(event, handler, payload);
};

export const offFormbricksEvent = <E extends TFormbricksEventName>(
  event: E,
  handler: (payload: TFormbricksEventPayloads[E]) => void
): void => {
  const handlers = subscribers.get(event);
  if (!handlers) return;
  handlers.delete(handler as THandler);
  if (handlers.size === 0) subscribers.delete(event);
};

/**
 * Works before `setup()` and survives `logout()`. A `formbricks_debug` subscriber first gets what already
 * happened on the page, since the debug panel loads after setup has run, and a `formbricks_setup_successful`
 * subscriber is called at once when setup already finished. Returns the unsubscribe function.
 */
export const onFormbricksEvent = <E extends TFormbricksEventName>(
  event: E,
  handler: (payload: TFormbricksEventPayloads[E]) => void
): (() => void) => {
  const handlers = subscribers.get(event) ?? new Set<THandler>();
  handlers.add(handler as THandler);
  subscribers.set(event, handlers);

  if (event === DEBUG_EVENT) {
    for (const payload of [...debugBuffer]) callHandler(event, handler as THandler, payload);
  }
  if (event === SETUP_SUCCESSFUL_EVENT && setupSuccessfulPayload !== undefined) {
    callHandler(event, handler as THandler, setupSuccessfulPayload);
  }

  return () => {
    offFormbricksEvent(event, handler);
  };
};

const pushToDataLayer = (event: string, payload: unknown): void => {
  try {
    // `Array.isArray`, not `?? []`: a page that set `window.dataLayer = {}` would throw on `.push`.
    if (!Array.isArray(window.dataLayer)) window.dataLayer = [];
    // A key present with `undefined` would replace the `null` sentinel in the spread.
    const definedPayload = Object.fromEntries(
      Object.entries(typeof payload === "object" && payload !== null ? payload : {}).filter(
        ([, value]) => value !== undefined
      )
    );
    window.dataLayer.push({ event, formbricks: { ...EMPTY_DATALAYER_PAYLOAD, ...definedPayload } });
  } catch (error) {
    console.error(`Formbricks: failed to push "${event}" to the dataLayer`, error);
  }
};

/**
 * An `event` message from SDK Core. The host events go to the dataLayer and to subscribers; the debug
 * event only to subscribers (the dataLayer feeds analytics tags, which get no PII) and to the buffer a
 * late subscriber replays; internal events such as `workspace_refreshed` go nowhere.
 */
export const dispatchCoreEvent = (name: string, payload: unknown): void => {
  if (name === DEBUG_EVENT) {
    debugBuffer.push(payload);
    if (debugBuffer.length > MAX_BUFFERED_DEBUG_EVENTS) debugBuffer.shift();
    notifySubscribers(name, payload);
    return;
  }
  if (!HOST_EVENTS.has(name)) return;
  // Taken before the dataLayer push: a tag that subscribes from inside it gets the setup replay, not this too.
  const recipients = subscribersOf(name);
  if (name === SETUP_SUCCESSFUL_EVENT) setupSuccessfulPayload = payload;
  if (name === SETUP_FAILED_EVENT) setupSuccessfulPayload = undefined;
  pushToDataLayer(name, payload);
  notifySubscribers(name, payload, recipients);
};

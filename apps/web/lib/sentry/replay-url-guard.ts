import type { Event, addEventProcessor } from "@sentry/nextjs";
import { scrubSentryEvent } from "@/lib/sentry/scrub-sentry-event";
import { CREDENTIAL_PATH_SEGMENTS, redactUrlCredentials } from "@/lib/utils/redact-url-credentials";

type EventProcessor = Parameters<typeof addEventProcessor>[0];

// Leading segments allow a self-hosted BASE_PATH.
const SIGNED_IN_APP_PATH = /^(?:\/[^/]+)*?\/(?:workspaces|organizations)\//;

/**
 * Links Replay leaves out of a recording, because it stores a link's target as it is: `maskAttributes`
 * does not apply to `href`. Links in a respondent's answer can hold any URL, so `renderHyperlinkedContent`
 * marks those `data-sentry-block`, which Replay blocks by default.
 * The app's own links with a query are left out too: they replay as an empty box, without clicks.
 */
export const REPLAY_BLOCKED_LINKS = [
  'a[href*="="]',
  ...CREDENTIAL_PATH_SEGMENTS.map((segment) => `a[href*="/${segment}/" i]`),
];

/**
 * Whether Session Replay may record the page at `href`. Replay writes the raw page URL into the recording
 * and offers no hook to change it, so a page whose URL can hold a credential is not recorded at all: one
 * with a token in the path, or one with a query or fragment (invite, reset, email change, `?verify=`).
 * Workspace and organization pages keep searches, filters, tabs and a checkout session id there, none of
 * which signs anyone in, so those are recorded with their query.
 */
export const isReplayableUrl = (href: string): boolean => {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (redactUrlCredentials(url.pathname) !== url.pathname) return false;
  return (!url.search && !url.hash) || SIGNED_IN_APP_PATH.test(url.pathname);
};

/**
 * Event processor that checks each replay segment before it is sent, and discards the recording with it.
 * A client-side navigation can reach a page Replay must not record after recording started: from then on
 * every segment is dropped and `onBlocked` runs once.
 */
export const createReplayUrlGuard = (onBlocked: () => void): EventProcessor => {
  let isBlocked = false;

  return (event: Event & { urls?: string[] }) => {
    if (event.type !== "replay_event") return event;
    if (isBlocked) return null;
    if ([globalThis.location.href, ...(event.urls ?? [])].every(isReplayableUrl)) {
      return scrubSentryEvent(event);
    }
    isBlocked = true;
    onBlocked();
    return null;
  };
};

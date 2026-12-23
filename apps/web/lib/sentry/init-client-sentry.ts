import * as Sentry from "@sentry/nextjs";
import { isChromeIosLinkSurveyStackOverflow } from "@/lib/sentry/chrome-ios-stack-overflow-noise";
import {
  SENTRY_CLIENT_RUNTIME_CONFIG_KEY,
  type TSentryClientRuntimeConfig,
} from "@/lib/sentry/client-runtime-config";
import { REPLAY_BLOCKED_LINKS, createReplayUrlGuard, isReplayableUrl } from "@/lib/sentry/replay-url-guard";
import { startCspViolationReporting, stripPageUrls } from "@/lib/sentry/report-csp-violations";
import { scrubSentryEvent, scrubStrings } from "@/lib/sentry/scrub-sentry-event";

let hasInitialized = false;
let hasRequestedReplay = false;

// Upper bound on how long a busy page can hold Replay back before it loads anyway.
const REPLAY_IDLE_TIMEOUT_MS = 5000;

const loadReplay = async () => {
  if (hasRequestedReplay || !isReplayableUrl(window.location.href)) return;
  hasRequestedReplay = true;

  const { replayIntegration } = await import("@/lib/sentry/replay-integration");
  // The page may have changed while the chunk loaded.
  if (!isReplayableUrl(window.location.href)) {
    hasRequestedReplay = false;
    return;
  }

  const replay = replayIntegration({
    maskAllText: true,
    blockAllMedia: true,
    block: REPLAY_BLOCKED_LINKS,
    // Navigation, request and click entries carry URLs of their own.
    beforeAddRecordingEvent: scrubStrings,
  });
  // Stopped in a task of its own: the guard runs inside the flush that Replay still has to finish.
  const stopReplay = () => setTimeout(() => void replay.stop({ flush: false }), 0);
  Sentry.addEventProcessor(createReplayUrlGuard(stopReplay));
  Sentry.addIntegration(replay);
};

/**
 * Adds Session Replay once the page has loaded and gone idle rather than at init, keeping it out of
 * first-load JS. The replay sample rates stay on `Sentry.init`: the integration reads them from the
 * client options when it is added. Errors thrown before it loads are still captured, only without a
 * replay. A page whose URL can hold a credential is never recorded (see `isReplayableUrl`).
 */
const scheduleReplay = () => {
  const load = () => {
    // A replay chunk that fails to load (offline, a deploy in between) must not surface as an error
    // of its own: the page simply runs without Replay.
    loadReplay().catch(() => undefined);
  };

  const loadWhenIdle = () => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(load, { timeout: REPLAY_IDLE_TIMEOUT_MS });
    } else {
      // Safari has no requestIdleCallback.
      setTimeout(load, 0);
    }
  };

  // This runs before hydration. Waiting for `load` keeps the Replay download behind first-load JS
  // even where idle comes early: Safari's timeout fallback, or an idle gap mid-load elsewhere.
  if (document.readyState === "complete") {
    loadWhenIdle();
  } else {
    window.addEventListener("load", loadWhenIdle, { once: true });
  }
};

const initSentry = (config: TSentryClientRuntimeConfig) => {
  if (hasInitialized || !config.dsn) {
    return;
  }

  hasInitialized = true;

  Sentry.init({
    dsn: config.dsn,
    release: config.release,
    environment: config.environment,

    // No tracing while Sentry doesn't update to telemetry 2.0.0 - https://github.com/getsentry/sentry-javascript/issues/15737
    tracesSampleRate: 0,
    // Sentry compares URLs using location.href. In the sandboxed website preview the document
    // has an opaque origin, so its trace headers would force a CORS preflight on the renderer GET.
    ...(window.origin === "null" && { tracePropagationTargets: [] }),

    // Setting this option to true will print useful information to the console while you're setting up Sentry.
    debug: false,

    // Disable telemetry and additional data collection. PII stays off by leaving out both
    // `sendDefaultPii` (deprecated, default false) and `dataCollection`: passing `dataCollection` at all
    // switches every category it omits to Sentry's collect-everything defaults.
    sendClientReports: false,

    replaysOnErrorSampleRate: 1.0,

    // This sets the sample rate to be 10%. You may want this to be 100% while
    // in development and sample at a lower rate in production
    replaysSessionSampleRate: 0.1,

    beforeBreadcrumb(breadcrumb) {
      // A page Replay skipped can lead to one it may record without a reload, as sign-in does. A recording
      // the guard stopped stays off until the next page load.
      if (breadcrumb.category === "navigation" && !hasRequestedReplay) scheduleReplay();
      return breadcrumb;
    },

    beforeSend(event, hint) {
      const error = hint.originalException as Error;

      // @ts-expect-error -- `digest` is attached by Next.js, not part of the Error type
      if (error?.digest === "NEXT_NOT_FOUND") {
        return null;
      }

      if (isChromeIosLinkSurveyStackOverflow(event)) {
        return null;
      }

      // Our links carry credentials in the path or the query; none of them leaves in an event.
      return scrubSentryEvent(stripPageUrls(event));
    },
  });

  startCspViolationReporting();

  scheduleReplay();
};

/**
 * Initialises the browser Sentry client from the config the root layout serialises into the HTML.
 *
 * The instrumentation bundle and the layout's inline config script race: the bundle is loaded with
 * `async`, so a warm cache can execute it before the document body is parsed. Both orders are
 * handled -- if the config is already there we init straight away, otherwise a one-shot accessor
 * inits the moment the inline script assigns it. Either way this runs before hydration and before
 * app code, so module-evaluation and hydration errors are captured.
 *
 * When Sentry is disabled (no DSN, or non-production) the layout renders no script at all, so the
 * accessor is simply never triggered and no DSN reaches the browser.
 */
export const initClientSentryFromRuntimeConfig = () => {
  if (typeof window === "undefined") {
    return;
  }

  const injectedConfig = window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY];

  if (injectedConfig) {
    initSentry(injectedConfig);
    return;
  }

  let config: TSentryClientRuntimeConfig | undefined;

  Object.defineProperty(window, SENTRY_CLIENT_RUNTIME_CONFIG_KEY, {
    configurable: true,
    enumerable: true,
    get: () => config,
    set: (value: TSentryClientRuntimeConfig | undefined) => {
      config = value;

      if (value) {
        initSentry(value);
      }
    },
  });
};

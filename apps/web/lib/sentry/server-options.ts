import type { NodeOptions } from "@sentry/node";
import { SENTRY_DSN, SENTRY_ENVIRONMENT, SENTRY_RELEASE } from "@/lib/constants";
import { isScannerMultipartNoise } from "@/lib/sentry/scanner-noise";
import { scrubSentryEvent } from "@/lib/sentry/scrub-sentry-event";
import { isUntracedFetch } from "@/lib/utils/outbound-tracing";

/**
 * How Sentry is set up in a server process. Next.js and the API server each initialise their own SDK
 * with these options, so an error is filtered and scrubbed the same way whichever process it is from.
 * The fetch integration is passed in because each SDK package exports its own.
 */
export const getSentryServerOptions = (
  nativeNodeFetchIntegration: typeof import("@sentry/node").nativeNodeFetchIntegration
): NodeOptions => ({
  dsn: SENTRY_DSN,
  release: SENTRY_RELEASE,
  environment: SENTRY_ENVIRONMENT,

  // No tracing while Sentry doesn't update to telemetry 2.0.0 - https://github.com/getsentry/sentry-javascript/issues/15737
  tracesSampleRate: 0,

  // Keep Sentry from registering its own TracerProvider; app telemetry is handled by instrumentation-node.ts
  skipOpenTelemetrySetup: true,
  integrations: [nativeNodeFetchIntegration({ ignoreOutgoingRequests: isUntracedFetch })],

  debug: false,

  // Disable telemetry and additional data collection
  // oxlint-disable-next-line typescript/no-deprecated -- Kept explicit until the SDK's next major replaces it with `dataCollection`.
  sendDefaultPii: false,
  sendClientReports: false,

  beforeSend(event, hint) {
    const error = hint.originalException as { digest?: unknown } | null | undefined;

    // Next.js adds `digest` to the errors it throws.
    if (error?.digest === "NEXT_NOT_FOUND") {
      return null;
    }

    // Scanner traffic, not ours: a malformed multipart body that undici rejects before any handler
    // sees it. Scoped on the stack rather than the route -- see `isScannerMultipartNoise`.
    if (isScannerMultipartNoise(event)) {
      return null;
    }

    // Requests carry session cookies, API keys and link tokens; none of them leaves in an event.
    return scrubSentryEvent(event);
  },

  beforeSendTransaction(event) {
    return scrubSentryEvent(event);
  },
});

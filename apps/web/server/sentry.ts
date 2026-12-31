import * as Sentry from "@sentry/node";
import { logger } from "@formbricks/logger";
import { IS_PRODUCTION, SENTRY_DSN } from "@/lib/constants";
import { getSentryServerOptions } from "@/lib/sentry/server-options";

/** Sentry for the API server process, on the same terms as the Next.js process (instrumentation.ts). */
export const initSentry = (): void => {
  if (!IS_PRODUCTION || !SENTRY_DSN) return;
  logger.info("Sentry DSN found, enabling Sentry in the API server");
  Sentry.init(getSentryServerOptions(Sentry.nativeNodeFetchIntegration));
};

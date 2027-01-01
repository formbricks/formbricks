// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/
import * as Sentry from "@sentry/nextjs";
import { logger } from "@formbricks/logger";
import { SENTRY_DSN } from "@/lib/constants";
import { getSentryServerOptions } from "@/lib/sentry/server-options";

if (SENTRY_DSN) {
  logger.info("Sentry DSN found, enabling Sentry on the server");

  Sentry.init(getSentryServerOptions(Sentry.nativeNodeFetchIntegration));
} else {
  logger.warn("Sentry DSN not found, Sentry will be disabled on the server");
}

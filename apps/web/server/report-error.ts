import * as Sentry from "@sentry/node";
import { logger } from "@formbricks/logger";
import { isExpectedError } from "@formbricks/types/errors";
import { loggableError } from "@/lib/utils/loggable-error";
import type { THandlerErrorRequest } from "./app";

/**
 * What the API server does with an error a handler let escape, matching `onRequestError` in
 * instrumentation.ts: expected business errors are not reported, everything else is logged and sent
 * to Sentry.
 *
 * The route pattern is recorded, not the path: a path can carry a secret (a webhook token). The event
 * is not attributed to the signed-in user as `onRequestError` does: that attribution is built on the
 * Next.js Sentry SDK, which this server must not load.
 */
export const reportHandlerError = (error: unknown, request: THandlerErrorRequest): void => {
  if (error instanceof Error && isExpectedError(error)) return;
  const { method, route } = request;
  logger.error({ err: loggableError(error), method, route }, "An API handler failed");
  Sentry.captureException(error, { extra: { method, route } });
};

import * as Sentry from "@sentry/node";
import { logger } from "@formbricks/logger";
import { isExpectedError } from "@formbricks/types/errors";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * What the API server does with an error a handler let escape, matching `onRequestError` in
 * instrumentation.ts: expected business errors are not reported, everything else is logged and sent
 * to Sentry with the request's method and path.
 */
export const reportHandlerError = (error: unknown, request: Request): void => {
  if (error instanceof Error && isExpectedError(error)) return;
  const path = new URL(request.url).pathname;
  logger.error({ err: loggableError(error), method: request.method, path }, "An API handler failed");
  Sentry.captureException(error, { extra: { method: request.method, path } });
};

import "server-only";
import { isAPIError } from "better-auth/api";
import { isUniqueConstraintError } from "@formbricks/database/errors";
import { logger } from "@formbricks/logger";
import {
  INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE,
  PASSWORD_COMPROMISED_ERROR_CODE,
} from "@formbricks/types/errors";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { applyIPRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import {
  noContentResponse,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { PASSWORD_RESET_DISABLED } from "@/lib/constants";
import { getRequestHeaders } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import { isPasswordCompromisedError } from "@/modules/auth/lib/better-auth-hibp";
import { trackPostCommit } from "@/modules/auth/lib/post-commit-outcome";
import { retrySessionCacheCleanup } from "@/modules/auth/lib/session-revocation";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TPasswordResetBody } from "../schemas";

/** A refusal the reset form explains: `details.reason` is the stable code it translates. */
const refused = ({ requestId, instance }: TRequestMeta, reason: string, detail: string) =>
  problemUnprocessableContent(requestId, detail, { instance, details: { reason } });

/**
 * `POST /api/internal/password-resets`: set a new password with a reset token. Pre-login, so charged to the
 * client's IP. Session revocation happens inside Better Auth (`revokeSessionsOnPasswordReset`); the grant
 * revocation, security notification email and audit event run from its after-commit account hook
 * (password-reset-follow-ups.ts, wired in auth-database-hooks.ts).
 */
export async function completePasswordResetOperation({
  body,
  ...context
}: TRequestMeta & { body: TPasswordResetBody }): Promise<Response> {
  const { requestId, instance } = context;
  if (PASSWORD_RESET_DISABLED) return problemForbidden(requestId, "Password reset is disabled", instance);

  const limited = await applyIPRateLimitOrRespond(rateLimitConfigs.auth.resetPassword, context);
  if (limited) return limited;

  const requestHeaders = await getRequestHeaders();
  const outcome = await trackPostCommit(() =>
    auth.api.resetPassword({
      body: { token: body.token, newPassword: body.password },
      headers: requestHeaders,
    })
  );
  if (!outcome.ok) {
    return outcome.committed?.kind === "password-reset"
      ? committedResetWithFailedCleanup(context, outcome.committed.userId, outcome.error)
      : refusalFor(context, outcome.error);
  }

  return noContentResponse({ requestId });
}

/** A reset Better Auth refused, or failed before committing, as the answer the reset form explains. */
const refusalFor = (context: TRequestMeta, error: unknown): Response => {
  // The HIBP plugin rejects a breached password with its own APIError; this MUST precede the catch-all
  // below, which would otherwise call it an invalid or expired link.
  if (isPasswordCompromisedError(error)) {
    return refused(context, PASSWORD_COMPROMISED_ERROR_CODE, "This password has appeared in a data breach.");
  }
  // An invalid, expired or already-used token.
  if (isAPIError(error)) {
    return refused(
      context,
      INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE,
      "The reset link is invalid or has expired."
    );
  }
  // ENG-3258: Better Auth could not see the user's credential row and tried to create a second one. The
  // token is spent by then, so this is an invalid link, not a server error. Logged because the sign-in /
  // reset-request heal should have made it impossible.
  if (isUniqueConstraintError(error)) {
    logger.error(
      { err: loggableError(error) },
      "Password reset collided with an existing credential account"
    );
    return refused(
      context,
      INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE,
      "The reset link is invalid or has expired."
    );
  }
  throw error;
};

/**
 * The reset committed (the password changed, the sessions' rows are gone, the follow-ups ran), but Better
 * Auth's session-cache cleanup failed afterwards and it failed the request (1.7.28+). Retry the cleanup
 * once; if it works, this is an ordinary success. If not, say what happened instead of a 500: the
 * password is changed, and other devices may stay signed in to Better Auth's own routes until their cached
 * session expires. The app's own pages check Postgres on every request, so they already refuse them.
 */
const committedResetWithFailedCleanup = async (
  { requestId }: TRequestMeta,
  userId: string,
  error: unknown
): Promise<Response> => {
  logger.error(
    { userId, err: loggableError(error) },
    "Password reset committed but the session cache cleanup failed"
  );
  if (await retrySessionCacheCleanup(userId)) return noContentResponse({ requestId });
  return successResponse({ otherSessionsSignedOut: false }, { requestId });
};

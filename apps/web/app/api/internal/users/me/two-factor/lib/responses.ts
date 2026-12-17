import "server-only";
import { prisma } from "@formbricks/database";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import {
  problemConflict,
  problemInternalError,
  problemTooManyRequests,
  problemUnauthorized,
  problemUnprocessableContent,
} from "@/app/api/v3/lib/response";
import { TWO_FACTOR_UNREADABLE_MESSAGE } from "@/modules/auth/lib/two-factor-error-codes";

const WRONG_FIELD_REASONS = {
  password: "The password is not correct.",
  code: "The authenticator code is not valid.",
  backupCode: "The backup code is not valid.",
} as const;

export const wrongField = (
  { requestId, instance }: TRequestContext,
  field: keyof typeof WRONG_FIELD_REASONS
): Response => {
  const reason = WRONG_FIELD_REASONS[field];
  return problemUnprocessableContent(requestId, reason, {
    instance,
    invalid_params: [{ name: field, reason }],
  });
};

export const alreadyEnabled = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "Two-factor authentication is already on.", instance, {
    code: "two_factor_already_enabled",
  });

export const notEnabled = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "Two-factor authentication is off.", instance, {
    code: "two_factor_not_enabled",
  });

export const setupNotStarted = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "No two-factor setup has been started. Start over.", instance, {
    code: "two_factor_setup_not_started",
  });

/**
 * Better Auth's verify found neither a session nor a sign-in challenge: the session this request was
 * authenticated with ended while it ran, as when a second click's removal replaced it.
 */
export const sessionGone = ({ requestId, instance }: TRequestContext): Response =>
  problemUnauthorized(requestId, "Session required", instance);

/** The verify hook could not decrypt the setup with the configured keys (ADR 0065). Logged by the hook. */
export const unreadable = ({ requestId, instance }: TRequestContext): Response =>
  problemInternalError(requestId, TWO_FACTOR_UNREADABLE_MESSAGE, instance, "two_factor_unreadable");

/**
 * Better Auth refused the code because the account is locked after failed codes. Better Auth 1.7 locks
 * only sign-in challenges, so a settings request meets this only if a later version also locks session
 * checks; it then answers 429 instead of a 500, with `Retry-After` when the row says when the lock ends.
 */
export const lockedOut = async (
  userId: string,
  { requestId, instance }: TRequestContext
): Promise<Response> => {
  const row = await prisma.twoFactor.findUnique({ where: { userId }, select: { lockedUntil: true } });
  const remainingMs = (row?.lockedUntil?.getTime() ?? 0) - Date.now();
  return problemTooManyRequests(
    requestId,
    "Too many wrong codes. Try again later.",
    remainingMs > 0 ? Math.ceil(remainingMs / 1000) : undefined,
    instance
  );
};

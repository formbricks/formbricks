import "server-only";
import { BASE_ERROR_CODES } from "@better-auth/core/error";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { logger } from "@formbricks/logger";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { noContentResponse } from "@/app/api/v3/lib/response";
import { verifyUserPassword } from "@/lib/user/password";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import {
  LOCKED_ERROR_CODES,
  TWO_FACTOR_ERROR_CODES,
  WRONG_CODE_ERROR_CODES,
  betterAuthErrorCode,
} from "@/modules/auth/lib/better-auth-two-factor-errors";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";
import { TWO_FACTOR_UNREADABLE_CODE } from "@/modules/auth/lib/two-factor-error-codes";
import type { TTwoFactorRemovalBody } from "../schemas";
import { withTwoFactorOperationLock } from "./operation-lock";
import { keepRemovalProof, removalProofDigest, takeRemovalProof } from "./removal-proof";
import { lockedOut, notEnabled, sessionGone, unreadable, wrongField } from "./responses";
import { readSessionTokenToKeep, withSetCookies } from "./session-cookies";
import { afterTwoFactorChange, signOutOtherSessions } from "./side-effects";
import { refuseIneligible, requireTwoFactorUser, startAudit } from "./two-factor-account-checks";
import { finishTwoFactorRemoval, settleFailedRemoval } from "./two-factor-row";

/** Better Auth's codes for an account with 2FA on but nothing to check a code against. */
const NO_FACTOR_ERROR_CODES: ReadonlySet<string> = new Set([
  TWO_FACTOR_ERROR_CODES.TOTP_NOT_ENABLED.code,
  TWO_FACTOR_ERROR_CODES.BACKUP_CODES_NOT_ENABLED.code,
]);

/**
 * The answer to a second factor Better Auth refused, or the error itself when it isn't a refusal. A wrong
 * or reused code, or none to check against (2FA on with no data behind it, which the verify hook could not
 * heal), leaves the factor unproven either way; so does a backup code another request spent at the same
 * moment (Better Auth's compare-and-swap answers 409 to the second).
 */
const secondFactorRefusal = async (
  error: unknown,
  userId: string,
  field: "code" | "backupCode",
  context: TRequestContext
): Promise<Response> => {
  const code = betterAuthErrorCode(error) ?? "";
  if (code === TWO_FACTOR_UNREADABLE_CODE) return unreadable(context);
  if (code === TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE.code) return sessionGone(context);
  if (LOCKED_ERROR_CODES.has(code)) return lockedOut(userId, context);
  if (WRONG_CODE_ERROR_CODES.has(code) || NO_FACTOR_ERROR_CODES.has(code)) return wrongField(context, field);
  if (isAPIError(error) && error.statusCode === 409) return wrongField(context, field);
  throw error;
};

/**
 * Prove the second factor for turning 2FA off: an authenticator code through `verifyTOTP` (whose root hook
 * refuses a reused code) or a backup code through `verifyBackupCode`, which uses it up (ENG-7598). Returns
 * the response to answer with when it is refused, or `null` when the factor checked out.
 */
const verifySecondFactor = async (
  userId: string,
  body: TTwoFactorRemovalBody,
  context: TRequestContext
): Promise<Response | null> => {
  try {
    if ("code" in body) {
      await auth.api.verifyTOTP({ body: { code: body.code }, headers: await headers() });
    } else {
      await auth.api.verifyBackupCode({ body: { code: body.backupCode }, headers: await headers() });
    }
    return null;
  } catch (error) {
    return secondFactorRefusal(error, userId, "code" in body ? "code" : "backupCode", context);
  }
};

/**
 * Prove the second factor, taking this session's removal proof for a backup code a failed removal already spent
 * (`removal-proof.ts`). Returns the response to answer with when it is refused, or the digest a proof for this
 * backup code is kept under (`null` for an authenticator code, or without a session token to bind it to).
 */
const proveSecondFactor = async (
  userId: string,
  body: TTwoFactorRemovalBody,
  context: TRequestContext
): Promise<{ refused: Response } | { proofDigest: string | null }> => {
  const sessionToken =
    "backupCode" in body ? getSessionTokenFromCookieHeader((await headers()).get("cookie")) : null;
  const proofDigest =
    "backupCode" in body && sessionToken ? removalProofDigest(userId, sessionToken, body.backupCode) : null;
  if (proofDigest && (await takeRemovalProof(userId, proofDigest))) {
    logger.warn({ userId }, "Two-factor removal retried with the backup code a failed removal spent");
    return { proofDigest };
  }
  const refused = await verifySecondFactor(userId, body, context);
  return refused ? { refused } : { proofDigest };
};

/**
 * Better Auth's disable: the `Set-Cookie` headers of the session it replaced, or the response to answer with.
 * When it fails after turning 2FA off (`settleFailedRemoval`), the removal stands and is finished by the
 * caller, with no new session to pass through.
 */
const disableWithBetterAuth = async (
  userId: string,
  password: string,
  context: TRequestContext
): Promise<Headers | Response> => {
  try {
    const { headers: setCookies } = await auth.api.disableTwoFactor({
      body: { password },
      headers: await headers(),
      returnHeaders: true,
    });
    return setCookies;
  } catch (error) {
    // The password changed between the two checks.
    if (betterAuthErrorCode(error) === BASE_ERROR_CODES.INVALID_PASSWORD.code) {
      return wrongField(context, "password");
    }
    // The session ended after the factor was checked (a concurrent removal replaced it).
    if (isAPIError(error) && error.statusCode === 401) return sessionGone(context);
    // A partial write: 2FA is off already, so the removal is finished rather than failed.
    const off = await settleFailedRemoval(userId);
    if (off === null) {
      // Whether 2FA turned off is unknown, and a second removal would answer that it is off without signing
      // anything out: sign the other sessions out now, which is right either way.
      await signOutOtherSessions(userId, await readSessionTokenToKeep(userId, new Headers()), "unknown");
    }
    if (!off) throw error;
    logger.error(
      { ...loggableError(error), userId },
      "Two-factor removal failed after turning 2FA off; finishing it"
    );
    return new Headers();
  }
};

/**
 * `POST /api/internal/users/me/two-factor/removal`: turn 2FA off with the password plus a current
 * authenticator code or an unused backup code. The password is checked first, so a mistyped password
 * doesn't spend the code's time step or a backup code. Better Auth deletes the `TwoFactor` row and
 * replaces the session (its `Set-Cookie` is passed through). `finishTwoFactorRemoval` then clears the old
 * `User` columns, so a stale secret can never be copied back by the verify-hook fallback or the 6.4 copy, and
 * turns the flag back off should a verified row be missing (a backstop: the operation lock keeps
 * confirmations out).
 */
export const removeTwoFactorOperation = (
  request: TRequestContext & { body: TTwoFactorRemovalBody }
): Promise<Response> => withTwoFactorOperationLock(request, () => removeTwoFactor(request));

async function removeTwoFactor({
  body,
  ...context
}: TRequestContext & { body: TTwoFactorRemovalBody }): Promise<Response> {
  const user = await requireTwoFactorUser(context);
  if (user instanceof Response) return user;
  startAudit(context.auditLog, user);
  const verifiedWith = "code" in body ? "authenticatorCode" : "backupCode";
  if (context.auditLog) context.auditLog.newObject = { twoFactorAuth: "disabled", verifiedWith };

  const ineligible = await refuseIneligible(user, context, { licence: false });
  if (ineligible) return ineligible;
  if (!user.twoFactorEnabled) return notEnabled(context);

  if (!(await verifyUserPassword(user.id, body.password))) return wrongField(context, "password");

  const proven = await proveSecondFactor(user.id, body, context);
  if ("refused" in proven) return proven.refused;

  let disabled: Headers | Response;
  try {
    disabled = await disableWithBetterAuth(user.id, body.password, context);
  } catch (error) {
    // 2FA is still on, or its state unknown, and a backup code is spent: this session may retry with it.
    if (proven.proofDigest) await keepRemovalProof(user.id, proven.proofDigest);
    throw error;
  }
  if (disabled instanceof Response) return disabled;
  const setCookies = disabled;
  // The sign-out ends every other session; this moment bounds its retry.
  const changedAt = new Date();

  try {
    await finishTwoFactorRemoval(user.id);
  } catch (error) {
    // Better Auth has turned the flag off and deleted the row, and the operation lock kept any confirmation
    // out meanwhile, so 2FA is off. The old columns stay set, which the verify-hook fallback ignores while
    // `twoFactorEnabled` is off. The removal itself stands.
    logger.error(
      { ...loggableError(error), userId: user.id },
      "Two-factor removal could not finish on the User row"
    );
  }

  await afterTwoFactorChange({
    user,
    change: "disabled",
    keepSessionToken: await readSessionTokenToKeep(user.id, setCookies),
    changedAt,
  });
  return withSetCookies(noContentResponse({ requestId: context.requestId }), setCookies);
}

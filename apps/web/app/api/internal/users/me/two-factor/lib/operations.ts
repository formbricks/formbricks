import "server-only";
import { BASE_ERROR_CODES } from "@better-auth/core/error";
import { isAPIError } from "better-auth/api";
import qrcode from "qrcode";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { problemInternalError, successResponse } from "@/app/api/v3/lib/response";
import { getRequestHeaders } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import {
  LOCKED_ERROR_CODES,
  TWO_FACTOR_ERROR_CODES,
  WRONG_CODE_ERROR_CODES,
  betterAuthErrorCode,
} from "@/modules/auth/lib/better-auth-two-factor-errors";
import { expiredSessionCookiesFor } from "@/modules/auth/lib/committed-change-response";
import { revokeSessionByToken } from "@/modules/auth/lib/session-revocation";
import { TWO_FACTOR_UNREADABLE_CODE } from "@/modules/auth/lib/two-factor-error-codes";
import type { TTwoFactorConfirmationBody, TTwoFactorEnrollmentBody } from "../schemas";
import { serializeTwoFactorConfirmation, serializeTwoFactorEnrollment } from "../serializers";
import { withTwoFactorOperationLock } from "./operation-lock";
import { alreadyEnabled, lockedOut, sessionGone, setupNotStarted, unreadable, wrongField } from "./responses";
import { readSessionTokenToKeep, withSetCookies } from "./session-cookies";
import { afterTwoFactorChange, signOutOtherSessions } from "./side-effects";
import { refuseIneligible, requireTwoFactorUser, startAudit } from "./two-factor-account-checks";
import {
  clearAbandonedOldSetup,
  clearInertTwoFactorRow,
  settleFailedConfirmation,
  turnOnForSignIn,
} from "./two-factor-row";

/** The base32 key an authenticator app shows for typing in by hand, read from the URI Better Auth built. */
const manualEntryKeyOf = (totpUri: string): string => {
  const secret = new URL(totpUri).searchParams.get("secret");
  if (!secret) throw new Error("Better Auth returned a TOTP URI without a secret");
  return secret;
};

/**
 * Starts a setup with Better Auth: the TOTP URI, or the response to answer with. Better Auth checks the
 * password before it refuses an existing verified row, so only the account's owner gets an inert row
 * cleared, and the setup is started once more without it.
 */
const startSetup = async (
  userId: string,
  password: string,
  context: TRequestContext,
  retried = false
): Promise<string | Response> => {
  try {
    const result = await auth.api.enableTwoFactor({ body: { password }, headers: await getRequestHeaders() });
    if (!("totpURI" in result) || !result.totpURI) {
      throw new Error("Better Auth started a two-factor setup without a TOTP URI");
    }
    return result.totpURI;
  } catch (error) {
    const code = betterAuthErrorCode(error);
    if (code === BASE_ERROR_CODES.INVALID_PASSWORD.code) return wrongField(context, "password");
    // The session ended before Better Auth read it: a removal this request waited for replaced it.
    if (isAPIError(error) && error.statusCode === 401) return sessionGone(context);
    if (code !== TWO_FACTOR_ERROR_CODES.TOTP_ALREADY_ENABLED.code) throw error;
    if (retried || !(await clearInertTwoFactorRow(userId))) return alreadyEnabled(context);
    return startSetup(userId, password, context, true);
  }
};

/**
 * `POST /api/internal/users/me/two-factor/enrollment`: start a setup with the account password. Better Auth
 * creates an unverified `TwoFactor` row (replacing a pending one) and returns the TOTP URI; the QR code is
 * built from it here. The backup codes Better Auth generates now are not returned: they are read once, at
 * confirmation. Nothing changes for sign-in until a code confirms the setup.
 */
export const startTwoFactorEnrollmentOperation = (
  request: TRequestContext & { body: TTwoFactorEnrollmentBody }
): Promise<Response> => withTwoFactorOperationLock(request, () => startEnrollment(request));

async function startEnrollment({
  body,
  ...context
}: TRequestContext & { body: TTwoFactorEnrollmentBody }): Promise<Response> {
  const user = await requireTwoFactorUser(context);
  if (user instanceof Response) return user;
  startAudit(context.auditLog, user);

  const ineligible = await refuseIneligible(user, context, { licence: true });
  if (ineligible) return ineligible;
  // Checked on the `User` flag, not only on Better Auth's row, so an account with only old data can't be
  // set up again over its active factor.
  if (user.twoFactorEnabled) return alreadyEnabled(context);

  const totpUri = await startSetup(user.id, body.password, context);
  if (totpUri instanceof Response) return totpUri;

  // Better Auth replaces a pending row in place with the new secret, keeping our column: a step claimed on
  // the old secret would refuse a valid code on the new one for up to a minute.
  await prisma.twoFactor.updateMany({
    where: { userId: user.id, verified: false },
    data: { lastAcceptedStep: null },
  });

  if (context.auditLog) context.auditLog.newObject = { twoFactorAuth: "setup" };
  return successResponse(
    serializeTwoFactorEnrollment({
      totpUri,
      qrCodeDataUrl: await qrcode.toDataURL(totpUri),
      secret: manualEntryKeyOf(totpUri),
    }),
    { requestId: context.requestId, status: 201 }
  );
}

/**
 * Confirm the pending setup with `verifyTOTP`: the `Set-Cookie` headers of the session Better Auth replaced,
 * or the response to answer with. The root verify hook refuses a reused code (ADR 0065), which answers like
 * a wrong one.
 */
const confirmPendingSetup = async (
  userId: string,
  code: string,
  context: TRequestContext
): Promise<Headers | Response> => {
  try {
    const { headers: setCookies } = await auth.api.verifyTOTP({
      body: { code },
      headers: await getRequestHeaders(),
      returnHeaders: true,
    });
    return setCookies;
  } catch (error) {
    const errorCode = betterAuthErrorCode(error);
    if (errorCode === null) throw error;
    if (WRONG_CODE_ERROR_CODES.has(errorCode)) return wrongField(context, "code");
    if (errorCode === TWO_FACTOR_ERROR_CODES.TOTP_NOT_ENABLED.code) return setupNotStarted(context);
    if (LOCKED_ERROR_CODES.has(errorCode)) return lockedOut(userId, context);
    if (errorCode === TWO_FACTOR_UNREADABLE_CODE) return unreadable(context);
    if (errorCode === TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE.code) return sessionGone(context);
    throw error;
  }
};

/** Better Auth's verify threw, and what it left couldn't be read either: 2FA may be on or off. */
const OUTCOME_UNKNOWN = Symbol("two-factor confirmation outcome unknown");

/**
 * `confirmPendingSetup`, settling what Better Auth left when its verify throws something it doesn't answer
 * with (`settleFailedConfirmation`): a confirmation it completed is finished by the caller, with no new
 * session to pass through (the one it minted was lost with the throw), and a partial turn-on is undone and
 * fails the request. When even that can't be read, the outcome is unknown (`OUTCOME_UNKNOWN`), and the next
 * 2FA request repairs a partial turn-on (`requireTwoFactorUser`).
 */
const confirmPendingSetupOrSettle = async (
  userId: string,
  code: string,
  context: TRequestContext
): Promise<Headers | Response | typeof OUTCOME_UNKNOWN> => {
  try {
    return await confirmPendingSetup(userId, code, context);
  } catch (error) {
    let settled: Awaited<ReturnType<typeof settleFailedConfirmation>>;
    try {
      settled = await settleFailedConfirmation(userId);
    } catch (settleError) {
      logger.error(
        { ...loggableError(error), userId },
        "Two-factor verification failed, and what it left couldn't be read"
      );
      logger.error({ ...loggableError(settleError), userId }, "Reading what the verification left failed");
      return OUTCOME_UNKNOWN;
    }
    if (settled !== "confirmed") {
      if (settled === "undone") logger.warn({ userId }, "Two-factor verification failed partway; undone");
      throw error;
    }
    logger.error(
      { ...loggableError(error), userId },
      "Two-factor verification failed after confirming the setup; finishing it"
    );
    return new Headers();
  }
};

/**
 * The backup codes of a setup just confirmed, read once (`viewBackupCodes`, its only caller), or `null`
 * when they can't be read. 2FA is already on by then, so a failure here must not skip what follows.
 */
const readBackupCodesOnce = async (userId: string): Promise<string[] | null> => {
  try {
    return (await auth.api.viewBackupCodes({ body: { userId } })).backupCodes;
  } catch (error) {
    logger.error({ ...loggableError(error), userId }, "2FA is on but its backup codes can't be read");
    return null;
  }
};

const confirmationIncomplete = ({ requestId, instance }: TRequestContext): Response =>
  problemInternalError(
    requestId,
    "Two-factor authentication couldn't be turned on. Enter the next code to try again.",
    instance,
    "two_factor_confirmation_incomplete"
  );

// Distinct from `confirmationIncomplete`: 2FA may be on, so the client must not take the setup for pending.
const confirmationUnknown = ({ requestId, instance }: TRequestContext): Response =>
  problemInternalError(
    requestId,
    "It couldn't be confirmed whether two-factor authentication was turned on. Reload the page to see it.",
    instance,
    "two_factor_confirmation_unknown"
  );

/**
 * Unknown whether 2FA is on: signing the other sessions out is right either way, while the mail and the
 * backup codes would claim a change that may not have happened.
 */
const answerOutcomeUnknown = async (
  userId: string,
  setCookies: Headers,
  context: TRequestContext
): Promise<Response> => {
  await signOutOtherSessions(userId, await readSessionTokenToKeep(userId, setCookies), "unknown");
  return withSetCookies(confirmationUnknown(context), setCookies);
};

/**
 * The answer to a confirmation whose setup an SSO recovery removed while Better Auth verified it: the account now
 * belongs to whoever recovered it, so this browser is signed out. Better Auth may already have replaced its session,
 * possibly after the recovery's own sign-out ran: that session (or, when it minted none, the request's own) is
 * revoked, and the response expires the session cookies. `nextCookies` has mirrored the new cookie into Next's
 * store, and the response's own cookies win over it by name, so the expiry is what the browser keeps.
 */
const refuseAfterReclaim = async (
  userId: string,
  setCookies: Headers,
  context: TRequestContext
): Promise<Response> => {
  const browserSession = await readSessionTokenToKeep(userId, setCookies);
  if (browserSession) {
    try {
      await revokeSessionByToken(browserSession);
    } catch (error) {
      logger.error(
        { ...loggableError(error), userId },
        "Could not revoke the session of a confirmation an SSO recovery overtook"
      );
    }
  }
  const response = setupNotStarted(context);
  const { authCookies } = await auth.$context;
  // The names the request carried and the ones Better Auth just set (a new cache cookie may come in chunks).
  const cookieNames = [
    (await getRequestHeaders()).get("cookie"),
    ...setCookies.getSetCookie().map((cookie) => cookie.split(";", 1)[0]),
  ];
  const expired = expiredSessionCookiesFor(cookieNames.filter(Boolean).join("; "), {
    sessionToken: authCookies.sessionToken,
    sessionData: authCookies.sessionData,
    dontRememberToken: authCookies.dontRememberToken,
  });
  for (const cookie of expired) response.headers.append("Set-Cookie", cookie);
  return response;
};

/**
 * `POST /api/internal/users/me/two-factor/enrollment/confirmation`: confirm the pending setup with an
 * authenticator code. Better Auth marks the row verified, turns 2FA on and replaces the session; its
 * `Set-Cookie` is passed through. The backup codes are then read once, with `viewBackupCodes`, the only
 * caller of it, and returned: no route returns them again. Every other session is signed out and the user
 * is emailed after the change has committed.
 */
export const confirmTwoFactorEnrollmentOperation = (
  request: TRequestContext & { body: TTwoFactorConfirmationBody }
): Promise<Response> => withTwoFactorOperationLock(request, () => confirmEnrollment(request));

async function confirmEnrollment({
  body,
  ...context
}: TRequestContext & { body: TTwoFactorConfirmationBody }): Promise<Response> {
  const user = await requireTwoFactorUser(context);
  if (user instanceof Response) return user;
  startAudit(context.auditLog, user);

  const ineligible = await refuseIneligible(user, context, { licence: true });
  if (ineligible) return ineligible;
  // Checked before the code, so a confirmation that can only fail doesn't use up the code's time step.
  if (user.twoFactorEnabled) return alreadyEnabled(context);
  if (!user.twoFactor || user.twoFactor.verified) return setupNotStarted(context);
  // Before Better Auth turns the flag on: a failure here fails the request with nothing changed.
  await clearAbandonedOldSetup(user.id);

  const verified = await confirmPendingSetupOrSettle(user.id, body.code, context);
  if (verified instanceof Response) return verified;
  if (verified === OUTCOME_UNKNOWN) return answerOutcomeUnknown(user.id, new Headers(), context);
  const setCookies = verified;

  const turnedOn = await turnOnForSignIn(user.id);
  if (turnedOn === null) return answerOutcomeUnknown(user.id, setCookies, context);
  // The setup was removed meanwhile: only an SSO recovery does that, so the account has been taken back, and
  // the user starts over.
  if (turnedOn === "missing") return refuseAfterReclaim(user.id, setCookies, context);
  if (turnedOn === "pending") return withSetCookies(confirmationIncomplete(context), setCookies);

  // From here 2FA is on: nothing below may skip the sign-out, the audit or the mail. The sign-out ends
  // every other session, and its retry the same ones, so a sign-in after it (which met 2FA) is kept.
  if (context.auditLog) context.auditLog.newObject = { twoFactorAuth: "enabled" };
  const backupCodes = await readBackupCodesOnce(user.id);

  // No session to keep means this browser's goes with the others: say so, so the user signs in again
  // after saving the codes instead of finding the next request refused.
  const keepSessionToken = await readSessionTokenToKeep(user.id, setCookies);
  await afterTwoFactorChange({ user, change: "enabled", keepSessionToken });
  const response = backupCodes
    ? successResponse(
        serializeTwoFactorConfirmation({ backupCodes, signInAgain: keepSessionToken === null }),
        {
          requestId: context.requestId,
        }
      )
    : problemInternalError(
        context.requestId,
        "Two-factor authentication is on, but your backup codes couldn't be shown. Turn it off and on again to get new ones.",
        context.instance,
        "two_factor_backup_codes_unavailable"
      );
  return withSetCookies(response, setCookies);
}

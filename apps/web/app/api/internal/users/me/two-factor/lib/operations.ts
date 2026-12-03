import "server-only";
import { BASE_ERROR_CODES } from "@better-auth/core/error";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import qrcode from "qrcode";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemInternalError,
  problemTooManyRequests,
  problemUnauthorized,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { verifyUserPassword } from "@/lib/user/password";
import {
  type TTwoFactorAccount,
  getTwoFactorAccount,
  hasPendingTwoFactorSetup,
} from "@/lib/user/two-factor-account";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import {
  LOCKED_ERROR_CODES,
  TWO_FACTOR_ERROR_CODES,
  WRONG_CODE_ERROR_CODES,
  betterAuthErrorCode,
} from "@/modules/auth/lib/better-auth-two-factor-errors";
import {
  TWO_FACTOR_UNREADABLE_CODE,
  TWO_FACTOR_UNREADABLE_MESSAGE,
} from "@/modules/auth/lib/two-factor-error-codes";
import { getIsTwoFactorAuthEnabled } from "@/modules/ee/license-check/lib/utils";
import type { TTwoFactorConfirmationBody, TTwoFactorEnrollmentBody, TTwoFactorRemovalBody } from "../schemas";
import { withTwoFactorOperationLock } from "./operation-lock";
import { readSessionTokenToKeep, withSetCookies } from "./session-cookies";
import { afterTwoFactorChange, signOutOtherSessions } from "./side-effects";
import {
  clearInertTwoFactorRow,
  finishTwoFactorRemoval,
  settleFailedRemoval,
  turnOnForSignIn,
  undoPartialTurnOn,
} from "./two-factor-row";

/** Where a user's 2FA stands, as the audit log records it. */
type TTwoFactorState = "disabled" | "setup" | "enabled";

const stateOf = (user: TTwoFactorAccount): TTwoFactorState => {
  if (user.twoFactorEnabled) return "enabled";
  return hasPendingTwoFactorSetup(user) ? "setup" : "disabled";
};

/**
 * The signed-in user's 2FA standing, read fresh. Everything here acts on the caller's own account, so the
 * session is the authorization.
 */
const requireTwoFactorUser = async ({
  authentication,
  requestId,
  instance,
}: TRequestContext): Promise<Response | TTwoFactorAccount> => {
  const actor = getV3AuthorizationActor(authentication);
  if (actor?.type !== "user") return problemUnauthorized(requestId, "Session required", instance);
  const user = await getTwoFactorAccount(actor.id);
  return user ?? problemUnauthorized(requestId, "Session required", instance);
};

/** Fill in who the audit entry is about and where they started, before anything can fail. */
const startAudit = (auditLog: TV3AuditLog | undefined, user: TTwoFactorAccount): void => {
  if (!auditLog) return;
  auditLog.targetId = user.id;
  auditLog.oldObject = { twoFactorAuth: stateOf(user) };
};

/**
 * Refuses an account 2FA isn't for: one without a password has no password sign-in for a second factor
 * to protect (`TTwoFactorAccount.hasPassword`, the same read the 2FA setting renders from). Starting and
 * confirming a setup also need the licence; turning 2FA off doesn't, so a lapsed licence never traps it on.
 */
const refuseIneligible = async (
  user: TTwoFactorAccount,
  { requestId, instance }: TRequestContext,
  { licence }: { licence: boolean }
): Promise<Response | null> => {
  if (!user.hasPassword) {
    return problemForbidden(
      requestId,
      "Two-factor authentication is not available for single sign-on accounts.",
      instance
    );
  }
  if (licence && !(await getIsTwoFactorAuthEnabled())) {
    return problemForbidden(
      requestId,
      "Two-factor authentication is not available on this instance.",
      instance
    );
  }
  return null;
};

const WRONG_FIELD_REASONS = {
  password: "The password is not correct.",
  code: "The authenticator code is not valid.",
  backupCode: "The backup code is not valid.",
} as const;

const wrongField = (
  { requestId, instance }: TRequestContext,
  field: keyof typeof WRONG_FIELD_REASONS
): Response => {
  const reason = WRONG_FIELD_REASONS[field];
  return problemUnprocessableContent(requestId, reason, {
    instance,
    invalid_params: [{ name: field, reason }],
  });
};

const alreadyEnabled = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "Two-factor authentication is already on.", instance, {
    code: "two_factor_already_enabled",
  });

const notEnabled = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "Two-factor authentication is off.", instance, {
    code: "two_factor_not_enabled",
  });

const setupNotStarted = ({ requestId, instance }: TRequestContext): Response =>
  problemConflict(requestId, "No two-factor setup has been started. Start over.", instance, {
    code: "two_factor_setup_not_started",
  });

/**
 * Better Auth's verify found neither a session nor a sign-in challenge: the session this request was
 * authenticated with ended while it ran, as when a second click's removal replaced it.
 */
const sessionGone = ({ requestId, instance }: TRequestContext): Response =>
  problemUnauthorized(requestId, "Session required", instance);

/** The verify hook could not decrypt the setup with the configured keys (ADR 0065). Logged by the hook. */
const unreadable = ({ requestId, instance }: TRequestContext): Response =>
  problemInternalError(requestId, TWO_FACTOR_UNREADABLE_MESSAGE, instance, "two_factor_unreadable");

/**
 * Better Auth refused the code because the account is locked after failed codes. Better Auth 1.7 locks
 * only sign-in challenges, so a settings request meets this only if a later version also locks session
 * checks; it then answers 429 instead of a 500, with `Retry-After` when the row says when the lock ends.
 */
const lockedOut = async (userId: string, { requestId, instance }: TRequestContext): Promise<Response> => {
  const row = await prisma.twoFactor.findUnique({ where: { userId }, select: { lockedUntil: true } });
  const remainingMs = (row?.lockedUntil?.getTime() ?? 0) - Date.now();
  return problemTooManyRequests(
    requestId,
    "Too many wrong codes. Try again later.",
    remainingMs > 0 ? Math.ceil(remainingMs / 1000) : undefined,
    instance
  );
};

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
    const result = await auth.api.enableTwoFactor({ body: { password }, headers: await headers() });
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
    { totpUri, qrCodeDataUrl: await qrcode.toDataURL(totpUri), secret: manualEntryKeyOf(totpUri) },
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
      headers: await headers(),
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

/**
 * `confirmPendingSetup`, undoing a partial turn-on when Better Auth's verify throws something it doesn't
 * answer with (`undoPartialTurnOn`). The undo is best effort: its failure is logged, and the original error
 * is what the request fails with.
 */
const confirmPendingSetupOrUndo = async (
  userId: string,
  code: string,
  context: TRequestContext
): Promise<Headers | Response> => {
  try {
    return await confirmPendingSetup(userId, code, context);
  } catch (error) {
    try {
      await undoPartialTurnOn(userId);
    } catch (undoError) {
      logger.error(
        { ...loggableError(undoError), userId },
        "Two-factor verification failed, and a partial turn-on couldn't be undone"
      );
    }
    throw error;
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

  const verified = await confirmPendingSetupOrUndo(user.id, body.code, context);
  if (verified instanceof Response) return verified;
  const setCookies = verified;

  const turnedOn = await turnOnForSignIn(user.id);
  if (turnedOn !== true) {
    // Unknown whether 2FA is on: signing the other sessions out is right either way, while the mail and the
    // backup codes would claim a change that may not have happened.
    if (turnedOn === null) {
      await signOutOtherSessions(user.id, await readSessionTokenToKeep(user.id, setCookies), "unknown");
    }
    return withSetCookies(confirmationIncomplete(context), setCookies);
  }

  // From here 2FA is on: nothing below may skip the sign-out, the audit or the mail.
  if (context.auditLog) context.auditLog.newObject = { twoFactorAuth: "enabled" };
  const backupCodes = await readBackupCodesOnce(user.id);

  await afterTwoFactorChange({
    user,
    change: "enabled",
    keepSessionToken: await readSessionTokenToKeep(user.id, setCookies),
  });
  const response = backupCodes
    ? successResponse({ backupCodes }, { requestId: context.requestId })
    : problemInternalError(
        context.requestId,
        "Two-factor authentication is on, but your backup codes couldn't be shown. Turn it off and on again to get new ones.",
        context.instance,
        "two_factor_backup_codes_unavailable"
      );
  return withSetCookies(response, setCookies);
}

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
 * `POST /api/internal/users/me/two-factor/removal`: turn 2FA off with the password plus a current
 * authenticator code or an unused backup code. The password is checked first, so a mistyped password
 * doesn't spend the code's time step or a backup code. Better Auth deletes the `TwoFactor` row and
 * replaces the session (its `Set-Cookie` is passed through). `finishTwoFactorRemoval` then clears the old
 * `User` columns, so a stale secret can never be copied back by the verify-hook fallback or the 6.4 copy, and
 * turns the flag back off should a verified row be missing (a backstop: the operation lock keeps
 * confirmations out).
 */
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
    if (!(await settleFailedRemoval(userId))) throw error;
    logger.error(
      { ...loggableError(error), userId },
      "Two-factor removal failed after turning 2FA off; finishing it"
    );
    return new Headers();
  }
};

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

  const refused = await verifySecondFactor(user.id, body, context);
  if (refused) return refused;

  const disabled = await disableWithBetterAuth(user.id, body.password, context);
  if (disabled instanceof Response) return disabled;
  const setCookies = disabled;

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
  });
  return withSetCookies(noContentResponse({ requestId: context.requestId }), setCookies);
}

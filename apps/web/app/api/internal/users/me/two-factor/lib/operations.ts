import "server-only";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import qrcode from "qrcode";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TUserLocale } from "@formbricks/types/user";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemInternalError,
  problemUnauthorized,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { credentialPasswordAccountWhere, verifyUserPassword } from "@/lib/user/password";
import { loggableError } from "@/lib/utils/loggable-error";
import { auth } from "@/modules/auth/lib/auth";
import { TWO_FACTOR_UNREADABLE_CODE } from "@/modules/auth/lib/two-factor-error-codes";
import { getIsTwoFactorAuthEnabled } from "@/modules/ee/license-check/lib/utils";
import type { TTwoFactorConfirmationBody, TTwoFactorEnrollmentBody, TTwoFactorRemovalBody } from "../schemas";
import { readNewSessionToken, withSetCookies } from "./session-cookies";
import { afterTwoFactorChange } from "./side-effects";

/** Where a user's 2FA stands, as the audit log records it. */
type TTwoFactorState = "disabled" | "setup" | "enabled";

type TTwoFactorUser = {
  id: string;
  email: string;
  locale: TUserLocale;
  /** Whether the account can sign in with a password: 2FA protects that sign-in and nothing else. */
  hasPassword: boolean;
  twoFactorEnabled: boolean;
  /** Better Auth's row: unverified while a setup is pending, verified once it is confirmed. */
  twoFactor: { verified: boolean } | null;
};

const stateOf = (user: TTwoFactorUser): TTwoFactorState => {
  if (user.twoFactorEnabled) return "enabled";
  return user.twoFactor && !user.twoFactor.verified ? "setup" : "disabled";
};

/**
 * The signed-in user, read fresh, with the state of their 2FA: `User.twoFactorEnabled` (which an account
 * with only old data also has) and Better Auth's `TwoFactor` row. Everything here acts on the caller's own
 * account, so the session is the authorization.
 */
const requireTwoFactorUser = async ({
  authentication,
  requestId,
  instance,
}: TRequestContext): Promise<Response | TTwoFactorUser> => {
  const actor = getV3AuthorizationActor(authentication);
  if (actor?.type !== "user") return problemUnauthorized(requestId, "Session required", instance);
  const user = await prisma.user.findUnique({
    where: { id: actor.id },
    select: {
      id: true,
      email: true,
      locale: true,
      twoFactorEnabled: true,
      twoFactor: { select: { verified: true } },
      // The credential account, which holds the password (`verifyUserPassword` reads the same row).
      accounts: { where: credentialPasswordAccountWhere(actor.id), select: { id: true }, take: 1 },
    },
  });
  if (!user) return problemUnauthorized(requestId, "Session required", instance);
  const { accounts, ...rest } = user;
  // The column is a plain string holding a `ZUserLocale` value (same cast as `getUserLocale` in auth.ts).
  return { ...rest, locale: user.locale as TUserLocale, hasPassword: accounts.length > 0 };
};

/** Fill in who the audit entry is about and where they started, before anything can fail. */
const startAudit = (auditLog: TV3AuditLog | undefined, user: TTwoFactorUser): void => {
  if (!auditLog) return;
  auditLog.targetId = user.id;
  auditLog.oldObject = { twoFactorAuth: stateOf(user) };
};

/**
 * Refuses an account 2FA isn't for. An SSO-only account has no password sign-in for a second factor to
 * protect. Read from the credential account rather than `User.identityProvider`: SSO recovery sets the
 * provider on an owner who keeps their password and 2FA, and refusing them here would trap 2FA on.
 * Starting and confirming a setup also need the licence; turning 2FA off doesn't, so a lapsed licence
 * never traps it on.
 */
const refuseIneligible = async (
  user: TTwoFactorUser,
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

/** Better Auth's error code for an `APIError`, or `null` for anything else. */
const betterAuthErrorCode = (error: unknown): string | null => {
  if (!isAPIError(error)) return null;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : null;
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
const INVALID_TWO_FACTOR_COOKIE = "INVALID_TWO_FACTOR_COOKIE";
const sessionGone = ({ requestId, instance }: TRequestContext): Response =>
  problemUnauthorized(requestId, "Session required", instance);

/** The verify hook could not decrypt the setup with the configured keys (ADR 0062). Logged by the hook. */
const unreadable = ({ requestId, instance }: TRequestContext): Response =>
  problemInternalError(
    requestId,
    "We can't check your two-factor code. Contact your administrator.",
    instance,
    "two_factor_unreadable"
  );

/**
 * A verified row while 2FA is off: left by a turn-off that cleared only the `User` columns (5.2 kept the
 * row). Sign-in ignores it, since it reads `User.twoFactorEnabled`, but Better Auth's enable refuses to
 * replace a verified row, so the user could never set 2FA up again and would be told it is already on.
 * Deleted in one statement, and only while 2FA is still off and the row has never accepted a code: every
 * setup confirmed since 6.3 claims a step, so a row confirmed a moment ago, whose `User` flag a stale
 * session snapshot left for the route to set, is never taken for a leftover.
 */
const clearInertTwoFactorRow = async (user: TTwoFactorUser): Promise<void> => {
  if (!user.twoFactor?.verified) return;
  await prisma.twoFactor.deleteMany({
    where: { userId: user.id, verified: true, lastAcceptedStep: null, user: { twoFactorEnabled: false } },
  });
};

/** The base32 key an authenticator app shows for typing in by hand, read from the URI Better Auth built. */
const manualEntryKeyOf = (totpUri: string): string => {
  const secret = new URL(totpUri).searchParams.get("secret");
  if (!secret) throw new Error("Better Auth returned a TOTP URI without a secret");
  return secret;
};

/**
 * `POST /api/internal/users/me/two-factor/enrollment`: start a setup with the account password. Better Auth
 * creates an unverified `TwoFactor` row (replacing a pending one) and returns the TOTP URI; the QR code is
 * built from it here. The backup codes Better Auth generates now are not returned: they are read once, at
 * confirmation. Nothing changes for sign-in until a code confirms the setup.
 */
export async function startTwoFactorEnrollmentOperation({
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
  await clearInertTwoFactorRow(user);

  let totpUri: string;
  try {
    const result = await auth.api.enableTwoFactor({
      body: { password: body.password },
      headers: await headers(),
    });
    if (!("totpURI" in result) || !result.totpURI) {
      throw new Error("Better Auth started a two-factor setup without a TOTP URI");
    }
    totpUri = result.totpURI;
  } catch (error) {
    const code = betterAuthErrorCode(error);
    if (code === "INVALID_PASSWORD") return wrongField(context, "password");
    if (code === "TOTP_ALREADY_ENABLED") return alreadyEnabled(context);
    throw error;
  }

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
 * or the response to answer with. The root verify hook refuses a reused code (ADR 0062), which answers like
 * a wrong one.
 */
const confirmPendingSetup = async (code: string, context: TRequestContext): Promise<Headers | Response> => {
  try {
    const { headers: setCookies } = await auth.api.verifyTOTP({
      body: { code },
      headers: await headers(),
      returnHeaders: true,
    });
    return setCookies;
  } catch (error) {
    const errorCode = betterAuthErrorCode(error);
    if (errorCode === "INVALID_CODE") return wrongField(context, "code");
    if (errorCode === "TOTP_NOT_ENABLED") return setupNotStarted(context);
    if (errorCode === TWO_FACTOR_UNREADABLE_CODE) return unreadable(context);
    if (errorCode === INVALID_TWO_FACTOR_COOKIE) return sessionGone(context);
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

/**
 * `POST /api/internal/users/me/two-factor/enrollment/confirmation`: confirm the pending setup with an
 * authenticator code. Better Auth marks the row verified, turns 2FA on and replaces the session; its
 * `Set-Cookie` is passed through. The backup codes are then read once, with `viewBackupCodes`, the only
 * caller of it, and returned: no route returns them again. Every other session is signed out and the user
 * is emailed after the change has committed.
 */
export async function confirmTwoFactorEnrollmentOperation({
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

  const verified = await confirmPendingSetup(body.code, context);
  if (verified instanceof Response) return verified;
  const setCookies = verified;

  // Better Auth sets `User.twoFactorEnabled` only when the session's snapshot of the user says it is off.
  // A snapshot older than a change made outside Better Auth (the legacy turn-off action) says on, and
  // the row would be verified while sign-in still skipped the second factor. So it is set here too.
  // Better Auth has committed by now, so a failure here is logged rather than skipping what follows.
  try {
    await prisma.user.updateMany({
      where: { id: user.id, twoFactorEnabled: false },
      data: { twoFactorEnabled: true },
    });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId: user.id },
      "2FA confirmed but User.twoFactorEnabled not set"
    );
  }

  // From here 2FA is on: nothing below may skip the sign-out, the audit or the mail.
  if (context.auditLog) context.auditLog.newObject = { twoFactorAuth: "enabled" };
  const backupCodes = await readBackupCodesOnce(user.id);

  await afterTwoFactorChange({
    user,
    change: "enabled",
    keepSessionToken: await readNewSessionToken(setCookies),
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

/**
 * Prove the second factor for turning 2FA off: an authenticator code through `verifyTOTP` (whose root hook
 * refuses a reused code) or a backup code through `verifyBackupCode`, which uses it up (ENG-7598). Returns
 * the 422 or 409 to answer with, or `null` when the factor checked out.
 */
const verifySecondFactor = async (
  body: TTwoFactorRemovalBody,
  context: TRequestContext
): Promise<Response | null> => {
  const field = "code" in body ? "code" : "backupCode";
  try {
    if ("code" in body) {
      await auth.api.verifyTOTP({ body: { code: body.code }, headers: await headers() });
    } else {
      await auth.api.verifyBackupCode({ body: { code: body.backupCode }, headers: await headers() });
    }
    return null;
  } catch (error) {
    const code = betterAuthErrorCode(error);
    if (code === TWO_FACTOR_UNREADABLE_CODE) return unreadable(context);
    if (code === INVALID_TWO_FACTOR_COOKIE) return sessionGone(context);
    // A wrong or reused code, or none to check against (2FA on with no data behind it, which the verify
    // hook could not heal): the factor is not proven either way.
    if (
      code === "INVALID_CODE" ||
      code === "INVALID_BACKUP_CODE" ||
      code === "TOTP_NOT_ENABLED" ||
      code === "BACKUP_CODES_NOT_ENABLED"
    ) {
      return wrongField(context, field);
    }
    // Two requests spent the same backup code at once; Better Auth's compare-and-swap let one through.
    if (isAPIError(error) && error.statusCode === 409) return wrongField(context, field);
    throw error;
  }
};

/**
 * `POST /api/internal/users/me/two-factor/removal`: turn 2FA off with the password plus a current
 * authenticator code or an unused backup code. The password is checked first, so a mistyped password
 * doesn't spend the code's time step or a backup code. Better Auth deletes the `TwoFactor` row and
 * replaces the session (its `Set-Cookie` is passed through); the old `User` columns are cleared too, so a
 * stale secret can never be copied back by the verify-hook fallback or the 6.4 copy.
 */
export async function removeTwoFactorOperation({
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

  const refused = await verifySecondFactor(body, context);
  if (refused) return refused;

  let setCookies: Headers;
  try {
    ({ headers: setCookies } = await auth.api.disableTwoFactor({
      body: { password: body.password },
      headers: await headers(),
      returnHeaders: true,
    }));
  } catch (error) {
    // The password changed between the two checks.
    if (betterAuthErrorCode(error) === "INVALID_PASSWORD") return wrongField(context, "password");
    // The session ended after the factor was checked (a concurrent removal replaced it).
    if (isAPIError(error) && error.statusCode === 401) return sessionGone(context);
    throw error;
  }

  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { twoFactorSecret: null, backupCodes: null },
    });
  } catch (error) {
    // 2FA is off in both places sign-in reads (`twoFactorEnabled`, the row); only the stale copy is left.
    // The fallback copies it only while `twoFactorEnabled` is set, so it stays inert.
    logger.error(
      { ...loggableError(error), userId: user.id },
      "Two-factor removal left the old User columns set"
    );
  }

  await afterTwoFactorChange({
    user,
    change: "disabled",
    keepSessionToken: await readNewSessionToken(setCookies),
  });
  return withSetCookies(noContentResponse({ requestId: context.requestId }), setCookies);
}

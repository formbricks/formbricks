import "server-only";
import {
  APIError,
  type createAuthMiddleware,
  getAuthoritativeSessionFromCtx,
  isAPIError,
} from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { backupCodeAsTyped, normalizeBackupCodeInput } from "./backup-codes";
import {
  LOCKED_ERROR_CODES,
  TWO_FACTOR_ERROR_CODES,
  WRONG_CODE_ERROR_CODES,
} from "./better-auth-two-factor-errors";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { claimTotpStep, findTotpStep, totpKeyFromDecryptedSecret } from "./totp-step";
import { TWO_FACTOR_UNREADABLE_CODE, TWO_FACTOR_UNREADABLE_MESSAGE } from "./two-factor-error-codes";
import { TWO_FACTOR_CODE_MAX_LENGTH, TWO_FACTOR_CODE_TOO_LONG_CODE } from "./two-factor-limits";
import { logTwoFactorAttempt, shouldLogAuthFailure } from "./utils";

/** A root hook's context; declared here rather than imported from `modules/ee/sso` (OSS code). */
type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const VERIFY_TOTP_PATH = "/two-factor/verify-totp";
const VERIFY_BACKUP_CODE_PATH = "/two-factor/verify-backup-code";

/** Better Auth's two-factor challenge cookie (`two-factor/constant`), before the configured prefix. */
const TWO_FACTOR_COOKIE = "two_factor";

/**
 * What `body.code` becomes when the hook refuses an authenticator code: a string no 6-digit code can
 * equal, so Better Auth's own verify fails it and counts it toward the attempt budget and the lockout.
 */
const REFUSED_TOTP_CODE = "refused";

/**
 * Codes one sign-in challenge takes before Better Auth refuses the rest (`beginAttempt(5)` in its
 * `verify-totp` and `verify-backup-code`), counted on the `2fa-attempts-<challenge>` verification value.
 */
const SIGN_IN_ATTEMPTS_PER_CHALLENGE = 5;

type VerifiedWith = "authenticatorCode" | "backupCode";
type FailureReason = "invalid" | "replayed" | "locked" | "unreadable";

interface SignInAttempt {
  userId: string;
  email: string;
  verifiedWith: VerifiedWith;
  /** Set when the hook itself refused the code; otherwise Better Auth's answer decides. */
  reason?: FailureReason;
}

/**
 * Sign-in attempts the before hook saw, read by the after hook to audit a failure. Keyed by the request's
 * auth context: Better Auth hands the same object to the root before and after hooks of one request
 * (better-call merges middleware results into it in place), and it is dropped with the request.
 */
const signInAttempts = new WeakMap<object, SignInAttempt>();

interface VerifyingUser {
  isSignIn: boolean;
  /** The signed challenge identifier, at sign-in only. */
  challenge?: string;
  /** When that challenge expires (epoch ms), at sign-in only. */
  challengeExpiresAt?: number;
  /** Set when the user's setup only lives in the old columns and they don't decrypt (the copy threw). */
  legacyCopyError?: unknown;
  user: {
    id: string;
    email: string;
    twoFactorEnabled: boolean;
    twoFactorSecret: string | null;
    backupCodes: string | null;
    twoFactor: {
      id: string;
      secret: string;
      backupCodes: string;
      verified: boolean;
      lockedUntil: Date | null;
    } | null;
  };
}

const isLocked = (lockedUntil: Date | null): boolean =>
  lockedUntil !== null && lockedUntil.getTime() > Date.now();

/**
 * Whether a code must be refused without evaluating or claiming it.
 *
 * - At sign-in Better Auth refuses a pending setup before it reads the code, so the hook mustn't check one
 *   there either. A locked account is answered separately (`refuseLocked`).
 * - At sign-in, 2FA off means it was turned off after the challenge was issued: a verified row a removal
 *   failed to delete must not sign anyone in after that removal signed the other sessions out. Better Auth
 *   itself checks only the row, not the flag.
 * - With a session, a verified row while 2FA is off is a 5.2 leftover that sign-in ignores. Nothing
 *   legitimate checks a code against it, and a claimed step would stop enrollment from clearing it.
 */
const refusesWithoutChecking = (
  { user, isSignIn }: Pick<VerifyingUser, "user" | "isSignIn">,
  twoFactor: NonNullable<VerifyingUser["user"]["twoFactor"]>
): boolean =>
  isSignIn ? !twoFactor.verified || !user.twoFactorEnabled : twoFactor.verified && !user.twoFactorEnabled;

const loadUser = (userId: string) =>
  prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      twoFactorEnabled: true,
      twoFactorSecret: true,
      backupCodes: true,
      twoFactor: { select: { id: true, secret: true, backupCodes: true, verified: true, lockedUntil: true } },
    },
  });

/**
 * The user a verify request is for, found the way Better Auth's `verifyTwoFactor` finds it: the
 * authoritative session first (settings, step-up), otherwise the signed `two_factor` challenge cookie and
 * its unexpired verification value (sign-in). `null` when neither resolves; Better Auth then refuses the
 * request itself (`INVALID_TWO_FACTOR_COOKIE`), so there is nothing to check.
 */
const resolveVerifyingUserId = async (
  ctx: AuthHookContext
): Promise<{ userId: string; isSignIn: boolean; challenge?: string; challengeExpiresAt?: number } | null> => {
  const session = await getAuthoritativeSessionFromCtx(ctx);
  if (session?.user?.id) return { userId: session.user.id, isSignIn: false };

  const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;

  const verification = await ctx.context.internalAdapter.findVerificationValue(identifier);
  if (!verification) return null;
  // An expiry that doesn't parse counts as expired.
  const expiresAt = new Date(verification.expiresAt).getTime();
  if (Number.isNaN(expiresAt) || expiresAt <= Date.now()) return null;
  return { userId: verification.value, isSignIn: true, challenge: identifier, challengeExpiresAt: expiresAt };
};

/** How often, and how far apart, a missing attempt counter is read again before it counts as gone. */
const MISSING_COUNTER_READS = 4;
const MISSING_COUNTER_READ_GAP_MS = 100;

/**
 * Whether the sign-in challenge has attempts left, read the way Better Auth's `beginAttempt` reads them
 * (an unparsable or missing count is spent) but without consuming the count. Checked before the hook
 * claims a step: a correct code that Better Auth then refuses as out of attempts would still have spent
 * its step, and the user's next challenge would refuse that same code as reused.
 *
 * Better Auth takes the counter while it checks a code and puts it back after, so a missing counter is
 * usually another code for the same challenge in flight (a double submit). It is read again a few times,
 * a few hundred milliseconds in all, so this code is checked once the other one is done instead of being
 * refused and then counted against the attempts that request gives back. A counter still missing after
 * that is answered here with Better Auth's own 401 `INVALID_TWO_FACTOR_COOKIE` (the login form's "sign-in
 * expired"), which is what its `beginAttempt` answers for a missing counter. Answering here, not forwarding
 * the refused code, means a counter put back between the last read and `beginAttempt` can't charge an
 * attempt for a code nobody checked. The challenge itself stays until it expires.
 */
const readChallengeAttempts = async (
  ctx: AuthHookContext,
  challenge: string
): Promise<"left" | "spent" | "missing"> => {
  for (let read = 0; ; read++) {
    const counter = await ctx.context.internalAdapter.findVerificationValue(`2fa-attempts-${challenge}`);
    if (counter) {
      const attempts = Number(counter.value);
      const left = Number.isInteger(attempts) && attempts >= 0 && attempts < SIGN_IN_ATTEMPTS_PER_CHALLENGE;
      return left ? "left" : "spent";
    }
    if (read === MISSING_COUNTER_READS) return "missing";
    await new Promise((resolve) => setTimeout(resolve, MISSING_COUNTER_READ_GAP_MS));
  }
};

/**
 * Whether a sign-in code must be refused unclaimed because its challenge is out of attempts. The attempt
 * is still recorded: for a spent or unparsable counter Better Auth answers
 * `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` (and ends the challenge), which the after hook audits as `locked`.
 * A counter that stayed missing is answered here with `INVALID_TWO_FACTOR_COOKIE`, unaudited like any
 * other dead challenge.
 */
const refusesSpentChallenge = async (
  ctx: AuthHookContext,
  verifying: VerifyingUser,
  verifiedWith: SignInAttempt["verifiedWith"] = "authenticatorCode"
): Promise<boolean> => {
  if (verifying.challenge === undefined) return false;
  const attempts = await readChallengeAttempts(ctx, verifying.challenge);
  if (attempts === "left") return false;
  if (attempts === "missing") {
    throw APIError.from("UNAUTHORIZED", TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE);
  }
  const { user } = verifying;
  signInAttempts.set(ctx.context, { userId: user.id, email: user.email, verifiedWith });
  return true;
};

/**
 * The verifying user with their `TwoFactor` row, healing a setup that only lives in the old `User` columns
 * first (the insert-only fallback for rows the 6.3 data migration skipped). When the old values don't
 * decrypt, the user comes back without a row and with `legacyCopyError` set.
 */
const loadVerifyingUser = async (ctx: AuthHookContext): Promise<VerifyingUser | null> => {
  const resolved = await resolveVerifyingUserId(ctx);
  if (!resolved) return null;

  const user = await loadUser(resolved.userId);
  if (!user) return null;
  const { isSignIn, challenge, challengeExpiresAt } = resolved;
  if (user.twoFactor || !user.twoFactorEnabled || !user.twoFactorSecret) {
    return { isSignIn, challenge, challengeExpiresAt, user };
  }

  try {
    await copyUserLegacyTwoFactor(user, ctx.context.secretConfig);
  } catch (error) {
    // Only a decrypt or decode failure is "unreadable"; a database error fails the request as one.
    if (!(error instanceof LegacyTwoFactorUnreadableError)) throw error;
    return { isSignIn, challenge, challengeExpiresAt, user, legacyCopyError: error };
  }
  const healed = await loadUser(resolved.userId);
  return healed ? { isSignIn, challenge, challengeExpiresAt, user: healed } : null;
};

const auditSignInFailure = async (attempt: SignInAttempt, reason: FailureReason): Promise<void> => {
  // Throttled per account under brute force, and fail-closed on a Redis outage, like the password audit.
  if (!(await shouldLogAuthFailure(attempt.email))) return;
  logTwoFactorAttempt(
    false,
    attempt.verifiedWith === "authenticatorCode" ? "totp" : "backup_code",
    attempt.userId,
    attempt.email,
    reason,
    { verifiedWith: attempt.verifiedWith }
  );
};

/** The coded error for a setup the configured keys can't read. Logged and audited by the caller. */
const unreadableError = (): APIError =>
  new APIError("INTERNAL_SERVER_ERROR", {
    message: TWO_FACTOR_UNREADABLE_MESSAGE,
    code: TWO_FACTOR_UNREADABLE_CODE,
  });

/** The user id and the error's name and stack only: never the secret, the code or a decrypted value. */
const logUnreadable = (ctx: AuthHookContext, userId: string, error: unknown): void => {
  logger.error(
    { userId, path: ctx.path, err: loggableError(error) },
    "Two-factor setup can't be read with the configured keys; check ENCRYPTION_KEY and the auth secret"
  );
};

const refuseUnreadable = async (
  ctx: AuthHookContext,
  verifying: { userId: string; email: string; isSignIn: boolean },
  error: unknown,
  verifiedWith: SignInAttempt["verifiedWith"] = "authenticatorCode"
): Promise<never> => {
  logUnreadable(ctx, verifying.userId, error);
  if (verifying.isSignIn) {
    await auditSignInFailure(
      { userId: verifying.userId, email: verifying.email, verifiedWith },
      "unreadable"
    );
  }
  throw unreadableError();
};

/**
 * Answers a sign-in on a locked account with Better Auth's own lock error, audited as `locked`, without
 * checking the code. Checking it would still tell a guesser whether it was right (a correct one claims its
 * step) and spend the real user's current code. Rewriting it instead would charge a valid code if the lock
 * ran out before Better Auth looks: Better Auth clears an expired lock and then checks the code it is given.
 * Better Auth enforces the lock only at sign-in, so this does too.
 */
const refuseLocked = async (
  verifying: { userId: string; email: string },
  verifiedWith: SignInAttempt["verifiedWith"]
): Promise<never> => {
  await auditSignInFailure({ ...verifying, verifiedWith }, "locked");
  throw APIError.from("TOO_MANY_REQUESTS", TWO_FACTOR_ERROR_CODES.ACCOUNT_TEMPORARILY_LOCKED);
};

/**
 * Refuses a typed code over `TWO_FACTOR_CODE_MAX_LENGTH` with a 422 that names the cap, before either hook
 * reads the account or decrypts anything. Better Auth bounds neither code field.
 */
const refuseOversizedCode = (code: string): void => {
  if (code.length <= TWO_FACTOR_CODE_MAX_LENGTH) return;
  throw APIError.from("UNPROCESSABLE_ENTITY", {
    code: TWO_FACTOR_CODE_TOO_LONG_CODE,
    message: `The code can be at most ${TWO_FACTOR_CODE_MAX_LENGTH} characters long.`,
  });
};

/**
 * Finds the step `code` matches with the row's secret and claims it, recording the sign-in attempt; `true`
 * when this request now owns the step. A sign-in whose account was locked by the time of the claim gets
 * the lock error, as one locked before the hook ran does. A sign-in challenge that expired while the code
 * was checked is answered as Better Auth answers it (401 `INVALID_TWO_FACTOR_COOKIE`) before the claim, so
 * an expired challenge never spends the step a fresh one would need. A secret the configured auth secret can't read is
 * refused here with the coded error, before Better Auth runs, so it doesn't count toward the attempt budget
 * or the lockout.
 */
const claimCodeStep = async (
  ctx: AuthHookContext,
  { user, isSignIn, challengeExpiresAt }: VerifyingUser,
  twoFactor: { id: string; secret: string },
  code: string
): Promise<boolean> => {
  let key: string | Uint8Array;
  try {
    key = totpKeyFromDecryptedSecret(
      await symmetricDecrypt({ key: ctx.context.secretConfig, data: twoFactor.secret })
    );
  } catch (error) {
    return refuseUnreadable(ctx, { userId: user.id, email: user.email, isSignIn }, error);
  }

  const step = await findTotpStep(key, code);
  if (challengeExpiresAt !== undefined && challengeExpiresAt <= Date.now()) {
    throw APIError.from("UNAUTHORIZED", TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE);
  }
  const claim = step === null ? null : await claimTotpStep(twoFactor.id, step, { atSignIn: isSignIn });
  // Another challenge locked the account while this one waited: answered as the lock, the step unspent.
  if (claim === "locked") return refuseLocked({ userId: user.id, email: user.email }, "authenticatorCode");
  const claimed = claim === "claimed";

  if (isSignIn) {
    signInAttempts.set(ctx.context, {
      userId: user.id,
      email: user.email,
      verifiedWith: "authenticatorCode",
      ...(claimed ? {} : { reason: step === null ? "invalid" : "replayed" }),
    });
  }
  return claimed;
};

/**
 * `/two-factor/verify-totp`: copy an old setup if the row is missing, refuse an unreadable setup with a
 * coded error, and refuse a code that was already accepted (ENG-7599, ADR 0065).
 *
 * The reuse check finds the step the code matches with Better Auth's own OTP primitive and claims it on
 * `TwoFactor.lastAcceptedStep`. If no step matches, or the step was already claimed, the code is rewritten
 * to one that can't match. The rewrite is load-bearing: Better Auth reads the clock again when it
 * verifies, and near a step boundary it could accept a step this hook never claimed. Don't replace it with
 * an early return. For the same reason every path that claims nothing rewrites the code, including the
 * ones where Better Auth refuses the request before it reads the code today (no user, no row): if the
 * two ever resolve the user differently, the code still can't pass unclaimed.
 */
const verifyTotpBeforeHandler = async (
  ctx: AuthHookContext
): Promise<{ context: { body: Record<string, unknown> } } | undefined> => {
  const body = ctx.body as Record<string, unknown> | undefined;
  const code = body?.code;
  if (!body || typeof code !== "string") return undefined;
  refuseOversizedCode(code);

  const refused = { context: { body: { ...body, code: REFUSED_TOTP_CODE } } };

  const verifying = await loadVerifyingUser(ctx);
  if (!verifying) return refused;

  const { user, isSignIn } = verifying;
  if (verifying.legacyCopyError !== undefined) {
    // The old columns don't decrypt with the configured ENCRYPTION_KEY, so there is nothing to check.
    return refuseUnreadable(ctx, { userId: user.id, email: user.email, isSignIn }, verifying.legacyCopyError);
  }
  const twoFactor = user.twoFactor;
  if (!twoFactor) return refused;

  if (refusesWithoutChecking({ user, isSignIn }, twoFactor)) return refused;
  if (isSignIn && isLocked(twoFactor.lockedUntil)) {
    return refuseLocked({ userId: user.id, email: user.email }, "authenticatorCode");
  }
  if (await refusesSpentChallenge(ctx, verifying)) return refused;

  return (await claimCodeStep(ctx, verifying, twoFactor, code)) ? undefined : refused;
};

/**
 * A verified row's stored backup codes, decrypted the way Better Auth stores them
 * (`storeBackupCodes: "encrypted"`). Throws when they can't be read with the configured auth secret.
 */
const readStoredBackupCodes = async (ctx: AuthHookContext, encrypted: string): Promise<string[]> => {
  const codes: unknown = JSON.parse(
    await symmetricDecrypt({ key: ctx.context.secretConfig, data: encrypted })
  );
  if (!Array.isArray(codes)) throw new TypeError("The stored backup codes are not a list");
  return codes.filter((code): code is string => typeof code === "string");
};

/**
 * Whether a stored list is one Better Auth's own default generator wrote (letters of either case), not
 * Formbricks' lowercase hex. Decided from the whole list, not from whether the typed code is in it, so a
 * spelling that spent one code can't fall back to another that differs from it only in case.
 */
const isMixedCaseList = (stored: readonly string[]): boolean =>
  stored.some((code) => /[^0-9a-f-]/.test(code));

/**
 * The form of a typed backup code to check: as typed, case kept, against a Better Auth mixed-case list,
 * which Better Auth compares exactly; otherwise `normalizeBackupCodeInput`, which lowercases hex.
 */
const backupCodeToCheck = (code: string, stored: readonly string[] | null): string =>
  stored && isMixedCaseList(stored) ? backupCodeAsTyped(code) : normalizeBackupCodeInput(code);

/**
 * `/two-factor/verify-backup-code`: copy an old setup if the row is missing, refuse codes that can't be
 * read with a coded error, and clean the typed code up (`backupCodeToCheck`), so sign-in and turning 2FA
 * off share one rule. Backup codes are already single-use in Better Auth (a compare-and-swap on the stored
 * list).
 *
 * Better Auth's backup-code endpoint doesn't check that the setup was confirmed, so a pending row is refused
 * here: its codes were never shown to anyone. At sign-in the lock and a spent challenge are answered before
 * the codes are decrypted, so they get Better Auth's own answers (and its challenge cleanup) even when the
 * stored codes are unreadable.
 */
const verifyBackupCodeBeforeHandler = async (
  ctx: AuthHookContext
): Promise<{ context: { body: Record<string, unknown> } } | undefined> => {
  const body = ctx.body as Record<string, unknown> | undefined;
  const code = body?.code;
  if (!body || typeof code !== "string") return undefined;
  refuseOversizedCode(code);

  const verifying = await loadVerifyingUser(ctx);
  if (!verifying) return backupCodePatch(body, code, null);

  const { user, isSignIn } = verifying;
  if (verifying.legacyCopyError !== undefined) {
    // A backup code can't be checked against data we can't read: the same coded error as an authenticator
    // code gets, so the user is pointed at the operator instead of told the code is wrong.
    return refuseUnreadable(
      ctx,
      { userId: user.id, email: user.email, isSignIn },
      verifying.legacyCopyError,
      "backupCode"
    );
  }
  const twoFactor = user.twoFactor;
  // No row: Better Auth refuses the request itself.
  if (!twoFactor) return backupCodePatch(body, code, null);
  // A pending setup's codes were never shown; with 2FA off, a verified row is one a removal failed to
  // delete (or a 5.2 leftover), and nothing legitimate checks a backup code against it.
  if (!twoFactor.verified || !user.twoFactorEnabled) {
    throw APIError.from("BAD_REQUEST", TWO_FACTOR_ERROR_CODES.BACKUP_CODES_NOT_ENABLED);
  }
  if (isSignIn && isLocked(twoFactor.lockedUntil)) {
    return refuseLocked({ userId: user.id, email: user.email }, "backupCode");
  }
  // Better Auth refuses it, and clears the challenge, without reading a code.
  if (await refusesSpentChallenge(ctx, verifying, "backupCode")) return undefined;

  // The codes are read here, so codes the auth secret can't decrypt get the same coded error as an
  // unreadable authenticator secret, before Better Auth counts an attempt.
  let stored: string[];
  try {
    stored = await readStoredBackupCodes(ctx, twoFactor.backupCodes);
  } catch (error) {
    return refuseUnreadable(ctx, { userId: user.id, email: user.email, isSignIn }, error, "backupCode");
  }
  if (isSignIn) {
    signInAttempts.set(ctx.context, { userId: user.id, email: user.email, verifiedWith: "backupCode" });
  }
  return backupCodePatch(body, code, stored);
};

const backupCodePatch = (
  body: Record<string, unknown>,
  code: string,
  stored: readonly string[] | null
): { context: { body: Record<string, unknown> } } | undefined => {
  const normalized = backupCodeToCheck(code, stored);
  return normalized === code ? undefined : { context: { body: { ...body, code: normalized } } };
};

/**
 * Root `hooks.before` for the two second-factor verify routes. Placed after `trustDeviceBeforeHandler`,
 * which also matches `/two-factor/verify-*` and refuses `trustDevice`. Root hooks run for in-process
 * `auth.api.*` calls too, so sign-in and the 2FA settings routes share one set of rules.
 *
 * Returns the body patch Better Auth merges into the request, or `undefined` when nothing changed.
 */
export const twoFactorVerifyBeforeHandler = async (
  ctx: AuthHookContext
): Promise<{ context: { body: Record<string, unknown> } } | undefined> => {
  if (ctx.path === VERIFY_TOTP_PATH) return verifyTotpBeforeHandler(ctx);
  if (ctx.path === VERIFY_BACKUP_CODE_PATH) return verifyBackupCodeBeforeHandler(ctx);
  return undefined;
};

/**
 * Root `hooks.after`: audit a failed second factor at sign-in as `twoFactorAttempted` / `failure`, with
 * `reason` `invalid`, `replayed` or `locked` (`unreadable` is audited by the before hook, which answers
 * the request itself). A success is not audited here: `signedIn` already records it. Failures of the
 * settings routes (a session is present) are audited by those routes.
 */
export const auditTwoFactorFailureAfterHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (ctx.path !== VERIFY_TOTP_PATH && ctx.path !== VERIFY_BACKUP_CODE_PATH) return;

  const attempt = signInAttempts.get(ctx.context);
  if (!attempt) return;
  signInAttempts.delete(ctx.context);

  const returned = (ctx.context as { returned?: unknown }).returned;
  if (!isAPIError(returned)) return;

  const code = (returned.body as { code?: unknown } | undefined)?.code;
  if (typeof code !== "string") return;
  if (LOCKED_ERROR_CODES.has(code)) {
    await auditSignInFailure(attempt, "locked");
  } else if (WRONG_CODE_ERROR_CODES.has(code)) {
    await auditSignInFailure(attempt, attempt.reason ?? "invalid");
  }
};

import "server-only";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@formbricks/database";
import { AUTHENTICATOR_CODE_DIGITS } from "./authenticator-code";

/**
 * The authenticator-code shape `twoFactor()` is configured with in auth.ts, shared so the step finder
 * below and Better Auth's own verify can never disagree on it (ADR 0062's parity test pins the rest).
 */
export const TOTP_OPTIONS = { digits: AUTHENTICATOR_CODE_DIGITS, period: 30 } as const;

/** Better Auth's `verify` window: the current step and one either side (`@better-auth/utils` `otp`). */
const TOTP_WINDOW = 1;

/** Better Auth's marker for a secret imported in base32 (`two-factor/totp` `decryptTOTPSecret`). */
const BASE32_PREFIX = "base32:";

/**
 * The key Better Auth hands to `createOTP` for a decrypted `TwoFactor.secret`, mirroring its
 * `decryptTOTPSecret`: a `base32:`-prefixed secret is decoded to bytes, anything else is used as is. Every
 * row we write today is the bare latin1 form; the prefix is handled so a row Better Auth imported itself
 * still matches.
 */
export const totpKeyFromDecryptedSecret = (decrypted: string): string | Uint8Array =>
  decrypted.startsWith(BASE32_PREFIX)
    ? base32.decode(decrypted.slice(BASE32_PREFIX.length).toUpperCase())
    : decrypted;

const sameCode = (input: string, expected: string): boolean => {
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * The time step (Unix time / period) whose code is `code`, within Better Auth's window around `nowMs`, or
 * `null` when no step in the window matches. Every step is computed and compared, so the time taken does
 * not depend on which one matched. If two steps share a code (a one-in-a-million collision), the later one
 * is returned, so a claim is never weaker than the newest step the code could stand for.
 */
export const findTotpStep = async (
  key: string | Uint8Array,
  code: string,
  nowMs: number = Date.now()
): Promise<number | null> => {
  const otp = createOTP(key, TOTP_OPTIONS);
  const current = Math.floor(nowMs / (TOTP_OPTIONS.period * 1000));
  let matched: number | null = null;
  for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset++) {
    const step = current + offset;
    if (sameCode(code, await otp.hotp(step))) matched = step;
  }
  return matched;
};

/**
 * Record `step` as the last accepted step of the enrollment, unless it, or a later one, already is.
 * One conditional `UPDATE`: under READ COMMITTED, of two concurrent claims for the same step the second
 * re-checks the condition after the first commits and matches no row. `true` means this request owns the
 * step; `false` means the code was already used (or a newer one was).
 */
export const claimTotpStep = async (twoFactorId: string, step: number): Promise<boolean> => {
  const { count } = await prisma.twoFactor.updateMany({
    where: {
      id: twoFactorId,
      OR: [{ lastAcceptedStep: null }, { lastAcceptedStep: { lt: step } }],
    },
    data: { lastAcceptedStep: step },
  });
  return count === 1;
};

import crypto from "node:crypto";
import { ScureBase32Plugin } from "otplib";

/** Bytes of entropy per secret. 20 bytes base32-encode to exactly 32 characters, no padding — the
 * length every legacy `User.twoFactorSecret` has. */
const SECRET_BYTES = 20;

const base32 = new ScureBase32Plugin();

/**
 * Generate a TOTP secret in the format the legacy settings flow stored in `User.twoFactorSecret`, as a
 * 32-character base32 string. Since 6.3 new setups go through Better Auth, so only tests use this: it
 * builds legacy-format fixtures for the cutover tests, and can go with them in 6.4 (ENG-1826). It lives in
 * `__fixtures__` so production never loads otplib, which is a dev dependency.
 *
 * The high bit of every random byte is cleared before encoding. That is not decoration: otplib 12's
 * `authenticator.generateSecret(20)` ascii-masked its entropy (`randomBytes(20).toString("ascii")`)
 * on the way through `keyEncoder`, and `cutover/reencode-two-factor.ts` depends on the result —
 * it base32-decodes this secret and hands Better Auth the bytes as a latin1 string, which only
 * round-trips through Better Auth's utf8 HMAC while every byte is <= 0x7F. otplib 13's
 * `generateSecret()` returns full 8-bit entropy, so adopting it would silently break the TOTP codes
 * of everyone who enrolled after the upgrade (the BA row and the authenticator app would key off
 * different bytes). Keeping the mask keeps new enrolments byte-identical to the old ones.
 *
 * The mask costs one bit per byte: 140 bits of entropy rather than 160, which is what every secret
 * already in the database has and is far above the 128-bit floor otplib 13 enforces.
 */
export const generateTotpSecret = (): string => {
  const masked = Uint8Array.from(crypto.randomBytes(SECRET_BYTES), (byte) => byte & 0x7f);
  return base32.encode(masked);
};

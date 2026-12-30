import { ScureBase32Plugin } from "otplib";
import { describe, expect, test } from "vitest";
import { generateTotpSecret } from "./totp-secret";

const base32 = new ScureBase32Plugin();

describe("generateTotpSecret", () => {
  test("returns a 32-character base32 secret, as otplib 12 did", () => {
    const secret = generateTotpSecret();
    expect(secret).toHaveLength(32);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32.decode(secret)).toHaveLength(20);
  });

  test("clears the high bit of every byte", () => {
    // Load-bearing for cutover/reencode-two-factor.ts: it hands Better Auth these bytes as a latin1
    // string, which only survives BA's utf8 HMAC while every byte is <= 0x7F. otplib 13's own
    // generateSecret() returns full 8-bit entropy, which is why we do not use it.
    for (let i = 0; i < 200; i++) {
      for (const byte of base32.decode(generateTotpSecret())) {
        expect(byte).toBeLessThanOrEqual(0x7f);
      }
    }
  });

  test("does not repeat", () => {
    expect(generateTotpSecret()).not.toBe(generateTotpSecret());
  });
});

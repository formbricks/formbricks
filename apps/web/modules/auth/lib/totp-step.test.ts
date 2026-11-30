import { prisma } from "@/lib/__mocks__/database";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { beforeEach, describe, expect, test } from "vitest";
import { TOTP_OPTIONS, claimTotpStep, findTotpStep, totpKeyFromDecryptedSecret } from "./totp-step";

const SECRET = "x".repeat(20);
const NOW = 1_764_500_000_000;
const STEP = Math.floor(NOW / 30_000);

const codeAt = (step: number, key: string | Uint8Array = SECRET) => createOTP(key, TOTP_OPTIONS).hotp(step);

describe("findTotpStep", () => {
  test.each([-1, 0, 1])("finds the step of a code %i step(s) from now", async (offset) => {
    expect(await findTotpStep(SECRET, await codeAt(STEP + offset), NOW)).toBe(STEP + offset);
  });

  test.each([-2, 2])(
    "finds nothing for a code %i steps away, outside Better Auth's window",
    async (offset) => {
      expect(await findTotpStep(SECRET, await codeAt(STEP + offset), NOW)).toBeNull();
    }
  );

  test.each(["", "12345", "1234567", "refused"])("finds nothing for %j", async (code) => {
    expect(await findTotpStep(SECRET, code, NOW)).toBeNull();
  });

  test("agrees with Better Auth's verify on every step around now", async () => {
    // The primitive Better Auth verifies with, at the same clock: `verify` reads Date.now().
    const otp = createOTP(SECRET, TOTP_OPTIONS);
    for (let offset = -3; offset <= 3; offset++) {
      const code = await codeAt(STEP + offset);
      const accepted = await otp.verify(code);
      const found = await findTotpStep(SECRET, code);
      expect(found !== null).toBe(accepted);
    }
  });
});

describe("totpKeyFromDecryptedSecret", () => {
  test("uses a bare secret as is", () => {
    expect(totpKeyFromDecryptedSecret(SECRET)).toBe(SECRET);
  });

  test("decodes a base32: secret to bytes, like Better Auth's decryptTOTPSecret", async () => {
    const bytes = new TextEncoder().encode("12345678901234567890");
    const key = totpKeyFromDecryptedSecret(
      `base32:${base32.encode(bytes, { padding: false }).toLowerCase()}`
    );
    expect(key).toEqual(bytes);
    expect(await findTotpStep(key, await codeAt(STEP, bytes), NOW)).toBe(STEP);
  });
});

describe("claimTotpStep", () => {
  beforeEach(() => {
    prisma.twoFactor.updateMany.mockResolvedValue({ count: 1 });
  });

  test("claims the step only if no step, or an earlier one, was accepted", async () => {
    expect(await claimTotpStep("tf_1", STEP)).toBe(true);
    expect(prisma.twoFactor.updateMany).toHaveBeenCalledWith({
      where: { id: "tf_1", OR: [{ lastAcceptedStep: null }, { lastAcceptedStep: { lt: STEP } }] },
      data: { lastAcceptedStep: STEP },
    });
  });

  test("reports a step that was already claimed", async () => {
    prisma.twoFactor.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await claimTotpStep("tf_1", STEP)).toBe(false);
  });
});

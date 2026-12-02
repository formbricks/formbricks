import { prisma } from "@/lib/__mocks__/database";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

  describe("against Better Auth's verify, at the same pinned clock", () => {
    // `verify` reads Date.now(), so the clock is pinned to NOW; otherwise every code below is years away.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test("finds a step for exactly the codes Better Auth accepts", async () => {
      const otp = createOTP(SECRET, TOTP_OPTIONS);
      const offsets = [-3, -2, -1, 0, 1, 2, 3];
      const results = await Promise.all(
        offsets.map(async (offset) => {
          const code = await codeAt(STEP + offset);
          return { offset, accepted: await otp.verify(code), found: await findTotpStep(SECRET, code) };
        })
      );

      // The comparison below only means something if both sides see the pinned clock.
      const current = results.find(({ offset }) => offset === 0);
      expect(current).toMatchObject({ accepted: true, found: STEP });
      expect(results.filter(({ found }) => found !== null).map(({ offset }) => offset)).toEqual(
        results.filter(({ accepted }) => accepted).map(({ offset }) => offset)
      );
      for (const { offset, found } of results) {
        if (found !== null) expect(found).toBe(STEP + offset);
      }
    });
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

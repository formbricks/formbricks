import {
  decryptStored,
  hookContext,
  stubHookDefaults,
  twoFactorRow,
  userRow,
  withSession,
} from "./__mocks__/two-factor-verify-hooks";
import { prisma } from "@/lib/__mocks__/database";
import { symmetricDecrypt } from "better-auth/crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { twoFactorVerifyBeforeHandler } from "./better-auth-two-factor-verify";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";
import { logTwoFactorAttempt } from "./utils";

describe("twoFactorVerifyBeforeHandler", () => {
  beforeEach(stubHookDefaults);

  describe("verify-backup-code", () => {
    test("cleans the typed code up to the stored form", async () => {
      const ctx = hookContext("/two-factor/verify-backup-code", { code: " ABCDE 12345 " });

      const patch = await twoFactorVerifyBeforeHandler(ctx);
      expect(patch?.context.body.code).toBe("abcde-12345");
    });

    test("leaves a code already in the stored form untouched", async () => {
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });
      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
    });

    test("keeps the case of an all-hex code that is stored with it (a Better Auth mixed-case default)", async () => {
      vi.mocked(symmetricDecrypt).mockResolvedValueOnce(JSON.stringify(["ABCDE-12345", "fghij-klmno"]));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "ABCDE12345" });

      const patch = await twoFactorVerifyBeforeHandler(ctx);

      expect(patch?.context.body.code).toBe("ABCDE-12345");
      expect(symmetricDecrypt).toHaveBeenCalledWith({ key: "auth-secret", data: "encrypted-codes" });
    });

    // The list decides, not whether the typed code is in it: once `ABCDE-12345` is spent, the same spelling
    // must not fall back to a second code that differs from it only in case.
    test("checks a code as typed against a mixed-case list even when only its lowercase form is left", async () => {
      vi.mocked(symmetricDecrypt).mockResolvedValueOnce(JSON.stringify(["abcde-12345", "fghij-klmno"]));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "ABCDE-12345" });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
    });

    test("lowercases an all-hex code that isn't stored as typed", async () => {
      vi.mocked(symmetricDecrypt).mockResolvedValueOnce(JSON.stringify(["abcde-12345"]));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "ABCDE-12345" });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body.code).toBe("abcde-12345");
    });

    test("refuses stored codes the auth secret can't decrypt with the coded error, audited as a backup code", async () => {
      vi.mocked(symmetricDecrypt).mockRejectedValueOnce(new Error("bad decrypt"));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 500,
        body: { code: TWO_FACTOR_UNREADABLE_CODE },
      });
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(
        false,
        "backup_code",
        "user_1",
        "ada@example.com",
        "unreadable",
        { verifiedWith: "backupCode" }
      );
    });

    // Better Auth's backup-code endpoint doesn't check `verified`: a pending setup's codes were never shown.
    // At sign-in a pending setup sits beside a 6.2 one (2FA on); in settings it is a first setup (2FA off).
    test.each([
      ["at sign-in", false, true],
      ["with a session", true, false],
    ])(
      "refuses a pending setup %s without reading its codes or forwarding the code",
      async (_, session, twoFactorEnabled) => {
        if (session) withSession();
        prisma.user.findUnique.mockResolvedValueOnce(
          userRow({ twoFactorEnabled, twoFactor: { ...twoFactorRow, verified: false } }) as never
        );
        const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });

        await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
          statusCode: 400,
          body: { code: "BACKUP_CODES_NOT_ENABLED" },
        });
        expect(symmetricDecrypt).not.toHaveBeenCalled();
      }
    );

    // A verified row a removal failed to delete: a challenge issued before it must not sign in with it.
    test.each([
      ["at sign-in", false],
      ["with a session", true],
    ])("refuses a verified row once 2FA is off %s, without reading its codes", async (_, session) => {
      if (session) withSession();
      prisma.user.findUnique.mockResolvedValueOnce(userRow({ twoFactorEnabled: false }) as never);
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 400,
        body: { code: "BACKUP_CODES_NOT_ENABLED" },
      });
      expect(symmetricDecrypt).not.toHaveBeenCalled();
    });

    test("at sign-in, answers a locked account with the lock error before reading unreadable codes", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() + 60_000) } }) as never
      );
      vi.mocked(symmetricDecrypt).mockRejectedValue(new Error("bad decrypt"));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 429,
        body: { code: "ACCOUNT_TEMPORARILY_LOCKED" },
      });
      expect(symmetricDecrypt).not.toHaveBeenCalled();
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(
        false,
        "backup_code",
        "user_1",
        "ada@example.com",
        "locked",
        { verifiedWith: "backupCode" }
      );
    });

    test("at sign-in, leaves a spent challenge to Better Auth without reading unreadable codes", async () => {
      vi.mocked(symmetricDecrypt).mockRejectedValue(new Error("bad decrypt"));
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" }, "user_1", 5);

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(symmetricDecrypt).not.toHaveBeenCalled();
    });

    // Forwarded instead, the code would be checked and spent if the counter came back before Better Auth
    // read it, on a request this hook had already given up on.
    test("at sign-in, answers a counter that stays missing with Better Auth's 401, without reading the codes", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" }, "user_1", null);
        // Caught at once, so the rejection isn't unhandled while the timers advance.
        const refusal = twoFactorVerifyBeforeHandler(ctx).then(
          () => undefined,
          (error: unknown) => error
        );
        await vi.advanceTimersByTimeAsync(400);
        expect(await refusal).toMatchObject({ statusCode: 401, body: { code: "INVALID_TWO_FACTOR_COOKIE" } });
      } finally {
        vi.useRealTimers();
      }
      expect(symmetricDecrypt).not.toHaveBeenCalled();
      expect(logTwoFactorAttempt).not.toHaveBeenCalled();
    });

    test("in settings, checks a locked account's code: Better Auth enforces the lock only at sign-in", async () => {
      withSession();
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() + 60_000) } }) as never
      );
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "ABCDE12345" });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body.code).toBe("abcde-12345");
      expect(symmetricDecrypt).toHaveBeenCalled();
    });

    test("refuses an old setup that doesn't decrypt with the coded error, audited as a backup code", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: null, twoFactorSecret: "old" }) as never
      );
      vi.mocked(copyUserLegacyTwoFactor).mockRejectedValueOnce(
        new LegacyTwoFactorUnreadableError(new Error("bad decrypt"))
      );
      const errorSpy = vi.spyOn(logger, "error");
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde12345" });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 500,
        body: { code: TWO_FACTOR_UNREADABLE_CODE },
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user_1",
          err: expect.objectContaining({ errName: "LegacyTwoFactorUnreadableError" }),
        }),
        expect.any(String)
      );
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(
        false,
        "backup_code",
        "user_1",
        "ada@example.com",
        "unreadable",
        { verifiedWith: "backupCode" }
      );
    });

    test("copies an old setup that decrypts, then checks the code against the copied row", async () => {
      const legacy = userRow({ twoFactor: null, twoFactorSecret: "old" });
      // The row the copy wrote holds a mixed-case list, which keeps the typed case; without reading it back
      // the code would be lowercased as for no row at all.
      const copied = userRow({ twoFactor: { ...twoFactorRow, backupCodes: "copied-codes" } });
      prisma.user.findUnique.mockResolvedValueOnce(legacy as never).mockResolvedValueOnce(copied as never);
      vi.mocked(symmetricDecrypt).mockImplementation(async ({ data }) =>
        data === "copied-codes" ? JSON.stringify(["ABCDE-12345"]) : decryptStored({ data })
      );
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "ABCDE12345" });

      const patch = await twoFactorVerifyBeforeHandler(ctx);
      expect(copyUserLegacyTwoFactor).toHaveBeenCalledWith(legacy, "auth-secret");
      expect(symmetricDecrypt).toHaveBeenCalledWith({ key: "auth-secret", data: "copied-codes" });
      expect(patch?.context.body.code).toBe("ABCDE-12345");
    });
  });
});

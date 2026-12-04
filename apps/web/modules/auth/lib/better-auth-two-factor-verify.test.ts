import {
  currentCode,
  hookContext,
  stubHookDefaults,
  twoFactorRow,
  userRow,
  withSession,
} from "./__mocks__/two-factor-verify-hooks";
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  auditTwoFactorFailureAfterHandler,
  twoFactorVerifyBeforeHandler,
} from "./better-auth-two-factor-verify";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { claimTotpStep } from "./totp-step";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";
import { logTwoFactorAttempt, shouldLogAuthFailure } from "./utils";

describe("twoFactorVerifyBeforeHandler", () => {
  beforeEach(stubHookDefaults);

  describe.each(["/two-factor/verify-totp", "/two-factor/verify-backup-code"])("%s code cap", (path) => {
    test("refuses a code over 64 characters with a 422, before reading the account", async () => {
      await expect(
        twoFactorVerifyBeforeHandler(hookContext(path, { code: "1".repeat(65) }))
      ).rejects.toMatchObject({
        statusCode: 422,
        body: { code: "TWO_FACTOR_CODE_TOO_LONG" },
      });
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(symmetricDecrypt).not.toHaveBeenCalled();
    });

    test("checks a code of exactly 64 characters as usual", async () => {
      await twoFactorVerifyBeforeHandler(hookContext(path, { code: "1".repeat(64) }));
      expect(prisma.user.findUnique).toHaveBeenCalled();
    });
  });

  test("ignores every other path", async () => {
    expect(await twoFactorVerifyBeforeHandler(hookContext("/sign-in/email", { code: "1" }))).toBeUndefined();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  describe("verify-totp", () => {
    test("lets a code through once its step is claimed, without touching the body", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number), { atSignIn: true });
      expect(symmetricDecrypt).toHaveBeenCalledWith({ key: "auth-secret", data: "encrypted" });
    });

    test("rewrites a reused code (claim lost) so Better Auth fails it and counts it", async () => {
      vi.mocked(claimTotpStep).mockResolvedValueOnce("used");
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode(), other: 1 });

      const patch = await twoFactorVerifyBeforeHandler(ctx);
      expect(patch?.context.body).toEqual({ code: "refused", other: 1 });
    });

    test("at sign-in, answers a locked account with Better Auth's lock error, audited, without checking the code", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() + 60_000) } }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 429,
        body: { code: "ACCOUNT_TEMPORARILY_LOCKED" },
      });
      expect(symmetricDecrypt).not.toHaveBeenCalled();
      expect(claimTotpStep).not.toHaveBeenCalled();
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(false, "totp", "user_1", "ada@example.com", "locked", {
        verifiedWith: "authenticatorCode",
      });
    });

    test("at sign-in, checks and claims a code once the lock has run out", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() - 1) } }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalledOnce();
    });

    // Better Auth takes the counter while it checks another code for the same challenge: this code waits
    // for it instead of being refused and then counted once the counter is back.
    test("at sign-in, waits out a counter another code for the challenge has taken, then claims", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, "user_1", 0);
      const read = ctx.context.internalAdapter.findVerificationValue;
      const defaultRead = read.getMockImplementation()!;
      read.mockImplementationOnce(defaultRead).mockImplementationOnce(async () => null);

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(read).toHaveBeenCalledWith("2fa-attempts-2fa-identifier");
      expect(claimTotpStep).toHaveBeenCalledOnce();
    });

    // A counter Better Auth never put back: after a bounded wait the hook answers the challenge as invalid
    // itself, as Better Auth would, so a counter put back just after the last read can't charge an attempt
    // for a code nobody checked.
    test("at sign-in, answers a counter that stays missing with Better Auth's 401, claiming nothing", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, "user_1", null);
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        let settled = false;
        // Caught at once, so the rejection isn't unhandled while the timers advance.
        const refusal = twoFactorVerifyBeforeHandler(ctx)
          .finally(() => (settled = true))
          .then(
            () => undefined,
            (error: unknown) => error
          );
        // Four gaps of 100 ms between five reads, and no more: still waiting before the last one.
        await vi.advanceTimersByTimeAsync(399);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        expect(await refusal).toMatchObject({ statusCode: 401, body: { code: "INVALID_TWO_FACTOR_COOKIE" } });
      } finally {
        vi.useRealTimers();
      }
      expect(
        ctx.context.internalAdapter.findVerificationValue.mock.calls.filter(([id]) =>
          id.startsWith("2fa-attempts-")
        )
      ).toHaveLength(5);
      expect(claimTotpStep).not.toHaveBeenCalled();
    });

    test.each([
      ["has used its five attempts", 5],
      ["has an unparsable attempt counter", "many"],
    ])(
      "at sign-in, neither evaluates nor claims a code when the challenge %s",
      async (_case, attemptsUsed) => {
        const ctx = hookContext(
          "/two-factor/verify-totp",
          { code: await currentCode() },
          "user_1",
          attemptsUsed
        );

        expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body).toEqual({ code: "refused" });
        expect(ctx.context.internalAdapter.findVerificationValue).toHaveBeenCalledWith(
          "2fa-attempts-2fa-identifier"
        );
        expect(symmetricDecrypt).not.toHaveBeenCalled();
        expect(claimTotpStep).not.toHaveBeenCalled();
      }
    );

    // The challenge was live when the account was read and ran out while the code was being checked:
    // Better Auth would refuse it as expired, so the step must stay free for the next challenge.
    test("at sign-in, answers a challenge that expired during the check with Better Auth's 401, claiming nothing", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });
        const read = ctx.context.internalAdapter.findVerificationValue;
        const defaultRead = read.getMockImplementation()!;
        read.mockImplementation(async (identifier: string) =>
          identifier.startsWith("2fa-attempts-")
            ? defaultRead(identifier)
            : { value: "user_1", expiresAt: new Date(Date.now() + 1_000) }
        );
        const decrypt = vi.mocked(symmetricDecrypt).getMockImplementation()!;
        vi.mocked(symmetricDecrypt).mockImplementationOnce(async (input) => {
          vi.setSystemTime(Date.now() + 2_000);
          return decrypt(input);
        });

        await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
          statusCode: 401,
          body: { code: "INVALID_TWO_FACTOR_COOKIE" },
        });
        expect(claimTotpStep).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    test("at sign-in, claims a correct code on the challenge's last attempt", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, "user_1", 4);

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number), { atSignIn: true });
    });

    test("at sign-in, checks codes again once the lock has passed", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() - 1_000) } }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalled();
    });

    test("at sign-in, doesn't claim a code against a pending (unverified) setup", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, verified: false } }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body).toEqual({ code: "refused" });
      expect(claimTotpStep).not.toHaveBeenCalled();
    });

    // A challenge issued before a removal whose row deletion failed: 2FA is off, the verified row stayed.
    test("at sign-in, refuses a code against a verified row once 2FA is off, claiming nothing", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(userRow({ twoFactorEnabled: false }) as never);
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body).toEqual({ code: "refused" });
      expect(claimTotpStep).not.toHaveBeenCalled();
    });

    test("in settings (a session), refuses a code against a verified row left over while 2FA is off", async () => {
      withSession();
      prisma.user.findUnique.mockResolvedValueOnce(userRow({ twoFactorEnabled: false }) as never);
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body).toEqual({ code: "refused" });
      expect(claimTotpStep).not.toHaveBeenCalled();
    });

    test("in settings (a session), still claims against a pending setup: that is how it is confirmed", async () => {
      withSession();
      // 2FA off, as the confirmation route requires before it calls Better Auth.
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactorEnabled: false, twoFactor: { ...twoFactorRow, verified: false } }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      // Settings changes don't enforce the sign-in lock, so the claim doesn't either.
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number), { atSignIn: false });
    });

    // Another challenge locked the account while this one waited for its counter: the claim spent nothing,
    // and the answer is the lock, as for an account locked before the hook ran.
    test("at sign-in, answers a claim that found the account locked with Better Auth's lock error, audited", async () => {
      vi.mocked(claimTotpStep).mockResolvedValueOnce("locked");
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 429,
        body: { code: "ACCOUNT_TEMPORARILY_LOCKED" },
      });
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(false, "totp", "user_1", "ada@example.com", "locked", {
        verifiedWith: "authenticatorCode",
      });
    });

    test("rewrites a code that matches no step, and claims nothing", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: "000000x" });

      const patch = await twoFactorVerifyBeforeHandler(ctx);
      expect(patch?.context.body.code).toBe("refused");
      expect(claimTotpStep).not.toHaveBeenCalled();
    });

    test("resolves the user from the session before the challenge cookie (settings, step-up)", async () => {
      withSession();
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, null);

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "user_1" } })
      );
      expect(ctx.getSignedCookie).not.toHaveBeenCalled();
    });

    test("rewrites the code when neither a session nor a live challenge names a user (fail closed)", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, null);

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body.code).toBe("refused");
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    test("rewrites the code for an expired challenge, which Better Auth refuses anyway", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });
      ctx.context.internalAdapter.findVerificationValue.mockResolvedValueOnce({
        value: "user_1",
        expiresAt: new Date(Date.now() - 1),
      });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body.code).toBe("refused");
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    test("leaves a body without a string code to Better Auth's validation", async () => {
      expect(await twoFactorVerifyBeforeHandler(hookContext("/two-factor/verify-totp", {}))).toBeUndefined();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    test("rewrites the code for a user with no setup at all, and copies nothing", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: null, twoFactorEnabled: false }) as never
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect((await twoFactorVerifyBeforeHandler(ctx))?.context.body.code).toBe("refused");
      expect(copyUserLegacyTwoFactor).not.toHaveBeenCalled();
    });

    test("fails the request on a database error during the copy, without calling it unreadable", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: null, twoFactorSecret: "old" }) as never
      );
      vi.mocked(copyUserLegacyTwoFactor).mockRejectedValueOnce(new Error("connection reset"));

      await expect(
        twoFactorVerifyBeforeHandler(hookContext("/two-factor/verify-totp", { code: "123456" }))
      ).rejects.toThrow("connection reset");
      expect(logTwoFactorAttempt).not.toHaveBeenCalled();
    });

    test("copies a setup that only lives in the old columns, then checks the code against it", async () => {
      const legacy = userRow({ twoFactor: null, twoFactorSecret: "old", backupCodes: "old-codes" });
      prisma.user.findUnique.mockResolvedValueOnce(legacy as never).mockResolvedValueOnce(userRow() as never);
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(copyUserLegacyTwoFactor).toHaveBeenCalledWith(legacy, "auth-secret");
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number), { atSignIn: true });
    });

    test("refuses an old setup that doesn't decrypt with a coded error, audited as unreadable", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: null, twoFactorSecret: "old" }) as never
      );
      vi.mocked(copyUserLegacyTwoFactor).mockRejectedValueOnce(
        new LegacyTwoFactorUnreadableError(new Error("bad decrypt"))
      );
      const ctx = hookContext("/two-factor/verify-totp", { code: "123456" });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({
        statusCode: 500,
        body: { code: TWO_FACTOR_UNREADABLE_CODE },
      });
      expect(logTwoFactorAttempt).toHaveBeenCalledWith(
        false,
        "totp",
        "user_1",
        "ada@example.com",
        "unreadable",
        { verifiedWith: "authenticatorCode" }
      );
    });

    test("refuses a row the auth secret can't decrypt before Better Auth counts an attempt", async () => {
      vi.mocked(symmetricDecrypt).mockRejectedValueOnce(new Error("bad decrypt"));
      const errorSpy = vi.spyOn(logger, "error");
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toBeInstanceOf(APIError);
      expect(claimTotpStep).not.toHaveBeenCalled();
      // The user id and the error's name: never the code or the secret.
      expect(errorSpy).toHaveBeenCalledWith(
        {
          userId: "user_1",
          path: "/two-factor/verify-totp",
          err: expect.objectContaining({ errName: "Error" }),
        },
        expect.any(String)
      );
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("bad decrypt");
    });

    test("doesn't audit an unreadable setup outside sign-in (the settings routes audit their own)", async () => {
      withSession();
      vi.mocked(symmetricDecrypt).mockRejectedValueOnce(new Error("bad decrypt"));

      await expect(
        twoFactorVerifyBeforeHandler(hookContext("/two-factor/verify-totp", { code: "123456" }, null))
      ).rejects.toBeInstanceOf(APIError);
      expect(logTwoFactorAttempt).not.toHaveBeenCalled();
    });
  });
});

describe("auditTwoFactorFailureAfterHandler", () => {
  beforeEach(stubHookDefaults);

  const failWith = (ctx: ReturnType<typeof hookContext>, code: string) => {
    ctx.context.returned = new APIError("UNAUTHORIZED", { message: code, code });
  };

  test.each([
    ["a wrong code", "INVALID_CODE", "invalid"],
    ["a locked account", "ACCOUNT_TEMPORARILY_LOCKED", "locked"],
    ["a challenge out of attempts", "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "locked"],
  ])("audits %s at sign-in as %s", async (_, errorCode, reason) => {
    const ctx = hookContext("/two-factor/verify-totp", { code: "000000x" });
    await twoFactorVerifyBeforeHandler(ctx);
    failWith(ctx, errorCode);

    await auditTwoFactorFailureAfterHandler(ctx);

    expect(logTwoFactorAttempt).toHaveBeenCalledWith(false, "totp", "user_1", "ada@example.com", reason, {
      verifiedWith: "authenticatorCode",
    });
  });

  test("audits a locked account once: the before hook's refusal leaves the after hook nothing to record", async () => {
    prisma.user.findUnique.mockResolvedValueOnce(
      userRow({ twoFactor: { ...twoFactorRow, lockedUntil: new Date(Date.now() + 60_000) } }) as never
    );
    const ctx = hookContext("/two-factor/verify-totp", { code: "123456" });
    await expect(twoFactorVerifyBeforeHandler(ctx)).rejects.toMatchObject({ statusCode: 429 });
    failWith(ctx, "ACCOUNT_TEMPORARILY_LOCKED");

    await auditTwoFactorFailureAfterHandler(ctx);

    expect(claimTotpStep).not.toHaveBeenCalled();
    expect(logTwoFactorAttempt).toHaveBeenCalledOnce();
  });

  test("audits a code refused on a challenge out of attempts as locked", async () => {
    const ctx = hookContext("/two-factor/verify-totp", { code: "123456" }, "user_1", 5);
    await twoFactorVerifyBeforeHandler(ctx);
    failWith(ctx, "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE");

    await auditTwoFactorFailureAfterHandler(ctx);

    expect(logTwoFactorAttempt).toHaveBeenCalledWith(false, "totp", "user_1", "ada@example.com", "locked", {
      verifiedWith: "authenticatorCode",
    });
  });

  test("audits a reused code as replayed", async () => {
    vi.mocked(claimTotpStep).mockResolvedValueOnce("used");
    const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });
    await twoFactorVerifyBeforeHandler(ctx);
    failWith(ctx, "INVALID_CODE");

    await auditTwoFactorFailureAfterHandler(ctx);

    expect(logTwoFactorAttempt).toHaveBeenCalledWith(false, "totp", "user_1", "ada@example.com", "replayed", {
      verifiedWith: "authenticatorCode",
    });
  });

  test("audits a wrong backup code at sign-in", async () => {
    const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde-12345" });
    await twoFactorVerifyBeforeHandler(ctx);
    failWith(ctx, "INVALID_BACKUP_CODE");

    await auditTwoFactorFailureAfterHandler(ctx);

    expect(logTwoFactorAttempt).toHaveBeenCalledWith(
      false,
      "backup_code",
      "user_1",
      "ada@example.com",
      "invalid",
      { verifiedWith: "backupCode" }
    );
  });

  test("audits nothing for a success, another error, or a throttled account", async () => {
    const success = hookContext("/two-factor/verify-totp", { code: await currentCode() });
    await twoFactorVerifyBeforeHandler(success);
    success.context.returned = { token: "t" };
    await auditTwoFactorFailureAfterHandler(success);

    const other = hookContext("/two-factor/verify-totp", { code: await currentCode() });
    await twoFactorVerifyBeforeHandler(other);
    failWith(other, "INVALID_TWO_FACTOR_COOKIE");
    await auditTwoFactorFailureAfterHandler(other);

    vi.mocked(shouldLogAuthFailure).mockResolvedValueOnce(false);
    const throttled = hookContext("/two-factor/verify-totp", { code: "000000x" });
    await twoFactorVerifyBeforeHandler(throttled);
    failWith(throttled, "INVALID_CODE");
    await auditTwoFactorFailureAfterHandler(throttled);

    expect(logTwoFactorAttempt).not.toHaveBeenCalled();
  });

  test("audits nothing outside sign-in, or on another path", async () => {
    withSession();
    const settings = hookContext("/two-factor/verify-totp", { code: "000000x" }, null);
    await twoFactorVerifyBeforeHandler(settings);
    failWith(settings, "INVALID_CODE");
    await auditTwoFactorFailureAfterHandler(settings);

    const elsewhere = hookContext("/sign-in/email", {});
    failWith(elsewhere, "INVALID_CODE");
    await auditTwoFactorFailureAfterHandler(elsewhere);

    expect(logTwoFactorAttempt).not.toHaveBeenCalled();
  });
});

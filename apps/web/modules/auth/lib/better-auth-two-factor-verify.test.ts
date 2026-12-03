import { prisma } from "@/lib/__mocks__/database";
import { createOTP } from "@better-auth/utils/otp";
import { APIError, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  auditTwoFactorFailureAfterHandler,
  twoFactorVerifyBeforeHandler,
} from "./better-auth-two-factor-verify";
import { LegacyTwoFactorUnreadableError, copyUserLegacyTwoFactor } from "./legacy-two-factor-copy";
import { TOTP_OPTIONS, claimTotpStep } from "./totp-step";
import { TWO_FACTOR_UNREADABLE_CODE } from "./two-factor-error-codes";
import { logTwoFactorAttempt, shouldLogAuthFailure } from "./utils";

vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getAuthoritativeSessionFromCtx: vi.fn(),
}));
vi.mock("better-auth/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/crypto")>()),
  symmetricDecrypt: vi.fn(),
}));
vi.mock("./legacy-two-factor-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./legacy-two-factor-copy")>()),
  copyUserLegacyTwoFactor: vi.fn(),
}));
vi.mock("./totp-step", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./totp-step")>()),
  claimTotpStep: vi.fn(),
}));
vi.mock("./utils", () => ({ logTwoFactorAttempt: vi.fn(), shouldLogAuthFailure: vi.fn() }));

type THookContext = Parameters<typeof twoFactorVerifyBeforeHandler>[0];

const SECRET = "y".repeat(20);
const currentCode = () => createOTP(SECRET, TOTP_OPTIONS).totp();

const twoFactorRow = {
  id: "tf_1",
  secret: "encrypted",
  backupCodes: "encrypted-codes",
  verified: true,
  lockedUntil: null as Date | null,
};
/** The row's secret decrypts to `SECRET`, its backup codes to one stored code. */
const decryptStored = async ({ data }: { data: unknown }) =>
  data === "encrypted-codes" ? JSON.stringify(["abcde-12345"]) : SECRET;

const userRow = (overrides: Record<string, unknown> = {}) => ({
  id: "user_1",
  email: "ada@example.com",
  twoFactorEnabled: true,
  twoFactorSecret: null,
  backupCodes: null,
  twoFactor: twoFactorRow,
  ...overrides,
});

/**
 * A hook context for a sign-in challenge (`two_factor` cookie) unless `session` is passed, with
 * `attemptsUsed` codes already spent on the challenge (`null`: no counter).
 */
const hookContext = (
  path: string,
  body: Record<string, unknown>,
  challengeUserId: string | null = "user_1",
  attemptsUsed: number | null = 0
) => {
  const context = {
    secret: "cookie-secret",
    secretConfig: "auth-secret",
    createAuthCookie: (name: string) => ({ name: `prefix.${name}` }),
    internalAdapter: {
      findVerificationValue: vi.fn(async (identifier: string) => {
        const expiresAt = new Date(Date.now() + 60_000);
        if (identifier.startsWith("2fa-attempts-")) {
          return attemptsUsed === null ? null : { value: `${attemptsUsed}`, expiresAt };
        }
        return challengeUserId ? { value: challengeUserId, expiresAt } : null;
      }),
    },
    returned: undefined as unknown,
  };
  return {
    path,
    body,
    context,
    getSignedCookie: vi.fn(async () => (challengeUserId ? "2fa-identifier" : null)),
  } as unknown as THookContext & { context: typeof context };
};

const withSession = () =>
  vi
    .mocked(getAuthoritativeSessionFromCtx)
    .mockResolvedValue({ user: { id: "user_1" }, session: { id: "s" } } as never);

describe("twoFactorVerifyBeforeHandler", () => {
  beforeEach(() => {
    vi.mocked(getAuthoritativeSessionFromCtx).mockResolvedValue(null);
    vi.mocked(symmetricDecrypt).mockImplementation(decryptStored);
    vi.mocked(claimTotpStep).mockResolvedValue(true);
    vi.mocked(shouldLogAuthFailure).mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(userRow() as never);
  });

  test("ignores every other path", async () => {
    expect(await twoFactorVerifyBeforeHandler(hookContext("/sign-in/email", { code: "1" }))).toBeUndefined();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  describe("verify-totp", () => {
    test("lets a code through once its step is claimed, without touching the body", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() });

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number));
      expect(symmetricDecrypt).toHaveBeenCalledWith({ key: "auth-secret", data: "encrypted" });
    });

    test("rewrites a reused code (claim lost) so Better Auth fails it and counts it", async () => {
      vi.mocked(claimTotpStep).mockResolvedValueOnce(false);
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

    test.each([
      ["has used its five attempts", 5],
      ["has no attempt counter", null],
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
        expect(claimTotpStep).not.toHaveBeenCalled();
      }
    );

    test("at sign-in, claims a correct code on the challenge's last attempt", async () => {
      const ctx = hookContext("/two-factor/verify-totp", { code: await currentCode() }, "user_1", 4);

      expect(await twoFactorVerifyBeforeHandler(ctx)).toBeUndefined();
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number));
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
      expect(claimTotpStep).toHaveBeenCalled();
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
      expect(claimTotpStep).toHaveBeenCalledWith("tf_1", expect.any(Number));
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
    test.each([
      ["at sign-in", false],
      ["with a session", true],
    ])("refuses a pending setup %s without reading its codes or forwarding the code", async (_, session) => {
      if (session) withSession();
      prisma.user.findUnique.mockResolvedValueOnce(
        userRow({ twoFactor: { ...twoFactorRow, verified: false } }) as never
      );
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

    test("copies an old setup that decrypts, then cleans the typed code up", async () => {
      const legacy = userRow({ twoFactor: null, twoFactorSecret: "old" });
      prisma.user.findUnique.mockResolvedValueOnce(legacy as never);
      const ctx = hookContext("/two-factor/verify-backup-code", { code: "abcde12345" });

      const patch = await twoFactorVerifyBeforeHandler(ctx);
      expect(copyUserLegacyTwoFactor).toHaveBeenCalledWith(legacy, "auth-secret");
      expect(patch?.context.body.code).toBe("abcde-12345");
    });
  });
});

describe("auditTwoFactorFailureAfterHandler", () => {
  beforeEach(() => {
    vi.mocked(getAuthoritativeSessionFromCtx).mockResolvedValue(null);
    vi.mocked(symmetricDecrypt).mockImplementation(decryptStored);
    vi.mocked(claimTotpStep).mockResolvedValue(true);
    vi.mocked(shouldLogAuthFailure).mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(userRow() as never);
  });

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
    vi.mocked(claimTotpStep).mockResolvedValueOnce(false);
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

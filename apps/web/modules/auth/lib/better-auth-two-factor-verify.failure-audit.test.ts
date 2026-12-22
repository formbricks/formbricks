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
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  auditTwoFactorFailureAfterHandler,
  twoFactorVerifyBeforeHandler,
} from "./better-auth-two-factor-verify";
import { claimTotpStep } from "./totp-step";
import { logTwoFactorAttempt, shouldLogAuthFailure } from "./utils";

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

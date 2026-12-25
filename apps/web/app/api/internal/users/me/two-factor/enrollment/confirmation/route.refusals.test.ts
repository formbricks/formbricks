import {
  BACKUP_CODES,
  NEW_TOKEN,
  USER_ID,
  betterAuthError,
  confirm,
  enabledUser,
  failSignOutAfterReading,
  lastAudit,
  mockUserRow,
  mocks,
  pendingUser,
  replacedSessionCookies,
  user,
} from "../../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/modules/auth/lib/session-cookie", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/session-cookie")>()),
  getSessionTokenFromCookieHeader: vi.fn(() => null),
}));

/** `POST /api/internal/users/me/two-factor/enrollment/confirmation`. */
describe("POST /api/internal/users/me/two-factor/enrollment/confirmation", () => {
  beforeEach(() => mockUserRow(pendingUser()));

  // Better Auth replaced this browser's session before it threw, and the new cookie was lost with the throw:
  // every session goes, this one too, and the answer says so while still carrying the codes.
  test("when the verify fails after marking the row verified, finishes the confirmation and asks to sign in again", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ backupCodes: BACKUP_CODES, signInAgain: true });
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: undefined,
      onUnrevoked: expect.any(Function),
    });
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "Two-factor verification failed after confirming the setup; finishing it"
    );
    expect(prisma.user.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { twoFactorEnabled: false } })
    );
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "enabled" })
    );
    expect(lastAudit()).toMatchObject({ status: "success", newObject: { twoFactorAuth: "enabled" } });
  });

  test("when the backup codes can't be read, still signs others out, audits, mails, and answers a coded 500", async () => {
    mocks.viewBackupCodes.mockRejectedValue(new Error("decrypt failed"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_backup_codes_unavailable");
    expect(response.headers.getSetCookie()).toEqual(replacedSessionCookies().getSetCookie());
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
      onUnrevoked: expect.any(Function),
    });
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "enabled" })
    );
    expect(lastAudit()).toMatchObject({ targetId: USER_ID, newObject: { twoFactorAuth: "enabled" } });
  });

  test("keeps the session Better Auth set last when it set the session cookie twice", async () => {
    const headers = new Headers();
    headers.append(
      "Set-Cookie",
      `formbricks.session_token=${encodeURIComponent("refreshedOld.sig")}; Path=/`
    );
    headers.append(
      "Set-Cookie",
      `formbricks.session_token=${encodeURIComponent(`${NEW_TOKEN}.sig`)}; Path=/`
    );
    mocks.verifyTOTP.mockResolvedValue({ headers, response: {} });

    await confirm({ code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
      onUnrevoked: expect.any(Function),
    });
  });

  test("answers 422 on code for a wrong or reused code, with no side effects", async () => {
    mocks.verifyTOTP.mockRejectedValue(betterAuthError("UNAUTHORIZED", "INVALID_CODE"));

    const response = await confirm({ code: "000000" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      { name: "code", reason: "The authenticator code is not valid." },
    ]);
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("answers 409 when no setup was started, without checking the code", async () => {
    mockUserRow(user());

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_setup_not_started");
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers 409 when 2FA is already on, without checking the code", async () => {
    mockUserRow(enabledUser());

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_already_enabled");
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers 403 without the licence", async () => {
    mocks.getIsTwoFactorAuthEnabled.mockResolvedValue(false);

    expect((await confirm({ code: "123456" })).status).toBe(403);
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers the coded 500 for a setup the configured keys can't read", async () => {
    mocks.verifyTOTP.mockRejectedValue(
      new APIError("INTERNAL_SERVER_ERROR", { code: "TWO_FACTOR_UNREADABLE", message: "x" })
    );

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_unreadable");
  });

  test("still answers success when the email fails, and logs it by user id", async () => {
    mocks.sendTwoFactorChangedEmail.mockRejectedValueOnce(new Error("SMTP down"));

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, change: "enabled", errName: "Error" }),
      "Two-factor change committed but the email failed"
    );
  });

  test("still answers success when the mailer isn't configured, and logs it by user id", async () => {
    mocks.sendTwoFactorChangedEmail.mockResolvedValueOnce(false);

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { userId: USER_ID, change: "enabled" },
      "Two-factor change committed but the email was not sent"
    );
  });

  test("still answers success when signing the other sessions out fails, and emails without claiming it", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "enabled", otherSessionsSignedOut: false })
    );
  });

  // The retry ends the sessions the sweep read, never the new one, named only by its hash. When the read
  // itself failed there is no set, and the retry ends every session but the new one.
  test("schedules a retry of the sign-out when it fails, keeping the new session", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));

    await confirm({ code: "123456" });

    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledWith({
      userId: USER_ID,
      sessionIds: null,
      keepSessionTokenHash: `sha256(${NEW_TOKEN})`,
    });
  });

  // A sign-in since the sweep met 2FA and isn't in the set the sweep read; no clocks are compared.
  test("retries the sign-out for exactly the sessions the sweep read", async () => {
    failSignOutAfterReading(["session_a"]);

    await confirm({ code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
      onUnrevoked: expect.any(Function),
    });
    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledWith({
      userId: USER_ID,
      sessionIds: ["session_a"],
      keepSessionTokenHash: `sha256(${NEW_TOKEN})`,
    });
  });

  test("does not schedule a retry when the sign-out succeeds", async () => {
    expect((await confirm({ code: "123456" })).status).toBe(200);

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
      onUnrevoked: expect.any(Function),
    });
    expect(mocks.enqueueTwoFactorSessionRevocationJob).not.toHaveBeenCalled();
  });

  test("still answers success when the retry can't be scheduled either, and logs it by user id", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));
    mocks.enqueueTwoFactorSessionRevocationJob.mockRejectedValue(new Error("Redis down"));

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, change: "enabled" }),
      "Two-factor change: the sign-out retry could not be scheduled"
    );
  });

  // Fail closed: without the new token there is no telling the current session from the others.
  test("signs out every session when Better Auth set no session cookie", async () => {
    mocks.verifyTOTP.mockResolvedValue({ headers: new Headers(), response: {} });

    await confirm({ code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: undefined,
      onUnrevoked: expect.any(Function),
    });
  });

  // Old columns left with 2FA off would read as a live old setup once the flag turns on. What the cleanup
  // leaves is asserted on Postgres (`two-factor-routes.integration.test.ts`); here, only that it runs first.
  test("clears abandoned old setup columns while 2FA is off, before Better Auth confirms", async () => {
    await confirm({ code: "123456" });

    expect(prisma.user.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ id: USER_ID, twoFactorEnabled: false }),
        data: { twoFactorSecret: null, backupCodes: null },
      })
    );
    expect(prisma.user.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.verifyTOTP.mock.invocationCallOrder[0]
    );
  });

  test("fails before the verify when the old columns can't be cleared", async () => {
    prisma.user.updateMany.mockRejectedValueOnce(new Error("connection reset"));

    expect((await confirm({ code: "123456" })).status).toBe(500);
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers 400 for a missing or oversized code", async () => {
    expect((await confirm({})).status).toBe(400);
    expect((await confirm({ code: "1".repeat(65) })).status).toBe(400);
    // The cap counts the padding: trimming must not carry an oversized value past it.
    expect((await confirm({ code: `${" ".repeat(59)}123456` })).status).toBe(400);
    expect((await confirm({ code: "123456", trustDevice: true })).status).toBe(400);
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers 429 with when the lock ends while Better Auth has the account locked", async () => {
    // Only Date is frozen, so the remaining time is exact however long the request takes.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T12:00:00.000Z") });
    let response: Response;
    try {
      mocks.verifyTOTP.mockRejectedValue(betterAuthError("TOO_MANY_REQUESTS", "ACCOUNT_TEMPORARILY_LOCKED"));
      prisma.twoFactor.findUnique.mockResolvedValueOnce({
        lockedUntil: new Date(Date.now() + 120_000),
      } as never);

      response = await confirm({ code: "123456" });
    } finally {
      vi.useRealTimers();
    }

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("120");
    expect(prisma.twoFactor.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER_ID } })
    );
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });
});

import {
  BACKUP_CODES,
  NEW_TOKEN,
  USER_ID,
  betterAuthError,
  confirm,
  enabledUser,
  lastAudit,
  mockUserRow,
  mocks,
  pendingUser,
  replacedSessionCookies,
  user,
} from "../../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test } from "vitest";

/** `POST /api/internal/users/me/two-factor/enrollment/confirmation`. */
describe("POST /api/internal/users/me/two-factor/enrollment/confirmation", () => {
  beforeEach(() => mockUserRow(pendingUser()));

  test("turns 2FA on, answers the backup codes once and passes the new session cookie through", async () => {
    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ backupCodes: BACKUP_CODES });
    expect(response.headers.getSetCookie()).toEqual(replacedSessionCookies().getSetCookie());
    expect(mocks.verifyTOTP).toHaveBeenCalledWith({
      body: { code: "123456" },
      headers: expect.any(Headers),
      returnHeaders: true,
    });
    expect(mocks.viewBackupCodes).toHaveBeenCalledWith({ body: { userId: USER_ID } });
  });

  test("signs out every other session, keeping the new one, then emails the user", async () => {
    await confirm({ code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
    });
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith({
      userId: USER_ID,
      email: "ada@example.com",
      locale: "en-US",
      change: "enabled",
      otherSessionsSignedOut: true,
    });
  });

  test("audits the change with its target and both states", async () => {
    await confirm({ code: "123456" });

    expect(lastAudit()).toMatchObject({
      status: "success",
      targetId: USER_ID,
      oldObject: { twoFactorAuth: "setup" },
      newObject: { twoFactorAuth: "enabled" },
    });
  });

  // Setting the flag and clearing the old setup columns is asserted on the database: the stale-snapshot case
  // in `two-factor-routes.integration.test.ts`, and `turnOnForSignIn` in `lib/two-factor-row.integration.test.ts`.

  test("carries on when setting the flag fails but Better Auth already set it", async () => {
    prisma.user.updateMany.mockRejectedValue(new Error("connection reset"));
    mockUserRow(user({ twoFactorEnabled: true }));
    // The route's own read comes first; the re-check after the failed write sees the flag on.
    prisma.user.findUnique.mockResolvedValueOnce(pendingUser() as never);

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(prisma.twoFactor.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { verified: false } })
    );
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
  });

  test("doesn't turn 2FA on when the verified row is gone by the time the flag is set", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_incomplete");
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
  });

  test("when the flag can't be set, puts the setup back to pending and answers a coded 500, keeping the new session", async () => {
    prisma.user.updateMany.mockRejectedValue(new Error("connection reset"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_incomplete");
    expect(prisma.twoFactor.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, verified: true },
      data: { verified: false },
    });
    expect(response.headers.getSetCookie().join(";")).toContain(NEW_TOKEN);
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the flag write and the re-read both fail, answers that the outcome is unknown, keeps the new session and signs the others out", async () => {
    prisma.user.updateMany.mockRejectedValue(new Error("connection reset"));
    // The route's own read comes first; the re-read after the failed write fails too.
    prisma.user.findUnique.mockResolvedValueOnce(pendingUser() as never);
    prisma.user.findUnique.mockRejectedValueOnce(new Error("connection reset"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_unknown");
    expect(response.headers.getSetCookie().join(";")).toContain(NEW_TOKEN);
    // Right whether or not 2FA turned on: the other sessions go, this one stays.
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
    });
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the verify fails and what it left can't be read either, fails with the verify's error", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.$transaction.mockRejectedValueOnce(new Error("connection reset"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "Two-factor verification failed, and what it left couldn't be read"
    );
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the verify fails partway with 2FA on and the row pending, turns 2FA back off and fails", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: false } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: USER_ID, twoFactorEnabled: true, twoFactor: { is: { verified: false } } },
      data: { twoFactorEnabled: false },
    });
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      { userId: USER_ID },
      "Two-factor verification failed partway; undone"
    );
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the verify fails before any of its writes landed, fails without undoing anything", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: false } as never);
    prisma.user.updateMany.mockResolvedValueOnce({ count: 0 });

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the verify fails after marking the row verified, finishes the confirmation", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ backupCodes: BACKUP_CODES });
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

  test("still answers success when the email fails or the mailer isn't configured", async () => {
    mocks.sendTwoFactorChangedEmail.mockRejectedValueOnce(new Error("SMTP down"));
    expect((await confirm({ code: "123456" })).status).toBe(200);

    mocks.sendTwoFactorChangedEmail.mockResolvedValueOnce(false);
    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { userId: USER_ID, change: "enabled" },
      expect.any(String)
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

  // Fail closed: without the new token there is no telling the current session from the others.
  test("signs out every session when Better Auth set no session cookie", async () => {
    mocks.verifyTOTP.mockResolvedValue({ headers: new Headers(), response: {} });

    await confirm({ code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: undefined,
    });
  });

  test("answers 400 for a missing or oversized code", async () => {
    expect((await confirm({})).status).toBe(400);
    expect((await confirm({ code: "1".repeat(65) })).status).toBe(400);
    expect((await confirm({ code: "123456", trustDevice: true })).status).toBe(400);
  });

  test("answers 429 with when the lock ends while Better Auth has the account locked", async () => {
    mocks.verifyTOTP.mockRejectedValue(betterAuthError("TOO_MANY_REQUESTS", "ACCOUNT_TEMPORARILY_LOCKED"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({
      lockedUntil: new Date(Date.now() + 120_000),
    } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(119);
    expect(Number(response.headers.get("Retry-After"))).toBeLessThanOrEqual(120);
    expect(prisma.twoFactor.findUnique).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { lockedUntil: true },
    });
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });
});

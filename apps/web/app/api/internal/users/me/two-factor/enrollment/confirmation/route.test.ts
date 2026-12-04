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
  runTransactionOnMock,
  user,
} from "../../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";

vi.mock("@/modules/auth/lib/session-cookie", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/session-cookie")>()),
  getSessionTokenFromCookieHeader: vi.fn(() => null),
}));

/** `POST /api/internal/users/me/two-factor/enrollment/confirmation`. */
describe("POST /api/internal/users/me/two-factor/enrollment/confirmation", () => {
  beforeEach(() => mockUserRow(pendingUser()));

  test("turns 2FA on, answers the backup codes once and passes the new session cookie through", async () => {
    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ backupCodes: BACKUP_CODES, signInAgain: false });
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
    // The first write clears abandoned old columns before the verify; the flag write after it fails.
    prisma.user.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockRejectedValue(new Error("connection reset"));
    mockUserRow(user({ twoFactorEnabled: true }));
    // The route's own read comes first; the re-check after the failed write sees the flag on.
    prisma.user.findUnique.mockResolvedValueOnce(pendingUser() as never);
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(prisma.twoFactor.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { verified: false } })
    );
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
  });

  // An SSO recovery removed the setup after Better Auth verified it: no code can confirm it now.
  test("doesn't turn 2FA on when the setup is gone by the time the flag is set, and says to start over", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.twoFactor.findUnique.mockResolvedValueOnce(null);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_setup_not_started");
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    // The recovery took the account back: the session Better Auth just minted goes, and the response expires
    // the session cookies, overriding the new cookie `nextCookies` mirrored into Next's store.
    expect(mocks.revokeSessionByToken).toHaveBeenCalledWith(NEW_TOKEN);
    const setCookies = response.headers.getSetCookie();
    expect(setCookies).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^formbricks\.session_token=; Max-Age=0;/),
        expect.stringMatching(/^formbricks\.session_data=; Max-Age=0;/),
      ])
    );
    expect(setCookies.join(";")).not.toContain(NEW_TOKEN);
  });

  test("also expires the cache-cookie chunks the overtaken confirmation set", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.twoFactor.findUnique.mockResolvedValueOnce(null);
    const minted = replacedSessionCookies();
    minted.append("Set-Cookie", "formbricks.session_data.0=abc; Path=/; HttpOnly");
    mocks.verifyTOTP.mockResolvedValue({ headers: minted, response: { token: "old" } });

    const response = await confirm({ code: "123456" });

    expect(response.headers.getSetCookie()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^formbricks\.session_data\.0=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT;/
        ),
      ])
    );
  });

  test("signs this browser out of its own session when the recovery overtook a confirmation that minted none", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.twoFactor.findUnique.mockResolvedValueOnce(null);
    mocks.verifyTOTP.mockResolvedValue({ headers: new Headers(), response: {} });
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValueOnce("old");
    prisma.session.findUnique.mockResolvedValue({
      userId: USER_ID,
      expires: new Date(Date.now() + 60_000),
      user: { isActive: true },
    } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect(mocks.revokeSessionByToken).toHaveBeenCalledWith("old");
    expect(response.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringMatching(/^formbricks\.session_token=; Max-Age=0;/)])
    );
  });

  test("still refuses and expires the cookies when the overtaken confirmation's session can't be revoked", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.twoFactor.findUnique.mockResolvedValueOnce(null);
    mocks.revokeSessionByToken.mockRejectedValueOnce(new Error("connection reset"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_setup_not_started");
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "Could not revoke the session of a confirmation an SSO recovery overtook"
    );
    expect(response.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringMatching(/^formbricks\.session_token=; Max-Age=0;/)])
    );
  });

  test("doesn't turn 2FA on when the setup is back to pending by the time the flag is set, and asks for the next code", async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: false } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_incomplete");
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
  });

  test("when the flag can't be set, puts the setup back to pending and answers a coded 500, keeping the new session", async () => {
    // The first write clears abandoned old columns before the verify; the flag write after it fails.
    prisma.user.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_incomplete");
    // The row going back to pending is asserted on the database: two-factor-row.integration.test.ts.
    expect(response.headers.getSetCookie().join(";")).toContain(NEW_TOKEN);
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the flag write and the re-read both fail, answers that the outcome is unknown, keeps the new session and signs the others out", async () => {
    // The first write clears abandoned old columns before the verify; the flag write after it fails.
    prisma.user.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockRejectedValue(new Error("connection reset"));
    // The route's own read comes first; the re-read after the failed write fails too.
    prisma.user.findUnique.mockResolvedValueOnce(pendingUser() as never);
    prisma.user.findUnique.mockRejectedValueOnce(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: true } as never);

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

  // 2FA may have turned on: the other sessions go either way, and neither codes nor mail claim the change.
  test("when the verify fails and what it left can't be read either, answers that the outcome is unknown and signs the others out", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    // The account read and the old-setup cleanup work; the settle that reads what the verify left fails.
    prisma.$transaction
      .mockImplementationOnce(runTransactionOnMock as never)
      .mockImplementationOnce(runTransactionOnMock as never)
      .mockRejectedValueOnce(new Error("connection reset"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("two_factor_confirmation_unknown");
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
      "Two-factor verification failed, and what it left couldn't be read"
    );
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledTimes(1);
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith(expect.objectContaining({ userId: USER_ID }));
    expect(mocks.viewBackupCodes).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("when the verify fails partway with 2FA on and the row pending, turns 2FA back off and fails", async () => {
    mocks.verifyTOTP.mockRejectedValue(new Error("connection reset"));
    prisma.twoFactor.findUnique.mockResolvedValueOnce({ verified: false } as never);

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    // The flag going back off is asserted on the database: two-factor-partial-writes.integration.test.ts.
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
    // The clear of abandoned old columns, then the undo, which finds nothing to turn off.
    prisma.user.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 0 });

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(500);
    expect(mocks.loggerWarn).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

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

  // The retry ends the sessions that existed at the change, never the new one, named only by its hash.
  test("schedules a retry of the sign-out when it fails, keeping the new session", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));
    const before = Date.now();

    await confirm({ code: "123456" });

    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledTimes(1);
    const [job] = mocks.enqueueTwoFactorSessionRevocationJob.mock.calls[0];
    expect(job).toEqual({
      userId: USER_ID,
      cutoff: expect.any(String),
      keepSessionTokenHash: `sha256(${NEW_TOKEN})`,
    });
    expect(Date.parse(job.cutoff)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(job.cutoff)).toBeLessThanOrEqual(Date.now());
  });

  // The first sweep ends every other session (it runs after the commit, whatever the clocks say); its
  // retry runs later, so it ends only those created by the change: a sign-in since then met 2FA, and stays.
  test("retries the sign-out for the sessions created by the time 2FA turned on", async () => {
    const turnedOnAt = Date.parse("2026-12-03T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(turnedOnAt);
      mocks.viewBackupCodes.mockImplementationOnce(async () => {
        vi.setSystemTime(turnedOnAt + 60_000);
        return { status: true, backupCodes: BACKUP_CODES };
      });
      mocks.revokeUserSessionsExcept.mockRejectedValueOnce(new Error("Redis down"));

      await confirm({ code: "123456" });
    } finally {
      vi.useRealTimers();
    }

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
    });
    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledWith(
      expect.objectContaining({ cutoff: new Date(turnedOnAt).toISOString() })
    );
  });

  test("does not schedule a retry when the sign-out succeeds", async () => {
    expect((await confirm({ code: "123456" })).status).toBe(200);

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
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

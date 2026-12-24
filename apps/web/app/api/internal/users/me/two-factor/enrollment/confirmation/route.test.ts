import {
  BACKUP_CODES,
  NEW_TOKEN,
  USER_ID,
  confirm,
  lastAudit,
  mockUserRow,
  mocks,
  pendingUser,
  replacedSessionCookies,
  runTransactionOnMock,
  user,
} from "../../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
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
      onUnrevoked: expect.any(Function),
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
      onUnrevoked: expect.any(Function),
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
});

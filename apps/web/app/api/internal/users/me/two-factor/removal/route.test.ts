import {
  NEW_TOKEN,
  USER_ID,
  betterAuthError,
  enabledUser,
  lastAudit,
  mockUserRow,
  mocks,
  pendingUser,
  remove,
  replacedSessionCookies,
} from "../__mocks__/two-factor-routes";
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";

// The request's verified session token, which binds a removal proof: the test cookie carries no valid signature.
vi.mock("@/modules/auth/lib/session-cookie", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/session-cookie")>()),
  getSessionTokenFromCookieHeader: vi.fn(),
}));

/** `POST /api/internal/users/me/two-factor/removal`. */
describe("POST /api/internal/users/me/two-factor/removal", () => {
  beforeEach(() => {
    mockUserRow(enabledUser());
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue("old");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("with an authenticator code: turns 2FA off, clears the old columns and answers 204", async () => {
    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(replacedSessionCookies().getSetCookie());
    expect(mocks.verifyTOTP).toHaveBeenCalledWith({ body: { code: "123456" }, headers: expect.any(Headers) });
    expect(mocks.verifyBackupCode).not.toHaveBeenCalled();
    expect(mocks.disableTwoFactor).toHaveBeenCalledWith({
      body: { password: "Correct-horse-1" },
      headers: expect.any(Headers),
      returnHeaders: true,
    });
    // Which rows the cleanup may touch is shown on Postgres ("finishTwoFactorRemoval" in
    // two-factor-row.integration.test.ts).
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { twoFactorEnabled: false, twoFactorSecret: null, backupCodes: null } })
    );
    expect(lastAudit()).toMatchObject({
      status: "success",
      targetId: USER_ID,
      oldObject: { twoFactorAuth: "enabled" },
      newObject: { twoFactorAuth: "disabled", verifiedWith: "authenticatorCode" },
    });
  });

  test("with a backup code: spends it through Better Auth, never the old column", async () => {
    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(204);
    expect(mocks.verifyBackupCode).toHaveBeenCalledWith({
      body: { code: "0123-4567-89ab-cdef" },
      headers: expect.any(Headers),
    });
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ newObject: { verifiedWith: "backupCode" } });
  });

  test("signs out every other session, keeping the new one, then emails the user", async () => {
    await remove({ password: "Correct-horse-1", code: "123456" });

    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: NEW_TOKEN,
    });
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "disabled", otherSessionsSignedOut: true })
    );
  });

  test("schedules a retry of the sign-out when it fails, keeping the new session", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(204);

    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledWith({
      userId: USER_ID,
      cutoff: expect.any(String),
      keepSessionTokenHash: `sha256(${NEW_TOKEN})`,
    });
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "disabled", otherSessionsSignedOut: false })
    );
  });

  // The first sweep ends every other session; its retry runs later, so it ends only those created by the
  // removal: a sign-in since then met 2FA off by its own choice, and stays.
  test("retries the sign-out for the sessions created by the time 2FA turned off", async () => {
    const requestedAt = Date.parse("2026-12-03T12:00:00.000Z");
    const turnedOffAt = requestedAt + 60_000;
    vi.useFakeTimers({ toFake: ["Date"], now: requestedAt });
    // Better Auth's disable takes a minute, and the removal's own write after it another: the cutoff is
    // the moment the disable returned, neither when the request began nor once the cleanup ran.
    mocks.disableTwoFactor.mockImplementationOnce(async () => {
      vi.setSystemTime(turnedOffAt);
      return { headers: replacedSessionCookies(), response: { status: true } };
    });
    prisma.user.updateMany.mockImplementationOnce((() => {
      vi.setSystemTime(turnedOffAt + 60_000);
      return Promise.resolve({ count: 1 });
    }) as never);
    mocks.revokeUserSessionsExcept.mockRejectedValueOnce(new Error("Redis down"));

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(204);

    expect(mocks.enqueueTwoFactorSessionRevocationJob).toHaveBeenCalledWith(
      expect.objectContaining({ cutoff: new Date(turnedOffAt).toISOString() })
    );
  });

  test("queues no retry on an instance with no job consumer, and logs that none was scheduled", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));
    mocks.jobsQueueingEnabled.mockReturnValue(false);

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(204);

    expect(mocks.enqueueTwoFactorSessionRevocationJob).not.toHaveBeenCalled();
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, change: "disabled" }),
      "Two-factor change: the sign-out retry could not be scheduled"
    );
  });

  // Better Auth turned the flag off, then failed; deleting the row it didn't get to fails too. 2FA is off,
  // so the removal must finish now: a second removal would only answer that 2FA is off.
  test("finishes a removal whose disable turned 2FA off, even when the leftover row can't be deleted", async () => {
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockResolvedValueOnce({ twoFactorEnabled: false } as never);
    prisma.twoFactor.deleteMany.mockRejectedValueOnce(new Error("connection reset"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(204);
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: USER_ID,
      keepSessionToken: undefined,
    });
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ change: "disabled" })
    );
  });

  test("fails a removal whose disable threw while 2FA is still on, changing nothing", async () => {
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockResolvedValueOnce({ twoFactorEnabled: true } as never);

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(500);
    expect(prisma.twoFactor.deleteMany).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
    // The next authenticator code works for a retry: only a spent backup code needs a proof.
    expect(mocks.keepRemovalProof).not.toHaveBeenCalled();
  });

  // The backup code is spent before the disable runs: without a proof the user, perhaps with no authenticator
  // left, could not retry.
  test("keeps this session's proof of a backup code whose removal failed with 2FA still on", async () => {
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockResolvedValueOnce({ twoFactorEnabled: true } as never);

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(500);
    expect(mocks.verifyBackupCode).toHaveBeenCalledOnce();
    expect(mocks.keepRemovalProof).toHaveBeenCalledWith(USER_ID, `proof(${USER_ID},old,0123-4567-89ab-cdef)`);
  });

  test("a retry from that session with that backup code takes the proof instead of the spent code", async () => {
    mocks.takeRemovalProof.mockResolvedValue(true);

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(204);
    expect(mocks.takeRemovalProof).toHaveBeenCalledWith(USER_ID, `proof(${USER_ID},old,0123-4567-89ab-cdef)`);
    expect(mocks.verifyBackupCode).not.toHaveBeenCalled();
    expect(mocks.verifyUserPassword).toHaveBeenCalledWith(USER_ID, "Correct-horse-1");
    expect(mocks.disableTwoFactor).toHaveBeenCalledOnce();
    expect(lastAudit()).toMatchObject({ status: "success", newObject: { verifiedWith: "backupCode" } });
  });

  test("keeps no proof without a verified session token to bind it to, and checks the code as usual", async () => {
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue(null);
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockResolvedValueOnce({ twoFactorEnabled: true } as never);

    expect((await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" })).status).toBe(
      500
    );
    expect(mocks.takeRemovalProof).not.toHaveBeenCalled();
    expect(mocks.verifyBackupCode).toHaveBeenCalledOnce();
    expect(mocks.keepRemovalProof).not.toHaveBeenCalled();
  });

  test("checks a backup code with Better Auth when no proof is kept for it", async () => {
    expect((await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" })).status).toBe(
      204
    );

    expect(mocks.takeRemovalProof).toHaveBeenCalledOnce();
    expect(mocks.verifyBackupCode).toHaveBeenCalledOnce();
    expect(mocks.keepRemovalProof).not.toHaveBeenCalled();
  });

  test("never takes a proof before the password checks out", async () => {
    mocks.verifyUserPassword.mockResolvedValue(false);
    mocks.takeRemovalProof.mockResolvedValue(true);

    expect((await remove({ password: "wrong", backupCode: "0123-4567-89ab-cdef" })).status).toBe(422);
    expect(mocks.takeRemovalProof).not.toHaveBeenCalled();
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });

  // Better Auth may have turned 2FA off before it threw, and a second removal would answer that 2FA is off
  // without signing anything out: the other sessions go now, which is right either way.
  test("signs the other sessions out when the disable threw and the state can't be read", async () => {
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockRejectedValueOnce(new Error("connection reset"));

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(500);
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalledWith(expect.objectContaining({ userId: USER_ID }));
    expect(prisma.twoFactor.deleteMany).not.toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
  });

  test("keeps the proof of a spent backup code when the disable threw and the state can't be read", async () => {
    mocks.disableTwoFactor.mockRejectedValue(new Error("connection reset"));
    prisma.user.findUnique
      .mockResolvedValueOnce(enabledUser() as never)
      .mockRejectedValueOnce(new Error("connection reset"));

    expect((await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" })).status).toBe(
      500
    );
    expect(mocks.keepRemovalProof).toHaveBeenCalledWith(USER_ID, `proof(${USER_ID},old,0123-4567-89ab-cdef)`);
  });

  // The disable answered rather than failed: nothing is left to retry with the same proof.
  test.each([
    ["the password changed meanwhile", () => betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"), 422],
    ["the session ended meanwhile", () => APIError.fromStatus("UNAUTHORIZED"), 401],
  ] as const)("keeps no proof when the disable answers that %s", async (_case, error, status) => {
    mocks.disableTwoFactor.mockRejectedValue(error());

    expect((await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" })).status).toBe(
      status
    );
    expect(mocks.keepRemovalProof).not.toHaveBeenCalled();
  });

  // A mistyped password must not burn the code's time step or spend a backup code.
  test("checks the password before the code, and a wrong one answers 422 on password", async () => {
    mocks.verifyUserPassword.mockResolvedValue(false);

    const response = await remove({ password: "Wrong-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0].name).toBe("password");
    expect(mocks.verifyBackupCode).not.toHaveBeenCalled();
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });

  test.each([
    ["code", { code: "000000" }, "verifyTOTP", "INVALID_CODE", "authenticatorCode"],
    [
      "backupCode",
      { backupCode: "0123-4567-89ab-cdef" },
      "verifyBackupCode",
      "INVALID_BACKUP_CODE",
      "backupCode",
    ],
  ] as const)(
    "a wrong or spent %s answers 422 on that field and leaves 2FA on",
    async (field, factor, method, code, verifiedWith) => {
      mocks[method].mockRejectedValue(betterAuthError("UNAUTHORIZED", code));

      const response = await remove({ password: "Correct-horse-1", ...factor });

      expect(response.status).toBe(422);
      expect((await response.json()).invalid_params[0].name).toBe(field);
      expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
      expect(mocks.keepRemovalProof).not.toHaveBeenCalled();
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
      expect(lastAudit()).toMatchObject({
        status: "failure",
        newObject: { verifiedWith },
      });
    }
  );

  test("a backup code another request spent at the same moment answers 422", async () => {
    mocks.verifyBackupCode.mockRejectedValue(APIError.fromStatus("CONFLICT", { message: "Try again" }));

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(422);
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 409 while 2FA is off", async () => {
    mockUserRow(pendingUser());

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_not_enabled");
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  // A lapsed licence must never trap 2FA on.
  test("works without the licence", async () => {
    mocks.getIsTwoFactorAuthEnabled.mockResolvedValue(false);

    expect((await remove({ password: "Correct-horse-1", code: "123456" })).status).toBe(204);
  });

  test("answers 400 for a code and a backup code together, or neither", async () => {
    expect((await remove({ password: "Correct-horse-1", code: "123456", backupCode: "x" })).status).toBe(400);
    expect((await remove({ password: "Correct-horse-1" })).status).toBe(400);
    expect((await remove({ code: "123456" })).status).toBe(400);
  });

  test("still answers 204 when clearing the old columns fails: 2FA is already off where sign-in reads", async () => {
    prisma.user.updateMany.mockRejectedValue(new Error("connection reset"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(204);
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
  });

  test("answers 422 on password when the password changed between the two checks", async () => {
    mocks.disableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "password" })]);
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
  });

  test("answers 429 with Retry-After until the lock ends when Better Auth has the account locked", async () => {
    mocks.verifyBackupCode.mockRejectedValue(
      betterAuthError("TOO_MANY_REQUESTS", "ACCOUNT_TEMPORARILY_LOCKED")
    );
    // Only `Date` is faked, so the route's promises still settle; restored in `afterEach`.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-03T12:00:00Z") });
    prisma.twoFactor.findUnique.mockResolvedValue({ lockedUntil: new Date(Date.now() + 30_000) } as never);

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure" });
  });

  test("answers 429 without Retry-After when no lock end is known", async () => {
    mocks.verifyBackupCode.mockRejectedValue(
      betterAuthError("TOO_MANY_REQUESTS", "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE")
    );
    prisma.twoFactor.findUnique.mockResolvedValue({ lockedUntil: null } as never);

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });
});

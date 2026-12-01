import { APIError } from "better-auth/api";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST as CONFIRM } from "./enrollment/confirmation/route";
import { POST as ENROLL } from "./enrollment/route";
import { POST as REMOVE } from "./removal/route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  findUnique: vi.fn(),
  updateUser: vi.fn(),
  updateManyUsers: vi.fn(),
  deleteManyTwoFactor: vi.fn(),
  updateManyTwoFactor: vi.fn(),
  verifyUserPassword: vi.fn(),
  getIsTwoFactorAuthEnabled: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
  enableTwoFactor: vi.fn(),
  verifyTOTP: vi.fn(),
  verifyBackupCode: vi.fn(),
  viewBackupCodes: vi.fn(),
  disableTwoFactor: vi.fn(),
  revokeUserSessionsExcept: vi.fn(),
  sendTwoFactorChangedEmail: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: { findUnique: mocks.findUnique, update: mocks.updateUser, updateMany: mocks.updateManyUsers },
    twoFactor: { deleteMany: mocks.deleteManyTwoFactor, updateMany: mocks.updateManyTwoFactor },
  },
}));
vi.mock("@/lib/user/password", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/user/password")>()),
  verifyUserPassword: mocks.verifyUserPassword,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsTwoFactorAuthEnabled: mocks.getIsTwoFactorAuthEnabled,
}));
vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "formbricks.session_token" } } }),
    api: {
      enableTwoFactor: mocks.enableTwoFactor,
      verifyTOTP: mocks.verifyTOTP,
      verifyBackupCode: mocks.verifyBackupCode,
      viewBackupCodes: mocks.viewBackupCodes,
      disableTwoFactor: mocks.disableTwoFactor,
    },
  },
}));
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  revokeUserSessionsExcept: mocks.revokeUserSessionsExcept,
}));
vi.mock("@/modules/email/lib/account-security-emails", () => ({
  sendTwoFactorChangedEmail: mocks.sendTwoFactorChangedEmail,
}));
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  headers: vi.fn(async () => new Headers({ cookie: "formbricks.session_token=old.sig" })),
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })),
    error: mocks.loggerError,
    warn: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const NEW_TOKEN = "newSessionToken123";
const TOTP_URI = "otpauth://totp/Formbricks:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Formbricks";
const BACKUP_CODES = ["0123-4567-89ab-cdef", "fedc-ba98-7654-3210"];

const user = (overrides: Record<string, unknown> = {}) => ({
  id: USER_ID,
  email: "ada@example.com",
  locale: "en-US",
  accounts: [{ id: "credential-account" }],
  twoFactorEnabled: false,
  twoFactor: null,
  ...overrides,
});
const pendingUser = () => user({ twoFactor: { verified: false } });
const enabledUser = () => user({ twoFactorEnabled: true, twoFactor: { verified: true } });

/** What Better Auth sets when it replaces the session: the signed token cookie and the cookie cache. */
const replacedSessionCookies = () => {
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    `formbricks.session_token=${encodeURIComponent(`${NEW_TOKEN}.c2lnbmF0dXJl+/=`)}; Path=/; HttpOnly; SameSite=Lax`
  );
  headers.append("Set-Cookie", "formbricks.session_data=abc; Path=/; HttpOnly");
  return headers;
};

const betterAuthError = (status: "BAD_REQUEST" | "UNAUTHORIZED", code: string) =>
  new APIError(status, { code, message: code });

const post = (handler: (req: NextRequest, props: never) => Promise<Response>, path: string, body: unknown) =>
  handler(
    new NextRequest(`http://localhost/api/internal/users/me/two-factor${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify(body),
    }),
    {} as never
  );
const enroll = (body: unknown) => post(ENROLL, "/enrollment", body);
const confirm = (body: unknown) => post(CONFIRM, "/enrollment/confirmation", body);
const remove = (body: unknown) => post(REMOVE, "/removal", body);

const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.findUnique.mockResolvedValue(user());
  mocks.updateUser.mockResolvedValue({});
  mocks.updateManyUsers.mockResolvedValue({ count: 0 });
  mocks.verifyUserPassword.mockResolvedValue(true);
  mocks.getIsTwoFactorAuthEnabled.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.enableTwoFactor.mockResolvedValue({
    method: "totp",
    totpURI: TOTP_URI,
    backupCodes: ["not", "these"],
  });
  mocks.verifyTOTP.mockResolvedValue({ headers: replacedSessionCookies(), response: { token: "old" } });
  mocks.verifyBackupCode.mockResolvedValue({ token: "old" });
  mocks.viewBackupCodes.mockResolvedValue({ status: true, backupCodes: BACKUP_CODES });
  mocks.disableTwoFactor.mockResolvedValue({ headers: replacedSessionCookies(), response: { status: true } });
  mocks.revokeUserSessionsExcept.mockResolvedValue(2);
  mocks.sendTwoFactorChangedEmail.mockResolvedValue(true);
});

describe.each([
  ["enrollment", () => enroll({ password: "Correct-horse-1" })],
  ["confirmation", () => confirm({ code: "123456" })],
  ["removal", () => remove({ password: "Correct-horse-1", code: "123456" })],
])("POST %s: rules every 2FA route shares", (_name, send) => {
  test("spends the twoFactorManage budget, and answers 429 with Retry-After when it is spent", async () => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Too many requests", 1800));

    const response = await send();

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("1800");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.twoFactorManage, USER_ID);
    // Refused before the audit entry exists (ENG-2872): a 429 is not audited.
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("refuses an SSO-only account (no password sign-in) with 403", async () => {
    mocks.findUnique.mockResolvedValue({ ...enabledUser(), accounts: [] });

    const response = await send();

    expect(response.status).toBe(403);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect((await send()).status).toBe(401);
  });

  test("refuses a cross-origin write", async () => {
    const handler = { enrollment: ENROLL, confirmation: CONFIRM, removal: REMOVE }[_name as "enrollment"];
    const response = await handler(
      new NextRequest("http://localhost/api/internal/users/me/two-factor", {
        method: "POST",
        headers: { "Content-Type": "application/json", "sec-fetch-site": "cross-site" },
        body: JSON.stringify({}),
      }),
      {}
    );

    expect(response.status).toBe(403);
    expect(mocks.applyRateLimit).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/users/me/two-factor/enrollment", () => {
  test("starts a setup and answers 201 with the URI, a QR code and the key, but no backup codes", async () => {
    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const { data } = await response.json();
    expect(data).toEqual({
      totpUri: TOTP_URI,
      qrCodeDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      secret: "JBSWY3DPEHPK3PXP",
    });
    expect(mocks.enableTwoFactor).toHaveBeenCalledWith({
      body: { password: "Correct-horse-1" },
      headers: expect.any(Headers),
    });
    expect(lastAudit()).toMatchObject({
      action: "updated",
      targetType: "twoFactorAuth",
      status: "success",
      targetId: USER_ID,
      oldObject: { twoFactorAuth: "disabled" },
      newObject: { twoFactorAuth: "setup" },
    });
  });

  test("replaces a pending setup with the password, forgetting the step claimed on the old secret", async () => {
    mocks.findUnique.mockResolvedValue(pendingUser());

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(lastAudit()).toMatchObject({ oldObject: { twoFactorAuth: "setup" } });
    expect(mocks.updateManyTwoFactor).toHaveBeenCalledWith({
      where: { userId: USER_ID, verified: false },
      data: { lastAcceptedStep: null },
    });
    expect(mocks.deleteManyTwoFactor).not.toHaveBeenCalled();
  });

  test("clears a verified row left over while 2FA is off, so Better Auth can start a setup", async () => {
    mocks.findUnique.mockResolvedValue(user({ twoFactor: { verified: true } }));

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(201);
    expect(mocks.deleteManyTwoFactor).toHaveBeenCalledWith({
      where: { userId: USER_ID, verified: true, lastAcceptedStep: null, user: { twoFactorEnabled: false } },
    });
    expect(mocks.deleteManyTwoFactor.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enableTwoFactor.mock.invocationCallOrder[0]
    );
  });

  // An account with only old data has no verified row but its factor is active.
  test("answers 409 while 2FA is on, even with no Better Auth row, without calling Better Auth", async () => {
    mocks.findUnique.mockResolvedValue(user({ twoFactorEnabled: true }));

    const response = await enroll({ password: "Correct-horse-1" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_already_enabled");
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 422 on password for a wrong password, audited as a failure", async () => {
    mocks.enableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"));

    const response = await enroll({ password: "Wrong-horse-1" });

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params).toEqual([
      { name: "password", reason: "The password is not correct." },
    ]);
    expect(lastAudit()).toMatchObject({ status: "failure", targetId: USER_ID });
  });

  test("answers 403 without the licence", async () => {
    mocks.getIsTwoFactorAuthEnabled.mockResolvedValue(false);

    expect((await enroll({ password: "Correct-horse-1" })).status).toBe(403);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("never passes trustDevice or anything but the password", async () => {
    expect((await enroll({ password: "Correct-horse-1", trustDevice: true })).status).toBe(400);
    expect(mocks.enableTwoFactor).not.toHaveBeenCalled();
  });

  test("answers 400 for a missing or oversized password", async () => {
    expect((await enroll({})).status).toBe(400);
    expect((await enroll({ password: "x".repeat(1025) })).status).toBe(400);
  });

  test("sends no email and signs nobody out: nothing changes for sign-in yet", async () => {
    await enroll({ password: "Correct-horse-1" });

    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/users/me/two-factor/enrollment/confirmation", () => {
  beforeEach(() => mocks.findUnique.mockResolvedValue(pendingUser()));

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

  // A session snapshot from before the legacy turn-off action still says 2FA is on, so Better Auth
  // verifies the row but leaves the flag off; sign-in would then skip the second factor.
  test("sets User.twoFactorEnabled itself, in case Better Auth's session snapshot was stale", async () => {
    await confirm({ code: "123456" });

    expect(mocks.updateManyUsers).toHaveBeenCalledWith({
      where: { id: USER_ID, twoFactorEnabled: false },
      data: { twoFactorEnabled: true },
    });
  });

  test("still signs others out and mails when setting the flag itself fails", async () => {
    mocks.updateManyUsers.mockRejectedValue(new Error("connection reset"));

    expect((await confirm({ code: "123456" })).status).toBe(200);
    expect(mocks.revokeUserSessionsExcept).toHaveBeenCalled();
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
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
    mocks.findUnique.mockResolvedValue(user());

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("two_factor_setup_not_started");
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
  });

  test("answers 409 when 2FA is already on, without checking the code", async () => {
    mocks.findUnique.mockResolvedValue(enabledUser());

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

  test("still answers success when signing the other sessions out fails, and still emails", async () => {
    mocks.revokeUserSessionsExcept.mockRejectedValue(new Error("Redis down"));

    const response = await confirm({ code: "123456" });

    expect(response.status).toBe(200);
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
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
});

describe("POST /api/internal/users/me/two-factor/removal", () => {
  beforeEach(() => mocks.findUnique.mockResolvedValue(enabledUser()));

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
    expect(mocks.updateUser).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { twoFactorSecret: null, backupCodes: null },
    });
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
      expect.objectContaining({ change: "disabled" })
    );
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
    ["code", { code: "000000" }, "verifyTOTP", "INVALID_CODE"],
    ["backupCode", { backupCode: "0123-4567-89ab-cdef" }, "verifyBackupCode", "INVALID_BACKUP_CODE"],
  ] as const)(
    "a wrong or spent %s answers 422 on that field and leaves 2FA on",
    async (field, factor, method, code) => {
      mocks[method].mockRejectedValue(betterAuthError("UNAUTHORIZED", code));

      const response = await remove({ password: "Correct-horse-1", ...factor });

      expect(response.status).toBe(422);
      expect((await response.json()).invalid_params[0].name).toBe(field);
      expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
      expect(mocks.updateUser).not.toHaveBeenCalled();
      expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
      expect(lastAudit()).toMatchObject({
        status: "failure",
        newObject: { verifiedWith: expect.any(String) },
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
    mocks.findUnique.mockResolvedValue(pendingUser());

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
    mocks.updateUser.mockRejectedValue(new Error("connection reset"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(204);
    expect(mocks.sendTwoFactorChangedEmail).toHaveBeenCalled();
  });

  test("answers 422 on password when the password changed between the two checks", async () => {
    mocks.disableTwoFactor.mockRejectedValue(betterAuthError("BAD_REQUEST", "INVALID_PASSWORD"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(422);
    expect(mocks.sendTwoFactorChangedEmail).not.toHaveBeenCalled();
  });
});

describe("a session that ends while the request runs", () => {
  test("answers 401 when the session is gone by the time 2FA is turned off", async () => {
    mocks.findUnique.mockResolvedValue(enabledUser());
    mocks.disableTwoFactor.mockRejectedValue(betterAuthError("UNAUTHORIZED", "UNAUTHORIZED"));

    const response = await remove({ password: "Correct-horse-1", code: "123456" });

    expect(response.status).toBe(401);
    expect(mocks.revokeUserSessionsExcept).not.toHaveBeenCalled();
  });

  test("answers 401 when Better Auth finds neither the session nor a challenge", async () => {
    mocks.findUnique.mockResolvedValue(enabledUser());
    mocks.verifyBackupCode.mockRejectedValue(betterAuthError("UNAUTHORIZED", "INVALID_TWO_FACTOR_COOKIE"));

    const response = await remove({ password: "Correct-horse-1", backupCode: "0123-4567-89ab-cdef" });

    expect(response.status).toBe(401);
    expect(mocks.disableTwoFactor).not.toHaveBeenCalled();
  });
});

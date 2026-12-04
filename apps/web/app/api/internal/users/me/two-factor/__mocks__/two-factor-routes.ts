/**
 * Shared setup for the three 2FA route unit tests: the mocks every route needs (imported first, so they are
 * in place before the routes load), a signed-in user without 2FA, Better Auth answering as it does on
 * success, and helpers that call each route. `after()` work runs before a helper returns, as it would once
 * the response was sent.
 */
import { prisma } from "@/lib/__mocks__/database";
import { APIError } from "better-auth/api";
import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { flushAfter } from "@/integration/after";
import { POST as CONFIRM } from "../enrollment/confirmation/route";
import { POST as ENROLL } from "../enrollment/route";
import { POST as REMOVE } from "../removal/route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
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
  revokeSessionByToken: vi.fn(),
  enqueueTwoFactorSessionRevocationJob: vi.fn(),
  jobsQueueingEnabled: vi.fn(),
  sendTwoFactorChangedEmail: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  acquireLock: vi.fn(),
  keepRemovalProof: vi.fn(),
  takeRemovalProof: vi.fn(),
  releaseLock: vi.fn(),
}));

export { mocks };

vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
vi.mock("@/lib/user/password", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/user/password")>()),
  verifyUserPassword: mocks.verifyUserPassword,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsTwoFactorAuthEnabled: mocks.getIsTwoFactorAuthEnabled,
}));
vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {
    $context: Promise.resolve({
      authCookies: {
        sessionToken: { name: "formbricks.session_token", attributes: { path: "/", httpOnly: true } },
        sessionData: { name: "formbricks.session_data", attributes: { path: "/", httpOnly: true } },
        dontRememberToken: { name: "formbricks.dont_remember", attributes: { path: "/", httpOnly: true } },
      },
    }),
    api: {
      enableTwoFactor: mocks.enableTwoFactor,
      verifyTOTP: mocks.verifyTOTP,
      verifyBackupCode: mocks.verifyBackupCode,
      viewBackupCodes: mocks.viewBackupCodes,
      disableTwoFactor: mocks.disableTwoFactor,
    },
  },
}));
/** Stands in for the real record: the sign-out read these sessions and couldn't revoke them. */
const unrevokedSessions = vi.hoisted(() => new WeakMap<object, string[]>());
/** The store's error, as the sweep rethrows it after reading `sessionIds`. */
export const unrevokedSessionsError = (sessionIds: string[], error = new Error("Redis down")): Error => {
  unrevokedSessions.set(error, sessionIds);
  return error;
};
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  getUnrevokedSessionIds: (error: unknown) =>
    (typeof error === "object" && error !== null && unrevokedSessions.get(error)) || null,
  revokeUserSessionsExcept: mocks.revokeUserSessionsExcept,
  revokeSessionByToken: mocks.revokeSessionByToken,
  hashSessionToken: (token: string) => `sha256(${token})`,
}));
vi.mock("@/lib/jobs/config", () => ({
  getJobsQueueingConfig: () => ({ enabled: mocks.jobsQueueingEnabled() }),
}));
vi.mock("@formbricks/jobs", () => ({
  enqueueTwoFactorSessionRevocationJob: mocks.enqueueTwoFactorSessionRevocationJob,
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
    warn: mocks.loggerWarn,
    info: vi.fn(),
  },
}));
vi.mock("server-only", () => ({}));
// The per-user operation lock (Redis): granted by default; route.test.ts covers busy and unavailable.
vi.mock("@/lib/cache/lock", () => ({ acquireLock: mocks.acquireLock }));
// A failed removal's proof (Redis): none kept by default.
vi.mock("../lib/removal-proof", () => ({
  removalProofDigest: (userId: string, sessionToken: string, backupCode: string) =>
    `proof(${userId},${sessionToken},${backupCode})`,
  keepRemovalProof: mocks.keepRemovalProof,
  takeRemovalProof: mocks.takeRemovalProof,
}));

export const USER_ID = "cluser1111111111111111111";
/** Runs an interactive `$transaction` on the mocked client, handing it the mock as its transaction client. */
export const runTransactionOnMock = (fn: (tx: typeof prisma) => unknown): unknown => fn(prisma);

export const NEW_TOKEN = "newSessionToken123";
export const TOTP_URI =
  "otpauth://totp/Formbricks:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Formbricks";
export const BACKUP_CODES = ["0123-4567-89ab-cdef", "fedc-ba98-7654-3210"];

export const user = (overrides: Record<string, unknown> = {}) => ({
  id: USER_ID,
  email: "ada@example.com",
  locale: "en-US",
  accounts: [{ id: "credential-account" }],
  twoFactorEnabled: false,
  twoFactor: null,
  ...overrides,
});
export const pendingUser = () => user({ twoFactor: { verified: false } });
export const enabledUser = () => user({ twoFactorEnabled: true, twoFactor: { verified: true } });

/** The user row the routes read (`getTwoFactorAccount`). */
export const mockUserRow = (row: ReturnType<typeof user> | null) =>
  prisma.user.findUnique.mockResolvedValue(row as never);

/** What Better Auth sets when it replaces the session: the signed token cookie and the cookie cache. */
export const replacedSessionCookies = () => {
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    `formbricks.session_token=${encodeURIComponent(`${NEW_TOKEN}.c2lnbmF0dXJl+/=`)}; Path=/; HttpOnly; SameSite=Lax`
  );
  headers.append("Set-Cookie", "formbricks.session_data=abc; Path=/; HttpOnly");
  return headers;
};

export const betterAuthError = (status: "BAD_REQUEST" | "UNAUTHORIZED" | "TOO_MANY_REQUESTS", code: string) =>
  new APIError(status, { code, message: code });

const post = async (
  handler: (req: NextRequest, props: never) => Promise<Response>,
  path: string,
  body: unknown
): Promise<Response> => {
  const response = await handler(
    new NextRequest(`http://localhost/api/internal/users/me/two-factor${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify(body),
    }),
    {} as never
  );
  await flushAfter();
  return response;
};
export const enroll = (body: unknown) => post(ENROLL, "/enrollment", body);
export const confirm = (body: unknown) => post(CONFIRM, "/enrollment/confirmation", body);
export const remove = (body: unknown) => post(REMOVE, "/removal", body);

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mockUserRow(user());
  prisma.user.update.mockResolvedValue({} as never);
  prisma.user.updateMany.mockResolvedValue({ count: 1 });
  // The account read and the row writes run in interactive transactions; here they run on the same mock.
  prisma.$transaction.mockImplementation(runTransactionOnMock as never);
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
  mocks.enqueueTwoFactorSessionRevocationJob.mockResolvedValue({ id: "job" });
  mocks.jobsQueueingEnabled.mockReturnValue(true);
  mocks.sendTwoFactorChangedEmail.mockResolvedValue(true);
  mocks.releaseLock.mockResolvedValue(undefined);
  mocks.acquireLock.mockResolvedValue({ status: "acquired", release: mocks.releaseLock });
  mocks.takeRemovalProof.mockResolvedValue(false);
  mocks.keepRemovalProof.mockResolvedValue(undefined);
});

import { APIError } from "better-auth/api";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import {
  INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE,
  PASSWORD_COMPROMISED_ERROR_CODE,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { EMAILED_TOKEN_MAX, PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { SAME_ORIGIN_HEADERS, readJson } from "@/app/api/v3/lib/test-utils";
import { recordPostCommit } from "@/modules/auth/lib/post-commit-outcome";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  resetPassword: vi.fn(),
  applyIPRateLimit: vi.fn(),
  applyRateLimit: vi.fn(),
  isPasswordCompromisedError: vi.fn(),
  retrySessionCacheCleanup: vi.fn(),
  constants: { PASSWORD_RESET_DISABLED: false },
}));

vi.mock("@/modules/auth/lib/auth", () => ({ auth: { api: { resetPassword: mocks.resetPassword } } }));
vi.mock("@/modules/auth/lib/better-auth-hibp", () => ({
  isPasswordCompromisedError: mocks.isPasswordCompromisedError,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyIPRateLimit: mocks.applyIPRateLimit,
  applyRateLimit: mocks.applyRateLimit,
}));
vi.mock("next/headers", () => ({ headers: vi.fn(() => Promise.resolve(new Headers())) }));
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  retrySessionCacheCleanup: mocks.retrySessionCacheCleanup,
}));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get PASSWORD_RESET_DISABLED() {
    return mocks.constants.PASSWORD_RESET_DISABLED;
  },
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const BODY = { token: "opaque-reset-token", password: "Password123" };

const reset = (body: unknown = BODY, headers: Record<string, string> = SAME_ORIGIN_HEADERS) =>
  POST(
    new NextRequest("http://localhost/api/internal/password-resets", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    {}
  );

const reasonOf = async (response: Response) => (await readJson(response)).details?.reason;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.constants.PASSWORD_RESET_DISABLED = false;
  mocks.applyIPRateLimit.mockResolvedValue({ allowed: true });
  mocks.resetPassword.mockResolvedValue({ status: true });
  mocks.isPasswordCompromisedError.mockReturnValue(false);
});

describe("POST /api/internal/password-resets", () => {
  test("resets the password through Better Auth, answering 204, without a session", async () => {
    const response = await reset();

    expect(response.status).toBe(204);
    expect(mocks.resetPassword).toHaveBeenCalledWith(
      expect.objectContaining({ body: { token: BODY.token, newPassword: BODY.password } })
    );
  });

  test("spends the client IP's reset budget before calling Better Auth, and stops at 429", async () => {
    mocks.applyIPRateLimit.mockRejectedValue(
      new TooManyRequestsError("Maximum number of requests reached.", 60)
    );

    const response = await reset();

    expect(mocks.applyIPRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.resetPassword);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  test("answers 403 when password reset is disabled, before spending any budget", async () => {
    mocks.constants.PASSWORD_RESET_DISABLED = true;

    expect((await reset()).status).toBe(403);
    expect(mocks.applyIPRateLimit).not.toHaveBeenCalled();
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  test("names an invalid, expired or used token with the code the form translates", async () => {
    mocks.resetPassword.mockRejectedValue(new APIError("BAD_REQUEST", { message: "invalid token" }));

    const response = await reset();

    expect(response.status).toBe(422);
    expect(await reasonOf(response)).toBe(INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE);
  });

  test("names a breached password as such, not as an invalid link", async () => {
    mocks.resetPassword.mockRejectedValue(new APIError("BAD_REQUEST", { message: "compromised" }));
    mocks.isPasswordCompromisedError.mockReturnValue(true);

    const response = await reset();

    expect(response.status).toBe(422);
    expect(await reasonOf(response)).toBe(PASSWORD_COMPROMISED_ERROR_CODE);
  });

  test("calls a credential-row collision an invalid link, not a server error (ENG-3258)", async () => {
    mocks.resetPassword.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "7",
      })
    );

    const response = await reset();

    expect(response.status).toBe(422);
    expect(await reasonOf(response)).toBe(INVALID_PASSWORD_RESET_TOKEN_ERROR_CODE);
  });

  describe("when the reset committed but Better Auth's session-cache cleanup then failed", () => {
    beforeEach(() => {
      mocks.resetPassword.mockImplementation(() => {
        recordPostCommit({ kind: "password-reset", userId: "user_1" });
        return Promise.reject(new Error("Socket closed unexpectedly"));
      });
    });

    test("answers 204 when a retry of the cleanup works", async () => {
      mocks.retrySessionCacheCleanup.mockResolvedValue(true);

      const response = await reset();

      expect(response.status).toBe(204);
      expect(mocks.retrySessionCacheCleanup).toHaveBeenCalledWith("user_1");
    });

    test("says the password changed but other devices may still be signed in, instead of a 500", async () => {
      mocks.retrySessionCacheCleanup.mockResolvedValue(false);

      const response = await reset();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { otherSessionsSignedOut: false } });
    });
  });

  test("lets an unexpected failure through as a 500", async () => {
    mocks.resetPassword.mockRejectedValue(new Error("db down"));

    expect((await reset()).status).toBe(500);
  });

  test.each([
    ["no token", { password: BODY.password }],
    ["a password too short", { token: "t", password: "short" }],
    ["an unknown field", { ...BODY, userId: "someone" }],
    [`a token over ${EMAILED_TOKEN_MAX} characters`, { ...BODY, token: "t".repeat(EMAILED_TOKEN_MAX + 1) }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await reset(body)).status).toBe(400);
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  test(`passes a token of exactly ${EMAILED_TOKEN_MAX} characters on to Better Auth`, async () => {
    const token = "t".repeat(EMAILED_TOKEN_MAX);
    expect((await reset({ ...BODY, token })).status).toBe(204);
    expect(mocks.resetPassword).toHaveBeenCalledWith(
      expect.objectContaining({ body: { token, newPassword: BODY.password } })
    );
  });

  test(`refuses a body over ${PRE_LOGIN_BODY_LIMIT_BYTES} bytes with 413`, async () => {
    expect((await reset({ ...BODY, token: "t".repeat(PRE_LOGIN_BODY_LIMIT_BYTES) })).status).toBe(413);
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF), though there is no session to ride", async () => {
    expect((await reset(BODY, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });
});

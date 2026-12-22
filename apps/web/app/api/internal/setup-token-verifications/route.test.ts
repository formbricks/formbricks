import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { SETUP_TOKEN_INVALID_ERROR_CODE, TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { getIsFreshInstance } from "@/lib/instance/service";
import {
  SETUP_PROOF_COOKIE_NAME,
  SETUP_PROOF_COOKIE_OPTIONS,
  isSetupAuthorized,
} from "@/modules/auth/lib/setup-authorization";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST } from "./route";

const { TOKEN } = vi.hoisted(() => ({ TOKEN: "0123456789abcdef-setup-token" }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  WEBAPP_URL: "http://localhost:3000",
  ENCRYPTION_KEY: "0".repeat(64),
  AUTH_SECRET: "test-auth-secret",
  SETUP_TOKEN: TOKEN,
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn(() => Promise.resolve(new Headers())) }));
vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("@/lib/instance/service", () => ({ getIsFreshInstance: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyIPRateLimit: vi.fn(), applyRateLimit: vi.fn() }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));

const setCookie = vi.fn();
const verify = (body: unknown, headers: Record<string, string> = SAME_ORIGIN_HEADERS) =>
  POST(
    new NextRequest("http://localhost/api/internal/setup-token-verifications", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    {}
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cookies).mockResolvedValue({ set: setCookie } as never);
  vi.mocked(applyIPRateLimit).mockResolvedValue({ allowed: true });
  vi.mocked(getIsFreshInstance).mockResolvedValue(true);
});

describe("POST /api/internal/setup-token-verifications", () => {
  test("answers the right token with a proof cookie the gate accepts, and no body", async () => {
    const response = await verify({ token: TOKEN });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(setCookie).toHaveBeenCalledWith(
      SETUP_PROOF_COOKIE_NAME,
      expect.any(String),
      SETUP_PROOF_COOKIE_OPTIONS
    );
    await expect(isSetupAuthorized({ setupProof: setCookie.mock.calls[0][1] })).resolves.toBe(true);
    expect(applyIPRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.setupToken);
  });

  test("refuses a wrong token without a cookie, and logs the attempt without the token", async () => {
    const response = await verify({ token: "not-the-token" });

    expect(response.status).toBe(422);
    expect((await response.json()).details.reason).toBe(SETUP_TOKEN_INVALID_ERROR_CODE);
    expect(setCookie).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { layer: "setup-token-route", reason: SETUP_TOKEN_INVALID_ERROR_CODE },
      "Refused a setup token"
    );
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("not-the-token");
  });

  test("answers an instance that is already set up exactly like a wrong token", async () => {
    const wrong = await (await verify({ token: "not-the-token" })).json();
    vi.mocked(getIsFreshInstance).mockResolvedValue(false);

    const response = await verify({ token: TOKEN });

    expect(response.status).toBe(422);
    expect({ ...(await response.json()), requestId: "" }).toEqual({ ...wrong, requestId: "" });
    expect(setCookie).not.toHaveBeenCalled();
  });

  test("checks nothing once the client's attempts are used up", async () => {
    vi.mocked(applyIPRateLimit).mockRejectedValue(new TooManyRequestsError("Too many requests", 60));

    expect((await verify({ token: TOKEN })).status).toBe(429);
    expect(getIsFreshInstance).not.toHaveBeenCalled();
    expect(setCookie).not.toHaveBeenCalled();
  });

  test.each([{}, { token: "" }, { token: "x".repeat(513) }, { token: TOKEN, email: "a@b.com" }])(
    "refuses the malformed body %#",
    async (body) => {
      expect((await verify(body)).status).toBe(400);
      expect(setCookie).not.toHaveBeenCalled();
    }
  );

  test("refuses a request from another site", async () => {
    const response = await verify({ token: TOKEN }, { "Sec-Fetch-Site": "cross-site" });
    expect(response.status).toBe(403);
    expect(setCookie).not.toHaveBeenCalled();
  });
});

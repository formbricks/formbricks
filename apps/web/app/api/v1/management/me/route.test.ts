import { headers } from "next/headers";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { hashSha256 } from "@/lib/crypto";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET } from "./route";

const constants = vi.hoisted(() => ({ ENVOY_RATE_LIMITING_ENABLED: true }));

vi.mock("@/lib/constants", () => ({
  ENCRYPTION_KEY: "mock-encryption-key",
  IS_PRODUCTION: false,
  SENTRY_DSN: undefined,
  get ENVOY_RATE_LIMITING_ENABLED() {
    return constants.ENVOY_RATE_LIMITING_ENABLED;
  },
}));
vi.mock("@/app/lib/api/api-error-reporter", () => ({ reportApiError: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@formbricks/database", () => ({
  prisma: { apiKey: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() } },
}));
vi.mock("@/app/api/v1/management/me/lib/utils", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/lib/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crypto")>();
  return { ...actual, verifySecret: vi.fn(actual.verifySecret) };
});

const SECRET = "a-32-byte-random-secret-value-xx";

const workspace = {
  id: "ws1",
  organizationId: "org1",
  legacyEnvironmentId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  name: "WS",
  appSetupCompleted: true,
};

const keyRow = (lookupHash: string | null) => ({
  id: "key1",
  organizationId: "org1",
  lastUsedAt: new Date(),
  lookupHash,
  apiKeyWorkspaces: [{ permission: "read", workspace }],
});

const sendKey = (key: string) =>
  vi.mocked(headers).mockResolvedValue({ get: (n: string) => (n === "x-api-key" ? key : null) } as never);

// The route reads the key through `headers()`; Envoy, and the app's mirror of it, read the request's own header.
const meRequest = () =>
  new NextRequest("http://localhost/api/v1/management/me", {
    method: "GET",
    headers: { "x-api-key": "fbk_test" },
  });

describe("GET /api/v1/management/me with a v2 (fbk_) API key", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    constants.ENVOY_RATE_LIMITING_ENABLED = true;
  });

  test("an unknown key is rejected with 401 and never runs bcrypt (security review #13)", async () => {
    const { verifySecret } = await import("@/lib/crypto");
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(null);
    sendKey(`fbk_${SECRET}`);

    const res = await GET(meRequest());

    expect(res.status).toBe(401);
    expect(prisma.apiKey.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { lookupHash: hashSha256(SECRET) } })
    );
    expect(verifySecret).not.toHaveBeenCalled();
  });

  test("a key whose row is found by its lookup hash authenticates without bcrypt", async () => {
    const { verifySecret } = await import("@/lib/crypto");
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(keyRow(hashSha256(SECRET)) as never);
    sendKey(`fbk_${SECRET}`);

    const res = await GET(meRequest());

    expect(res.status).toBe(200);
    expect((await res.json()).workspace.id).toBe("ws1");
    expect(verifySecret).not.toHaveBeenCalled();
  });

  test("a row whose stored lookup hash does not match the presented secret is rejected", async () => {
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(keyRow("f".repeat(64)) as never);
    sendKey(`fbk_${SECRET}`);

    expect((await GET(meRequest())).status).toBe(401);
  });
});

describe("GET /api/v1/management/me API-key rate limiting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue(keyRow(hashSha256(SECRET)) as never);
    sendKey(`fbk_${SECRET}`);
  });

  test("applies the app's v1 limit per API key when Envoy rate limiting is off", async () => {
    constants.ENVOY_RATE_LIMITING_ENABLED = false;

    const res = await GET(meRequest());

    expect(res.status).toBe(200);
    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v1, "key1");
  });

  test("returns the v1 429 body once the key is over the limit and Envoy rate limiting is off", async () => {
    constants.ENVOY_RATE_LIMITING_ENABLED = false;
    vi.mocked(applyRateLimit).mockRejectedValueOnce(
      new TooManyRequestsError("Maximum number of requests reached. Please try again later.")
    );

    const res = await GET(meRequest());

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      code: "too_many_requests",
      message: "Maximum number of requests reached. Please try again later.",
      details: {},
    });
  });

  test("returns a generic server error without reporting the rate limiter's raw error", async () => {
    constants.ENVOY_RATE_LIMITING_ENABLED = false;
    const redisError = new Error("Rate limiter failed with private connection details");
    vi.mocked(applyRateLimit).mockRejectedValueOnce(redisError);

    expect((await GET(meRequest())).status).toBe(500);
    expect(reportApiError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 500, error: expect.objectContaining({ errName: "Error" }) })
    );
    expect(JSON.stringify(vi.mocked(reportApiError).mock.calls)).not.toContain(redisError.message);
  });

  test("preserves HEAD behavior when Next routes it through GET", async () => {
    constants.ENVOY_RATE_LIMITING_ENABLED = true;
    const request = new NextRequest("http://localhost/api/v1/management/me", { method: "HEAD" });

    expect((await GET(request)).status).toBe(200);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("leaves API-key rate limiting to Envoy when Envoy rate limiting is on", async () => {
    constants.ENVOY_RATE_LIMITING_ENABLED = true;

    const res = await GET(meRequest());

    expect(res.status).toBe(200);
    expect(applyRateLimit).not.toHaveBeenCalled();
  });
});

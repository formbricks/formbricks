import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET, POST } from "./route";

/**
 * The route's configuration: both auth modes, the validated query and body passed through, and the audit
 * of a create. The rules live in `lib/operations.ts` and are tested there.
 */
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  getSession: vi.fn(),
  authenticateRequest: vi.fn(),
}));

vi.mock("./lib/operations", () => ({ listV3BrandKits: mocks.list, createV3BrandKit: mocks.create }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: mocks.authenticateRequest }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({ action, targetType })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const ORG_ID = "clorg00000000000000000001";
const url = "http://localhost/api/v3/brand-kits";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
  mocks.list.mockResolvedValue(Response.json({ data: [] }));
  mocks.create.mockResolvedValue(Response.json({ data: {} }, { status: 201 }));
});

describe("GET /api/v3/brand-kits", () => {
  test("passes the organization, the page size and the cursor to the list", async () => {
    const response = await GET(
      new NextRequest(`${url}?organizationId=${ORG_ID}&limit=5&cursor=QUVH`, {
        headers: SAME_ORIGIN_HEADERS,
      }),
      {}
    );

    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG_ID, limit: 5, cursor: "QUVH" })
    );
  });

  test("an API key can list, not only a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    mocks.authenticateRequest.mockResolvedValue({ apiKeyId: "key_1", organizationId: ORG_ID });

    const response = await GET(
      new NextRequest(`${url}?organizationId=${ORG_ID}`, { headers: { "x-api-key": "fbk_test" } }),
      {}
    );

    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ authentication: expect.objectContaining({ apiKeyId: "key_1" }) })
    );
  });

  test("a malformed organization id is a 400 before the list runs", async () => {
    const response = await GET(
      new NextRequest(`${url}?organizationId=Not-A-Cuid`, { headers: SAME_ORIGIN_HEADERS }),
      {}
    );

    expect(response.status).toBe(400);
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe("POST /api/v3/brand-kits", () => {
  test("creates with the validated body and an audit log", async () => {
    const response = await POST(
      new NextRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
        body: JSON.stringify({ organizationId: ORG_ID, name: "AEG" }),
      }),
      {}
    );

    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { organizationId: ORG_ID, name: "AEG" },
        auditLog: expect.objectContaining({ action: "created", targetType: "brandKit" }),
      })
    );
  });
});

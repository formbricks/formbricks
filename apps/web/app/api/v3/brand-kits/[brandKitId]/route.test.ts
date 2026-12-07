import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { DELETE, GET, PATCH } from "./route";

/**
 * The route's configuration: the validated kit id and body passed through, and the audit of a change. The
 * rules live in `../lib/operations.ts` and are tested there.
 */
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("../lib/operations", () => ({
  getV3BrandKit: mocks.get,
  patchV3BrandKit: mocks.patch,
  deleteV3BrandKit: mocks.remove,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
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

const KIT_ID = "clkit00000000000000000001";
const url = (id = KIT_ID) => `http://localhost/api/v3/brand-kits/${id}`;
const ctx = (id = KIT_ID) => ({ params: Promise.resolve({ brandKitId: id }) }) as never;
const request = (method: string, body?: unknown) =>
  new NextRequest(url(), {
    method,
    headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
  mocks.get.mockResolvedValue(Response.json({ data: {} }));
  mocks.patch.mockResolvedValue(Response.json({ data: {} }));
  mocks.remove.mockResolvedValue(new Response(null, { status: 204 }));
});

describe("/api/v3/brand-kits/{brandKitId}", () => {
  test("GET reads the kit by its validated id", async () => {
    expect((await GET(request("GET"), ctx())).status).toBe(200);
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ brandKitId: KIT_ID }));
  });

  test("a malformed kit id is a 400 before anything runs", async () => {
    const response = await GET(
      new NextRequest(url("Not-A-Cuid"), { headers: SAME_ORIGIN_HEADERS }),
      ctx("Not-A-Cuid")
    );

    expect(response.status).toBe(400);
    expect(mocks.get).not.toHaveBeenCalled();
  });

  test("PATCH saves the validated body with an audit log", async () => {
    expect((await PATCH(request("PATCH", { name: "AEG" }), ctx())).status).toBe(200);
    expect(mocks.patch).toHaveBeenCalledWith(
      expect.objectContaining({
        brandKitId: KIT_ID,
        body: expect.objectContaining({ name: "AEG" }),
        auditLog: expect.objectContaining({ action: "updated", targetType: "brandKit" }),
      })
    );
  });

  test("DELETE deletes the kit with an audit log", async () => {
    expect((await DELETE(request("DELETE"), ctx())).status).toBe(204);
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.objectContaining({
        brandKitId: KIT_ID,
        auditLog: expect.objectContaining({ action: "deleted", targetType: "brandKit" }),
      })
    );
  });
});

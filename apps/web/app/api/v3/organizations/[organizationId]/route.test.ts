import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET, PATCH } from "./route";

/**
 * The route's configuration: the validated organization id and body passed through, and the audit of a
 * change. The rules live in `lib/organization-resource.ts` and are tested there.
 */
const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), getSession: vi.fn() }));

vi.mock("./lib/organization-resource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/organization-resource")>()),
  getV3Organization: mocks.get,
  patchV3Organization: mocks.patch,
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

const ORG_ID = "clorg00000000000000000001";
const KIT_ID = "clkit00000000000000000001";
const url = (id = ORG_ID) => `http://localhost/api/v3/organizations/${id}`;
const ctx = (id = ORG_ID) => ({ params: Promise.resolve({ organizationId: id }) }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
  mocks.get.mockResolvedValue(Response.json({ data: {} }));
  mocks.patch.mockResolvedValue(Response.json({ data: {} }));
});

describe("/api/v3/organizations/{organizationId}", () => {
  test("GET reads the organization by its validated id", async () => {
    expect((await GET(new NextRequest(url(), { headers: SAME_ORIGIN_HEADERS }), ctx())).status).toBe(200);
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_ID }));
  });

  test("a malformed organization id is a 400 before anything runs", async () => {
    const response = await GET(
      new NextRequest(url("Not-A-Cuid"), { headers: SAME_ORIGIN_HEADERS }),
      ctx("Not-A-Cuid")
    );

    expect(response.status).toBe(400);
    expect(mocks.get).not.toHaveBeenCalled();
  });

  test("PATCH sets the Organization default kit with an audit log, and refuses other fields", async () => {
    const patch = (body: unknown) =>
      PATCH(
        new NextRequest(url(), {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
          body: JSON.stringify(body),
        }),
        ctx()
      );

    expect((await patch({ defaultBrandKitId: KIT_ID })).status).toBe(200);
    expect(mocks.patch).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        body: { defaultBrandKitId: KIT_ID },
        auditLog: expect.objectContaining({ action: "updated", targetType: "organization" }),
      })
    );

    expect((await patch({ defaultBrandKitId: KIT_ID, name: "Renamed" })).status).toBe(400);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
  });
});

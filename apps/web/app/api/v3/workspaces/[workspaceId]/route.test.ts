import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET, PATCH } from "./route";

/**
 * The route's configuration: the validated workspace id and body passed through, and the audit of a
 * change. The rules live in `../lib/workspace-resource.ts` and are tested there.
 */
const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), getSession: vi.fn() }));

vi.mock("../lib/workspace-resource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/workspace-resource")>()),
  getV3Workspace: mocks.get,
  patchV3Workspace: mocks.patch,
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

const WORKSPACE_ID = "clwsp00000000000000000001";
const KIT_ID = "clkit00000000000000000001";
const url = (id = WORKSPACE_ID) => `http://localhost/api/v3/workspaces/${id}`;
const ctx = (id = WORKSPACE_ID) => ({ params: Promise.resolve({ workspaceId: id }) }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user_1" } });
  mocks.get.mockResolvedValue(Response.json({ data: {} }));
  mocks.patch.mockResolvedValue(Response.json({ data: {} }));
});

describe("/api/v3/workspaces/{workspaceId}", () => {
  test("GET reads the workspace by its validated id", async () => {
    expect((await GET(new NextRequest(url(), { headers: SAME_ORIGIN_HEADERS }), ctx())).status).toBe(200);
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }));
  });

  test("a malformed workspace id is a 400 before anything runs", async () => {
    const response = await GET(
      new NextRequest(url("Not-A-Cuid"), { headers: SAME_ORIGIN_HEADERS }),
      ctx("Not-A-Cuid")
    );

    expect(response.status).toBe(400);
    expect(mocks.get).not.toHaveBeenCalled();
  });

  test("PATCH sets the Workspace default kit with an audit log, and refuses other fields", async () => {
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
        workspaceId: WORKSPACE_ID,
        body: { defaultBrandKitId: KIT_ID },
        auditLog: expect.objectContaining({ action: "updated", targetType: "workspace" }),
      })
    );

    expect((await patch({ defaultBrandKitId: KIT_ID, name: "Renamed" })).status).toBe(400);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
  });
});

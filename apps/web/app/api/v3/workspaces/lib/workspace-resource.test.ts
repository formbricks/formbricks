import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { DefaultBrandKitOwnerChangedError } from "@/modules/brand-kits/lib/kit-errors";
import { setWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/service";
import { getV3Workspace, patchV3Workspace } from "./workspace-resource";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findUnique: vi.fn() } } }));
vi.mock("@/app/api/v3/lib/auth", () => ({
  requireV3WorkspaceAccess: vi.fn(),
  getV3AuthorizationActor: vi.fn(() => ({ type: "apiKey", id: "clkey00000000000000000001" })),
}));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ assertCanUseBrandKit: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/service", () => ({ setWorkspaceDefaultBrandKit: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const workspaceId = "clwsp00000000000000000001";
const organizationId = "clorg00000000000000000001";
const brandKitId = "clkit00000000000000000002";
const base = {
  authentication: {} as TV3Authentication,
  workspaceId,
  requestId: "req_1",
  instance: "/api/v3/workspaces/x",
};
const UPDATED_AT = new Date("2026-12-01T10:00:00.000Z");
const row = {
  id: workspaceId,
  name: "Germany",
  organizationId,
  defaultBrandKitId: "clkit00000000000000000001",
  updatedAt: UPDATED_AT,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireV3WorkspaceAccess).mockResolvedValue({ workspaceId, organizationId });
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue(row as never);
});

describe("workspace resource", () => {
  test("reads the workspace with its Workspace default kit, for anyone who can read it", async () => {
    const response = await getV3Workspace(base);

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      ...row,
      updatedAt: UPDATED_AT.toISOString(),
    });
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      base.authentication,
      workspaceId,
      "read",
      "req_1",
      base.instance
    );
  });

  test("setting the default kit needs Manage access to the workspace", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await patchV3Workspace({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      base.authentication,
      workspaceId,
      "manage",
      "req_1",
      base.instance
    );
    expect(setWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("sets a kit available in the workspace as its default and audits the change", async () => {
    vi.mocked(setWorkspaceDefaultBrandKit).mockResolvedValue({
      organizationId,
      previousBrandKitId: row.defaultBrandKitId,
    });
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      ...row,
      defaultBrandKitId: brandKitId,
    } as never);
    const auditLog = {} as TV3AuditLog;

    const response = await patchV3Workspace({ ...base, body: { defaultBrandKitId: brandKitId }, auditLog });

    expect(response.status).toBe(200);
    expect(assertCanUseBrandKit).toHaveBeenCalledWith({
      actor: { type: "apiKey", id: "clkey00000000000000000001" },
      brandKitId,
      workspaceId,
    });
    // No precondition: the write applies to the workspace as stored.
    expect(setWorkspaceDefaultBrandKit).toHaveBeenCalledWith(workspaceId, brandKitId, undefined);
    expect(((await response.json()) as { data: { defaultBrandKitId: string } }).data.defaultBrandKitId).toBe(
      brandKitId
    );
    expect(auditLog).toMatchObject({
      organizationId,
      targetId: workspaceId,
      oldObject: { defaultBrandKitId: row.defaultBrandKitId },
      newObject: { defaultBrandKitId: brandKitId },
    });
  });

  // ENG-7661: a kit answers 403/404 as other resources do, like the v3 kit operations.
  test.each([
    [
      "not available in the workspace answers 403",
      new AuthorizationError("Brand kit is not available in this workspace"),
      403,
    ],
    [
      "of another organization or unknown answers 404",
      new ResourceNotFoundError("BrandKit", brandKitId),
      404,
    ],
  ])("a kit %s", async (_case, error, status) => {
    vi.mocked(assertCanUseBrandKit).mockRejectedValue(error);

    const response = await patchV3Workspace({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(status);
    expect(setWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("passes the caller's expectedUpdatedAt to the write, which holds it", async () => {
    vi.mocked(setWorkspaceDefaultBrandKit).mockResolvedValue({
      organizationId,
      previousBrandKitId: row.defaultBrandKitId,
    });

    const response = await patchV3Workspace({
      ...base,
      body: { defaultBrandKitId: brandKitId, expectedUpdatedAt: UPDATED_AT.toISOString() },
    });

    expect(response.status).toBe(200);
    expect(setWorkspaceDefaultBrandKit).toHaveBeenCalledWith(workspaceId, brandKitId, UPDATED_AT);
  });

  test("a workspace changed since the caller's read answers 409 with both timestamps", async () => {
    const later = new Date("2026-12-01T11:00:00.000Z");
    vi.mocked(setWorkspaceDefaultBrandKit).mockRejectedValue(
      new DefaultBrandKitOwnerChangedError("workspace", UPDATED_AT, later)
    );

    const response = await patchV3Workspace({
      ...base,
      body: { defaultBrandKitId: brandKitId, expectedUpdatedAt: UPDATED_AT.toISOString() },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: UPDATED_AT.toISOString(), currentUpdatedAt: later.toISOString() },
    });
  });
});

describe("unexpected errors", () => {
  test("a failed read answers 500", async () => {
    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(new Error("connection lost"));

    expect((await getV3Workspace(base)).status).toBe(500);
  });

  test("a failed write that is neither a kit nor a precondition problem answers 500", async () => {
    vi.mocked(setWorkspaceDefaultBrandKit).mockRejectedValue(new Error("connection lost"));

    const response = await patchV3Workspace({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(500);
  });
});

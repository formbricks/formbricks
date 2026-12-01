import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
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
const row = {
  id: workspaceId,
  name: "Germany",
  organizationId,
  defaultBrandKitId: "clkit00000000000000000001",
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
    expect(((await response.json()) as { data: unknown }).data).toEqual(row);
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
    expect(setWorkspaceDefaultBrandKit).toHaveBeenCalledWith(workspaceId, brandKitId);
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

  test.each([
    [
      "not available in the workspace",
      new AuthorizationError("Brand kit is not available in this workspace"),
    ],
    ["of another organization or unknown", new ResourceNotFoundError("BrandKit", brandKitId)],
  ])("a kit %s answers 422 naming defaultBrandKitId", async (_case, error) => {
    vi.mocked(assertCanUseBrandKit).mockRejectedValue(error);

    const response = await patchV3Workspace({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string; code: string }[] };
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "defaultBrandKitId", code: "invalid_reference" }),
    ]);
    expect(setWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });
});

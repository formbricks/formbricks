import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { recordMcpReachConfirmed, recordMcpReachDenied } from "@/lib/authorization/context";
import { resolveBrandKitMcpReach } from "@/modules/brand-kits/lib/authorization";
import { getBrandKitOrganizationId } from "@/modules/brand-kits/lib/kits";
import { requireV3BrandKitAccess, requireV3BrandKitsAccess } from "./access";

vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/authorization/context", () => ({
  recordMcpReachConfirmed: vi.fn(),
  recordMcpReachDenied: vi.fn(),
}));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ resolveBrandKitMcpReach: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/kits", () => ({ getBrandKitOrganizationId: vi.fn() }));

const ORG_ID = "clorg000000000000000000001";
const KIT_ID = "clkit000000000000000000001";
const WORKSPACE_ID = "clwsp000000000000000000001";
const USER_ID = "clusr000000000000000000001";

const user = { user: { id: USER_ID }, expires: "2099-01-01T00:00:00.000Z" } as unknown as TV3Authentication;
const base = { authentication: user, requestId: "req", instance: "/api/mcp" };

/** A grant limited to one workspace, reaching a kit selected for it (which other workspaces may share). */
const workspaceLimitedReach = {
  canManage: true,
  workspaceIds: new Set([WORKSPACE_ID]),
  brandKitIds: new Set([KIT_ID]),
};

describe("brand kit access under an MCP grant limited to selected workspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBrandKitOrganizationId).mockResolvedValue(ORG_ID);
    vi.mocked(resolveBrandKitMcpReach).mockResolvedValue(workspaceLimitedReach);
    vi.mocked(can).mockResolvedValue(true);
  });

  test("reads a kit its workspaces reach", async () => {
    const access = await requireV3BrandKitAccess({ ...base, brandKitId: KIT_ID, level: "read" });

    expect(access).toMatchObject({ organizationId: ORG_ID, mcpReach: workspaceLimitedReach });
    expect(recordMcpReachConfirmed).toHaveBeenCalled();
  });

  test("changes no kit, even one selected for a workspace it reaches, without asking can()", async () => {
    const access = await requireV3BrandKitAccess({ ...base, brandKitId: KIT_ID, level: "write" });

    expect(access).toBeInstanceOf(Response);
    expect((access as Response).status).toBe(403);
    expect(recordMcpReachDenied).toHaveBeenCalled();
    expect(can).not.toHaveBeenCalled();
  });

  test("creates no kit in the organization", async () => {
    const access = await requireV3BrandKitsAccess({ ...base, organizationId: ORG_ID, level: "write" });

    expect((access as Response).status).toBe(403);
    expect(recordMcpReachDenied).toHaveBeenCalled();
    expect(can).not.toHaveBeenCalled();
  });

  test("a grant that reaches the organization is decided by can(), for writes too", async () => {
    vi.mocked(resolveBrandKitMcpReach).mockResolvedValue(null);

    const access = await requireV3BrandKitAccess({ ...base, brandKitId: KIT_ID, level: "write" });

    expect(access).toMatchObject({ organizationId: ORG_ID, principal: USER_ID });
    expect(access).not.toHaveProperty("mcpReach");
    expect(can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });
  });
});

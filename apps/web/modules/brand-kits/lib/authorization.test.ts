import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { assertCan, can } from "@/lib/authorization";
import { getMcpGrantForActor } from "@/lib/authorization/context";
import { isMcpReachMissingFromSchema } from "@/lib/authorization/mcp-reach";
import { reconcileBrandKitRelationships } from "@/lib/authzed/brand-kit";
import { assertAuthzedProjectionFreshness } from "@/lib/authzed/outbox-freshness";
import {
  assertCanManageBrandKit,
  assertCanSetWorkspaceDefaultBrandKit,
  assertCanUseBrandKit,
  canManageBrandKits,
  listUsableBrandKits,
  projectBrandKitsAfterCommit,
  resolveBrandKitMcpReach,
} from "./authorization";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    brandKit: { findUnique: vi.fn(), findMany: vi.fn() },
    workspace: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("@/lib/authorization", () => ({ assertCan: vi.fn(), can: vi.fn() }));

vi.mock("@/lib/authorization/context", () => ({
  getMcpGrantForActor: vi.fn(),
  recordAuthorizationCheckIssued: vi.fn(),
}));

vi.mock("@/lib/authorization/mcp-reach", () => ({
  isMcpReachMissingFromSchema: vi.fn(),
  toMcpGrantSubject: (grantId: string) => ({ objectId: grantId, objectType: "mcp_grant" }),
}));

class NormalizedError extends Error {
  constructor(
    readonly cause: unknown,
    readonly operation: string
  ) {
    super(`normalized ${operation}`);
  }
}

vi.mock("@/lib/authorization/operational-error", () => ({
  normalizeAuthorizationOperationalError: (error: unknown, operation: string) =>
    new NormalizedError(error, operation),
}));

vi.mock("@/lib/authzed/brand-kit", () => ({ reconcileBrandKitRelationships: vi.fn() }));

const authzed = vi.hoisted(() => ({ checkPermissionBatch: vi.fn(), lookupResources: vi.fn() }));
vi.mock("@/lib/authzed/client", () => ({ getAuthzedClient: () => authzed }));

vi.mock("@/lib/authzed/outbox-freshness", () => ({ assertAuthzedProjectionFreshness: vi.fn() }));

vi.mock("@/lib/authzed/projection-boundary", () => ({
  runPostCommitProjection: async (_operation: string, projection: () => Promise<unknown>) => {
    await projection();
  },
}));

vi.mock("@/lib/authzed/relationship-map", () => ({ MCP_REACH_PERMISSION: "mcp_reach" }));

const ORG_ID = "clorg11111111111111111111";
const OTHER_ORG_ID = "clorg22222222222222222222";
const KIT_ID = "clkit11111111111111111111";
const WORKSPACE_ID = "clws111111111111111111111";
const OTHER_WORKSPACE_ID = "clws222222222222222222222";
const user = { type: "user", id: "cluser1111111111111111111" } as const;
const apiKey = { type: "apiKey", id: "clkey1111111111111111111" } as never;
const GRANT_ID = "clgrant111111111111111111";
const grant = { id: GRANT_ID, userId: user.id } as never;

/** `lookupResources` answers by subject (and resource type for grant lookups). */
const lookups = (answers: Record<string, string[]>) =>
  authzed.lookupResources.mockImplementation(
    ({ resourceType, subject }: { resourceType: string; subject: { objectId: string } }) =>
      Promise.resolve({
        resourceIds: answers[`${resourceType}:${subject.objectId}`] ?? [],
      })
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(assertAuthzedProjectionFreshness).mockResolvedValue(undefined);
  vi.mocked(assertCan).mockResolvedValue(undefined);
  vi.mocked(getMcpGrantForActor).mockReturnValue(null);
});

describe("assertCanManageBrandKit", () => {
  test("an unknown kit is not found", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue(null);

    await expect(assertCanManageBrandKit(user, KIT_ID)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  test("a known kit is decided by brandKit.manage", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({ id: KIT_ID } as never);
    vi.mocked(assertCan).mockRejectedValue(new AuthorizationError("no"));

    await expect(assertCanManageBrandKit(user, KIT_ID)).rejects.toBeInstanceOf(AuthorizationError);
    expect(assertCan).toHaveBeenCalledWith(user, "brandKit.manage", { type: "brandKit", id: KIT_ID });
  });
});

describe("canManageBrandKits", () => {
  test("an API key never manages kits", async () => {
    expect(await canManageBrandKits(apiKey, ORG_ID)).toBe(false);
    expect(can).not.toHaveBeenCalled();
  });

  test("a user manages kits when they manage the organization", async () => {
    vi.mocked(can).mockResolvedValue(true);

    expect(await canManageBrandKits(user, ORG_ID)).toBe(true);
    expect(can).toHaveBeenCalledWith(user, "organization.manage", { type: "organization", id: ORG_ID });
  });
});

describe("assertCanUseBrandKit", () => {
  const use = { actor: user, brandKitId: KIT_ID, workspaceId: WORKSPACE_ID };

  beforeEach(() => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({ organizationId: ORG_ID } as never);
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORG_ID } as never);
  });

  test("an unknown workspace is not found", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(assertCanUseBrandKit(use)).rejects.toMatchObject({ resourceType: "Workspace" });
  });

  test("an unknown kit, or one of another organization, is not found", async () => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValueOnce(null);
    await expect(assertCanUseBrandKit(use)).rejects.toMatchObject({ resourceType: "BrandKit" });

    vi.mocked(prisma.brandKit.findUnique).mockResolvedValueOnce({ organizationId: OTHER_ORG_ID } as never);
    await expect(assertCanUseBrandKit(use)).rejects.toMatchObject({ resourceType: "BrandKit" });
    expect(authzed.checkPermissionBatch).not.toHaveBeenCalled();
  });

  test("a reader of the workspace is refused before the kit's availability is asked", async () => {
    vi.mocked(assertCan).mockRejectedValue(new AuthorizationError("no"));

    await expect(assertCanUseBrandKit(use)).rejects.toBeInstanceOf(AuthorizationError);
    expect(authzed.checkPermissionBatch).not.toHaveBeenCalled();
  });

  test("a kit available in the workspace or in all workspaces may be used", async () => {
    authzed.checkPermissionBatch.mockResolvedValueOnce([true, false]);
    await expect(assertCanUseBrandKit(use)).resolves.toBeUndefined();

    authzed.checkPermissionBatch.mockResolvedValueOnce([false, true]);
    await expect(assertCanUseBrandKit(use)).resolves.toBeUndefined();
  });

  test("a kit available elsewhere is refused", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([false, false]);

    await expect(assertCanUseBrandKit(use)).rejects.toThrow("Brand kit is not available in this workspace");
  });

  test("a SpiceDB failure, or a stale projection, is an operational error", async () => {
    authzed.checkPermissionBatch.mockRejectedValueOnce(new Error("unavailable"));
    await expect(assertCanUseBrandKit(use)).rejects.toMatchObject({ operation: "authorization_check" });

    vi.mocked(assertAuthzedProjectionFreshness).mockRejectedValueOnce(new Error("stale"));
    await expect(assertCanUseBrandKit(use)).rejects.toBeInstanceOf(NormalizedError);
  });
});

describe("assertCanSetWorkspaceDefaultBrandKit", () => {
  const use = { actor: user, brandKitId: KIT_ID, workspaceId: WORKSPACE_ID };

  beforeEach(() => {
    vi.mocked(prisma.brandKit.findUnique).mockResolvedValue({ organizationId: ORG_ID } as never);
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORG_ID } as never);
    authzed.checkPermissionBatch.mockResolvedValue([true, false]);
  });

  test("needs use and workspace.manage", async () => {
    await expect(assertCanSetWorkspaceDefaultBrandKit(use)).resolves.toBeUndefined();

    vi.mocked(assertCan).mockImplementation((_actor, permission) => {
      if (permission === "workspace.manage") return Promise.reject(new AuthorizationError("no"));
      return Promise.resolve();
    });
    await expect(assertCanSetWorkspaceDefaultBrandKit(use)).rejects.toBeInstanceOf(AuthorizationError);
  });

  test("a kit the actor can't use is refused", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([false, false]);

    await expect(assertCanSetWorkspaceDefaultBrandKit(use)).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe("listUsableBrandKits", () => {
  const list = () => listUsableBrandKits({ actor: user, workspaceId: WORKSPACE_ID });

  beforeEach(() => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORG_ID } as never);
    vi.mocked(can).mockResolvedValue(true);
  });

  test("an unknown workspace is not found", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);

    await expect(list()).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  test("an actor who can't write in the workspace gets no kits", async () => {
    vi.mocked(can).mockResolvedValue(false);

    expect(await list()).toEqual([]);
    expect(authzed.lookupResources).not.toHaveBeenCalled();
  });

  test("no kit available there gives none, without reading PostgreSQL", async () => {
    lookups({});

    expect(await list()).toEqual([]);
    expect(prisma.brandKit.findMany).not.toHaveBeenCalled();
  });

  test("lists the organization's kits selected for the workspace or available everywhere", async () => {
    lookups({ [`brand_kit:${WORKSPACE_ID}`]: ["a", "b"], [`brand_kit:${ORG_ID}`]: ["b", "c"] });
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([{ id: "a", name: "A" }] as never);

    expect(await list()).toEqual([{ id: "a", name: "A" }]);
    expect(prisma.brandKit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["a", "b", "c"] }, organizationId: ORG_ID } })
    );
  });

  test("a SpiceDB failure is an operational list error", async () => {
    authzed.lookupResources.mockRejectedValue(new Error("unavailable"));

    await expect(list()).rejects.toMatchObject({ operation: "authorization_list" });
  });
});

describe("projectBrandKitsAfterCommit", () => {
  test("reconciles the written kits", async () => {
    vi.mocked(reconcileBrandKitRelationships).mockResolvedValue(undefined as never);

    await projectBrandKitsAfterCommit([KIT_ID]);

    expect(reconcileBrandKitRelationships).toHaveBeenCalledWith({ brandKitIds: [KIT_ID] });
  });
});

describe("resolveBrandKitMcpReach", () => {
  beforeEach(() => {
    vi.mocked(getMcpGrantForActor).mockReturnValue(grant);
    vi.mocked(isMcpReachMissingFromSchema).mockReturnValue(false);
  });

  test("a caller without an MCP grant is left to can()", async () => {
    vi.mocked(getMcpGrantForActor).mockReturnValue(null);

    expect(await resolveBrandKitMcpReach(user, ORG_ID)).toBeNull();
  });

  test("a grant that reaches the organization is left to can()", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([false, true]);
    lookups({});

    expect(await resolveBrandKitMcpReach(user, ORG_ID)).toBeNull();
  });

  test("a grant reaching no workspace of the organization reaches no kit", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([true, false]);
    lookups({ [`workspace:${GRANT_ID}`]: [OTHER_WORKSPACE_ID] });
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([]);

    expect(await resolveBrandKitMcpReach(user, ORG_ID)).toEqual({
      canManage: true,
      workspaceIds: new Set(),
      brandKitIds: new Set(),
    });
  });

  test("a grant reaching a workspace reaches its selected kits and the all-workspaces kits", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([false, false]);
    lookups({
      [`workspace:${GRANT_ID}`]: [WORKSPACE_ID, OTHER_WORKSPACE_ID],
      [`brand_kit:${GRANT_ID}`]: ["selected"],
      [`brand_kit:${ORG_ID}`]: ["everywhere"],
    });
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([{ id: WORKSPACE_ID }] as never);

    expect(await resolveBrandKitMcpReach(user, ORG_ID)).toEqual({
      canManage: false,
      workspaceIds: new Set([WORKSPACE_ID]),
      brandKitIds: new Set(["selected", "everywhere"]),
    });
  });

  test("the previous release's schema without mcp_reach reaches nothing", async () => {
    authzed.checkPermissionBatch.mockRejectedValue(new Error("no mcp_reach"));
    lookups({});
    vi.mocked(isMcpReachMissingFromSchema).mockReturnValue(true);

    expect(await resolveBrandKitMcpReach(user, ORG_ID)).toEqual({
      canManage: false,
      workspaceIds: new Set(),
      brandKitIds: new Set(),
    });
  });

  test("any other SpiceDB failure is an operational error", async () => {
    authzed.checkPermissionBatch.mockRejectedValue(new Error("unavailable"));
    lookups({});

    await expect(resolveBrandKitMcpReach(user, ORG_ID)).rejects.toMatchObject({
      operation: "authorization_check",
    });
  });

  test("a failed lookup of the all-workspaces kits is an operational list error", async () => {
    authzed.checkPermissionBatch.mockResolvedValue([false, false]);
    authzed.lookupResources.mockImplementation(
      ({ subject }: { subject: { objectId: string; objectType: string } }) => {
        if (subject.objectType === "organization") return Promise.reject(new Error("unavailable"));
        return Promise.resolve({ resourceIds: [WORKSPACE_ID] });
      }
    );
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([{ id: WORKSPACE_ID }] as never);

    await expect(resolveBrandKitMcpReach(user, ORG_ID)).rejects.toMatchObject({
      operation: "authorization_list",
    });
  });
});

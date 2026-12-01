import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { reconcileBrandKitRelationships } from "./brand-kit";
import { type TAuthzedRelationship, type TAuthzedRelationshipUpdate, getAuthzedClient } from "./client";
import { isAuthzedEnabled } from "./config";

const clientMocks = {
  deleteRelationships: vi.fn(),
  readRelationships: vi.fn(),
  writeRelationships: vi.fn(),
};

vi.mock("@formbricks/logger", () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));
vi.mock("./client", () => ({ getAuthzedClient: vi.fn() }));
vi.mock("./config", () => ({ isAuthzedEnabled: vi.fn() }));

const edge = (
  kitId: string,
  relation: string,
  subjectType: string,
  subjectId: string
): TAuthzedRelationship => ({
  relation,
  resource: { objectId: kitId, objectType: "brand_kit" },
  subject: { objectId: subjectId, objectType: subjectType },
});

const kitRow = (id: string, workspaceIds: ReadonlyArray<string>) => ({
  availability: "workspaces",
  id,
  organizationId: "org-1",
  workspaces: workspaceIds.map((workspaceId) => ({ workspace: { organizationId: "org-1" }, workspaceId })),
});

const setGraph = (relationships: ReadonlyArray<TAuthzedRelationship>): void => {
  clientMocks.readRelationships.mockImplementation(
    async ({ filter }: { filter: { resourceId: string } }) => ({
      cursor: null,
      relationships: relationships.filter(({ resource }) => resource.objectId === filter.resourceId),
      snapshot: null,
    })
  );
};

const writes = (): ReadonlyArray<ReadonlyArray<TAuthzedRelationshipUpdate>> =>
  clientMocks.writeRelationships.mock.calls.map(([batch]) => batch);

const workspaceIds = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}-${String(index).padStart(3, "0")}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isAuthzedEnabled).mockReturnValue(true);
  vi.mocked(getAuthzedClient).mockReturnValue(clientMocks as unknown as ReturnType<typeof getAuthzedClient>);
  clientMocks.deleteRelationships.mockResolvedValue(undefined);
  clientMocks.writeRelationships.mockResolvedValue(undefined);
  setGraph([]);
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.$transaction.mockImplementation(async (callback) =>
    typeof callback === "function" ? callback(prisma) : []
  );
});

describe("reconcileBrandKitRelationships (ADR-0066)", () => {
  test("swaps 500 selected workspaces for 500 others in one write, leaving the organization edge alone", async () => {
    const before = workspaceIds("old", 500);
    const after = workspaceIds("new", 500);
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([kitRow("kit-1", after)] as never);
    setGraph([
      edge("kit-1", "organization", "organization", "org-1"),
      ...before.map((id) => edge("kit-1", "workspace", "workspace", id)),
    ]);

    await expect(reconcileBrandKitRelationships({ brandKitIds: ["kit-1"] })).resolves.toEqual({
      passes: 1,
      status: "projected",
    });

    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toHaveLength(1_000);
    expect(writes()[0]).not.toContainEqual(
      expect.objectContaining({ relationship: edge("kit-1", "organization", "organization", "org-1") })
    );
  });

  test("reads the kits' relationships concurrently, at most ten at a time", async () => {
    const kitIds = Array.from({ length: 25 }, (_, index) => `kit-${String(index).padStart(2, "0")}`);
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue(kitIds.map((id) => kitRow(id, ["ws-1"])) as never);
    let inFlight = 0;
    let maxInFlight = 0;
    clientMocks.readRelationships.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return { cursor: null, relationships: [], snapshot: null };
    });

    await reconcileBrandKitRelationships({ brandKitIds: kitIds });

    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(10);
    // Every kit's organization edge and workspace edge, in one write.
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toHaveLength(50);
  });

  test("deletes a deleted kit's edges without reading them", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([] as never);

    await reconcileBrandKitRelationships({ brandKitIds: ["kit-gone"] });

    expect(clientMocks.readRelationships).not.toHaveBeenCalled();
    expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
    expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
      resourceId: "kit-gone",
      resourceType: "brand_kit",
    });
  });
});

import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { status } from "@grpc/grpc-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reconcileBrandKitRelationships } from "./brand-kit";
import {
  type TAuthzedClient,
  type TAuthzedRelationship,
  type TAuthzedRelationshipUpdate,
  getAuthzedClient,
} from "./client";
import { isAuthzedEnabled } from "./config";
import { AUTHZED_ERROR_CODES, AuthzedError } from "./errors";

const clientMocks = {
  deleteRelationships: vi.fn<TAuthzedClient["deleteRelationships"]>(),
  readRelationships: vi.fn<TAuthzedClient["readRelationships"]>(),
  writeRelationships: vi.fn<TAuthzedClient["writeRelationships"]>(),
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
  availability: "workspaces" as const,
  id,
  organizationId: "org-1",
  workspaces: workspaceIds.map((workspaceId) => ({ workspace: { organizationId: "org-1" }, workspaceId })),
});

const setGraph = (relationships: ReadonlyArray<TAuthzedRelationship>): void => {
  clientMocks.readRelationships.mockImplementation(({ filter }) =>
    Promise.resolve({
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

describe("reconcileBrandKitRelationships (ADR-0068)", () => {
  test("swaps 500 selected workspaces for 500 others in one write, leaving the organization edge alone", async () => {
    const before = workspaceIds("old", 500);
    const after = workspaceIds("new", 500);
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([kitRow("kit-1", after)]);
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
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue(kitIds.map((id) => kitRow(id, ["ws-1"])));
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
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([]);

    await reconcileBrandKitRelationships({ brandKitIds: ["kit-gone"] });

    expect(clientMocks.readRelationships).not.toHaveBeenCalled();
    expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
    expect(clientMocks.deleteRelationships).toHaveBeenCalledWith({
      resourceId: "kit-gone",
      resourceType: "brand_kit",
    });
  });

  test("projects nothing for no kits", async () => {
    await expect(reconcileBrandKitRelationships({})).resolves.toEqual({ passes: 0, status: "projected" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("fails as unstable while the kit's row keeps moving", async () => {
    let read = 0;
    mockedPrisma(prisma).brandKit.findMany.mockImplementation(() => {
      read += 1;
      return Promise.resolve([kitRow("kit-1", [`ws-${read}`])]);
    });

    await expect(reconcileBrandKitRelationships({ brandKitIds: ["kit-1"] })).resolves.toMatchObject({
      code: "authzed_projection_unstable",
      status: "failed",
    });
  });

  describe("write deadline", () => {
    const NOW = new Date("2026-12-01T12:00:00.000Z").getTime();
    const deadlineExceeded = () =>
      new AuthzedError({
        attempts: 1,
        code: AUTHZED_ERROR_CODES.TIMEOUT,
        grpcStatus: status.DEADLINE_EXCEEDED,
        operation: "write_relationships",
        retryable: true,
      });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([kitRow("kit-1", ["ws-1"])]);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("sends no write once the locks may have been released, and fails as fenced", async () => {
      clientMocks.readRelationships.mockImplementation(() => {
        // A slow read: by the time the pass writes, the deadline has passed.
        vi.setSystemTime(NOW + 26_000);
        return Promise.resolve({ cursor: null, relationships: [], snapshot: null });
      });

      await expect(reconcileBrandKitRelationships({ brandKitIds: ["kit-1"] })).resolves.toMatchObject({
        code: "authzed_projection_fenced",
        status: "failed",
      });
      expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
    });

    test("a write that misses its deadline keeps the locks through the margin before failing", async () => {
      clientMocks.writeRelationships.mockImplementation(() => {
        // 50 ms short of the end of the margin (deadline + 5 s - 1 s slack).
        vi.setSystemTime(NOW + 28_950);
        return Promise.reject(deadlineExceeded());
      });
      const startedAt = performance.now();

      await expect(reconcileBrandKitRelationships({ brandKitIds: ["kit-1"] })).resolves.toMatchObject({
        status: "failed",
      });
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(40);
    });

    test("a write that misses its deadline after the margin fails at once", async () => {
      clientMocks.writeRelationships.mockImplementation(() => {
        vi.setSystemTime(NOW + 60_000);
        return Promise.reject(deadlineExceeded());
      });

      await expect(reconcileBrandKitRelationships({ brandKitIds: ["kit-1"] })).resolves.toMatchObject({
        status: "failed",
      });
    });
  });
});

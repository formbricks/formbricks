import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { deleteOrganization } from "@/lib/organization/service";
import { deleteHubTenantData } from "@/modules/hub/service";
import { CLEANUP_SETTLE_MS } from "./constants";
import { drainDeletionCleanups } from "./drain";
import { enqueueOrganizationDeletionCleanups } from "./enqueue";

// Real implementation, wrapped so a test can make the transaction fail after it.
vi.mock("./enqueue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./enqueue")>();
  return {
    ...actual,
    enqueueOrganizationDeletionCleanups: vi.fn(actual.enqueueOrganizationDeletionCleanups),
  };
});

// The Hub is the boundary under test; storage and the AuthZed projections run after commit and are not.
vi.mock("@/modules/hub/service", () => ({ deleteHubTenantData: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({ deleteWorkspaceFilesBestEffort: vi.fn() }));
vi.mock("@/lib/authzed/organization-membership", () => ({ deleteOrganizationRelationships: vi.fn() }));
vi.mock("@/lib/authzed/team-workspace", () => ({ reconcileTeamWorkspaceRelationships: vi.fn() }));
vi.mock("@/lib/authzed/api-key", () => ({ reconcileApiKeyRelationships: vi.fn() }));
vi.mock("@/lib/authzed/feedback-directory", () => ({ reconcileFeedbackDirectoryRelationships: vi.fn() }));

const purged = { deletedFeedbackRecords: 3, deletedEmbeddings: 3, deletedWebhooks: 0 };
const hubDown = { data: null, error: { status: 503, message: "503 unavailable", detail: "unavailable" } };

/** ENG-7614: an organisation delete purges its Hub tenants through the queue, not best-effort. */
describe("deleting an organisation (real Postgres)", () => {
  let organizationId: string;
  let directoryIds: string[];

  const queueRows = () => prisma.deletionCleanup.findMany({ orderBy: { createdAt: "asc" } });

  beforeEach(async () => {
    vi.clearAllMocks();
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    await prisma.workspace.create({ data: { name: "Europe", organizationId } });
    directoryIds = [
      (await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } })).id,
      (await prisma.feedbackDirectory.create({ data: { name: "Old", organizationId, isArchived: true } })).id,
    ];
    const otherOrganizationId = (await prisma.organization.create({ data: { name: "Other" } })).id;
    await prisma.feedbackDirectory.create({ data: { name: "Theirs", organizationId: otherOrganizationId } });
  });

  const purgedTenants = () =>
    vi
      .mocked(deleteHubTenantData)
      .mock.calls.map(([id]) => id)
      .sort();

  test("purges every feedback directory's tenant straight after commit, then once more after the settle time", async () => {
    vi.mocked(deleteHubTenantData).mockResolvedValue({ data: purged, error: null });

    await deleteOrganization(organizationId);

    expect(await prisma.organization.findUnique({ where: { id: organizationId } })).toBeNull();
    expect(purgedTenants()).toEqual([...directoryIds].sort());
    // Only the second sweep is left, for a record that was still on its way to the Hub.
    const later = await queueRows();
    expect(later.map((row) => row.tenantIds[0]).sort()).toEqual([...directoryIds].sort());
    for (const row of later) {
      expect(row).toMatchObject({ kind: "hubTenant", attempts: 0, lastError: null });
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + CLEANUP_SETTLE_MS - 60_000);
    }

    // Once due, the drain job sweeps each tenant again and the queue empties.
    await prisma.deletionCleanup.updateMany({ data: { nextAttemptAt: new Date() } });
    vi.mocked(deleteHubTenantData).mockClear();
    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 2, again: 0, failed: 0 });
    expect(purgedTenants()).toEqual([...directoryIds].sort());
    expect(await queueRows()).toEqual([]);
  });

  test("keeps a failed purge queued, and finishes it once the Hub is back", async () => {
    vi.mocked(deleteHubTenantData).mockResolvedValue(hubDown);

    await deleteOrganization(organizationId);

    // The organisation is gone either way; the failed purges wait in the queue, one row per tenant.
    expect(await prisma.organization.findUnique({ where: { id: organizationId } })).toBeNull();
    const failed = (await queueRows()).filter((row) => row.attempts > 0);
    expect(failed.map((row) => row.tenantIds[0]).sort()).toEqual([...directoryIds].sort());
    for (const row of failed) {
      expect(row).toMatchObject({
        kind: "hubTenant",
        organizationId,
        workspaceId: null,
        surveyId: null,
        attempts: 1,
        lastError: "hubTenant:503",
      });
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    }

    // The backoff passes and the Hub answers again: the drain job finishes the purges and the later sweeps.
    await prisma.deletionCleanup.updateMany({ data: { nextAttemptAt: new Date() } });
    vi.mocked(deleteHubTenantData).mockClear().mockResolvedValue({ data: purged, error: null });

    await expect(drainDeletionCleanups()).resolves.toEqual({ done: 4, again: 0, failed: 0 });

    expect(purgedTenants()).toEqual([...directoryIds, ...directoryIds].sort());
    expect(await queueRows()).toEqual([]);
  });

  test("queues nothing and purges nothing when the transaction fails after queueing", async () => {
    vi.mocked(enqueueOrganizationDeletionCleanups).mockImplementationOnce(async (tx, input) => {
      const actual = await vi.importActual<typeof import("./enqueue")>("./enqueue");
      await actual.enqueueOrganizationDeletionCleanups(tx, input);
      throw new Error("a later statement failed");
    });

    await expect(deleteOrganization(organizationId)).rejects.toThrow("a later statement failed");

    expect(await prisma.organization.findUnique({ where: { id: organizationId } })).not.toBeNull();
    expect(await queueRows()).toEqual([]);
    expect(deleteHubTenantData).not.toHaveBeenCalled();
  });

  test("queues nothing for an organisation without feedback directories", async () => {
    await prisma.feedbackDirectory.deleteMany({ where: { organizationId } });

    await deleteOrganization(organizationId);

    expect(await queueRows()).toEqual([]);
    expect(deleteHubTenantData).not.toHaveBeenCalled();
  });

  describe("the table's CHECKs", () => {
    const insert = (data: Record<string, unknown>) =>
      prisma.deletionCleanup.create({ data: { organizationId, ...data } as never });

    test("accept a tenant row with exactly one tenant and no workspace, survey, responses or files", async () => {
      await expect(insert({ kind: "hubTenant", tenantIds: ["dir-a"] })).resolves.toMatchObject({
        workspaceId: null,
        surveyId: null,
      });
    });

    test.each([
      ["no tenant", { kind: "hubTenant", tenantIds: [] }],
      ["two tenants", { kind: "hubTenant", tenantIds: ["dir-a", "dir-b"] }],
      ["a survey", { kind: "hubTenant", tenantIds: ["dir-a"], surveyId: "clsrv" }],
      ["a workspace", { kind: "hubTenant", tenantIds: ["dir-a"], workspaceId: "clwsp" }],
      ["responses", { kind: "hubTenant", tenantIds: ["dir-a"], responseIds: ["r1"] }],
      ["files", { kind: "hubTenant", tenantIds: ["dir-a"], fileKeys: ["k1"] }],
    ])("reject a tenant row with %s", async (_case, data) => {
      await expect(insert(data)).rejects.toThrow(/DeletionCleanup_(kind|values)_check/);
    });

    test.each([
      ["hubSurvey", { workspaceId: "clwsp" }],
      ["storageSurveyFolder", { workspaceId: "clwsp" }],
      ["hubSurvey", { surveyId: "clsrv" }],
      ["storageFiles", { surveyId: "clsrv", fileKeys: ["k1"] }],
      ["hubResponses", { workspaceId: "clwsp", surveyId: "", responseIds: ["r1"] }],
    ])("still require a %s row to name its workspace and survey (%o)", async (kind, data) => {
      await expect(insert({ kind, ...data })).rejects.toThrow(/DeletionCleanup_values_check/);
    });
  });
});

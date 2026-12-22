import "./__mocks__/service-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { lookupAuthorizedOrganizationIds } from "@/lib/authorization/resource-list";
import { reconcileApiKeyRelationships } from "@/lib/authzed/api-key";
import { reconcileFeedbackDirectoryRelationships } from "@/lib/authzed/feedback-directory";
import { deleteOrganizationRelationships } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { cache } from "@/lib/cache";
import { invalidateWorkspaceStates } from "@/lib/cache/invalidate-workspace-states";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getWorkspaces } from "@/lib/workspace/service";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { POST_COMMIT_DRAIN_WAIT_MS } from "@/modules/deletion-cleanup/lib/drain-after-commit";
import { enqueueOrganizationDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  cleanupStripeCustomer,
  ensureCloudStripeSetupForOrganization,
} from "@/modules/ee/billing/lib/organization-billing";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteHubTenantData } from "@/modules/hub/service";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";
import {
  deleteOrganization,
  getMonthlyOrganizationResponseCount,
  getMonthlyOrganizationWorkflowRunCount,
} from "./service";

describe("Organization Service", () => {
  beforeEach(() => {
    vi.mocked(ensureCloudStripeSetupForOrganization).mockResolvedValue(undefined);
    vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue(["org1"]);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("deleteOrganization", () => {
    beforeEach(() => {
      vi.mocked(enqueueOrganizationDeletionCleanups).mockResolvedValue({ drainNowIds: [] });
      vi.mocked(drainDeletionCleanups).mockResolvedValue({ done: 0, again: 0, failed: 0 });
    });

    test("locks the organization, then workspaces and surveys, before marking the email audit for erasure", async () => {
      const order: string[] = [];
      const tx = {
        $queryRaw: vi.fn().mockImplementation((strings: TemplateStringsArray) => {
          const sql = strings.join("?");
          order.push(
            sql.includes('FROM "Organization"')
              ? "organization"
              : sql.includes('FROM "Workspace"')
                ? "workspaces"
                : "surveys"
          );
          return Promise.resolve([]);
        }),
        organization: {
          delete: vi.fn().mockResolvedValue({
            id: "org1",
            name: "Test Org",
            billing: null,
            memberships: [],
            workspaces: [],
            teams: [],
            apiKeys: [],
            feedbackDirectories: [],
          }),
        },
      };
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
      vi.mocked(requestEmailAuditErasureRequired).mockImplementation(() => {
        order.push("audit");
        return Promise.resolve();
      });

      await deleteOrganization("org1");

      // Knowledge-graph reassignment locks the organization before its workspaces; the same order here
      // keeps the two from deadlocking.
      expect(order).toEqual(["organization", "workspaces", "surveys", "audit"]);
    });

    test("does not delete the organization when the audit erasure request fails", async () => {
      vi.mocked(requestEmailAuditErasureRequired).mockRejectedValueOnce(new Error("audit store unavailable"));

      await expect(deleteOrganization("org1")).rejects.toThrow("audit store unavailable");
      expect(prisma.organization.delete).not.toHaveBeenCalled();
    });

    test("should call cleanupStripeCustomer when cloud and stripeCustomerId exists", async () => {
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        name: "Test Org",
        billing: { stripeCustomerId: "cus_123" },
        memberships: [],
        workspaces: [],
        teams: [],
        apiKeys: [{ id: "api-key-1" }],
        feedbackDirectories: [],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await deleteOrganization("org1");

      expect(deleteOrganizationRelationships).toHaveBeenCalledWith("org1");
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({ teamIds: [], workspaceIds: [] });
      expect(reconcileApiKeyRelationships).toHaveBeenCalledWith({
        apiKeyIds: ["api-key-1"],
      });
      // The Stripe customer is cleaned up on Formbricks Cloud only.
      expect(vi.mocked(cleanupStripeCustomer).mock.calls).toEqual(IS_FORMBRICKS_CLOUD ? [["cus_123"]] : []);
    });

    // ENG-7614: a failed purge used to be logged and forgotten, leaving the tenant's records in the Hub for good.
    test("queues a Hub purge per feedback directory inside the delete's transaction, and drains it after commit", async () => {
      const tx = {
        organization: { delete: prisma.organization.delete },
        $queryRaw: vi.fn().mockResolvedValue([]),
      };
      const order: string[] = [];
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        const result = await callback(tx as never);
        order.push("commit");
        return result;
      });
      vi.mocked(enqueueOrganizationDeletionCleanups).mockImplementation(() => {
        order.push("enqueue");
        return Promise.resolve({ drainNowIds: ["dc_1", "dc_2"] });
      });
      vi.mocked(drainDeletionCleanups).mockImplementation(() => {
        order.push("drain");
        return Promise.resolve({ done: 2, again: 0, failed: 0 });
      });
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        name: "Test Org",
        billing: null,
        memberships: [],
        workspaces: [{ id: "workspace-1" }],
        teams: [{ id: "team-1" }],
        apiKeys: [{ id: "api-key-1" }, { id: "api-key-2" }],
        feedbackDirectories: [
          { id: "frd_1", workspaces: [{ workspaceId: "workspace-1" }] },
          { id: "frd_2", workspaces: [] },
        ],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await deleteOrganization("org1");

      expect(enqueueOrganizationDeletionCleanups).toHaveBeenCalledWith(tx, {
        organizationId: "org1",
        tenantIds: ["frd_1", "frd_2"],
      });
      expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["dc_1", "dc_2"] });
      expect(order).toEqual(["enqueue", "commit", "drain"]);
      // ENG-3703: the client routes serve a cached state without the workspace lookup, so the deletion clears it.
      expect(invalidateWorkspaceStates).toHaveBeenCalledWith(["workspace-1"], "organization deletion", {
        organizationId: "org1",
      });
      // The queue owns the purge now: no best-effort call that a failure would silently drop.
      expect(deleteHubTenantData).not.toHaveBeenCalled();
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
        teamIds: ["team-1"],
        workspaceIds: ["workspace-1"],
      });
      expect(reconcileApiKeyRelationships).toHaveBeenCalledWith({
        apiKeyIds: ["api-key-1", "api-key-2"],
      });
      expect(reconcileFeedbackDirectoryRelationships).toHaveBeenCalledWith({
        assignments: [{ feedbackDirectoryId: "frd_1", workspaceId: "workspace-1" }],
        feedbackDirectoryIds: ["frd_1", "frd_2"],
      });
    });

    test("fails the delete when its Hub purge can't be queued, so the transaction rolls back", async () => {
      vi.mocked(enqueueOrganizationDeletionCleanups).mockRejectedValueOnce(new Error("insert failed"));
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        billing: null,
        memberships: [],
        workspaces: [],
        teams: [],
        apiKeys: [],
        feedbackDirectories: [{ id: "frd_1", workspaces: [] }],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await expect(deleteOrganization("org1")).rejects.toThrow("insert failed");
      expect(drainDeletionCleanups).not.toHaveBeenCalled();
      expect(deleteOrganizationRelationships).not.toHaveBeenCalled();
    });

    test("leaves a purge the drain couldn't finish to the drain job, and still completes the delete", async () => {
      vi.mocked(enqueueOrganizationDeletionCleanups).mockResolvedValueOnce({ drainNowIds: ["dc_1"] });
      vi.mocked(drainDeletionCleanups).mockRejectedValueOnce(new Error("db hiccup"));
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        billing: null,
        memberships: [],
        workspaces: [{ id: "workspace-1", legacyEnvironmentId: null }],
        teams: [],
        apiKeys: [],
        feedbackDirectories: [{ id: "frd_1", workspaces: [] }],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await expect(deleteOrganization("org1")).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org1" }),
        "Deferred a deleted organization's Hub purge"
      );
      // The storage cleanup after it still runs.
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledTimes(1);
    });

    test("stops waiting for a hung Hub purge and still completes the delete", async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(enqueueOrganizationDeletionCleanups).mockResolvedValueOnce({ drainNowIds: ["dc_1"] });
        vi.mocked(drainDeletionCleanups).mockReturnValueOnce(new Promise(() => {}));
        vi.mocked(prisma.organization.delete).mockResolvedValue({
          id: "org1",
          billing: null,
          memberships: [],
          workspaces: [{ id: "workspace-1", legacyEnvironmentId: null }],
          teams: [],
          apiKeys: [],
          feedbackDirectories: [{ id: "frd_1", workspaces: [] }],
        } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

        let settled = false;
        const deletion = deleteOrganization("org1").then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(POST_COMMIT_DRAIN_WAIT_MS - 1);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await deletion;

        expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["dc_1"] });
        // The storage cleanup after it still runs.
        expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    // ENG-3197: the cascade wipes the workspace rows, so anything left in the bucket afterwards is
    // unreferenced respondent data that nothing can enumerate. Both prefixes have to be captured
    // off the deleted rows, which is why the delete selects legacyEnvironmentId.
    test("should delete object storage files for every workspace it owned", async () => {
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        name: "Test Org",
        billing: null,
        memberships: [],
        workspaces: [
          { id: "workspace-1", legacyEnvironmentId: "env-1" },
          { id: "workspace-2", legacyEnvironmentId: null },
        ],
        teams: [],
        apiKeys: [],
        feedbackDirectories: [],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await deleteOrganization("org1");

      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledTimes(2);
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith({
        id: "workspace-1",
        legacyEnvironmentId: "env-1",
      });
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith({
        id: "workspace-2",
        legacyEnvironmentId: null,
      });
    });

    test("should select legacyEnvironmentId off the deleted workspace rows", async () => {
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        name: "Test Org",
        billing: null,
        memberships: [],
        workspaces: [],
        teams: [],
        apiKeys: [],
        feedbackDirectories: [],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await deleteOrganization("org1");

      expect(prisma.organization.delete).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            workspaces: { select: { id: true, legacyEnvironmentId: true } },
          }),
        })
      );
    });

    test("should complete without storage cleanup when the organization has no workspaces", async () => {
      vi.mocked(prisma.organization.delete).mockResolvedValue({
        id: "org1",
        name: "Test Org",
        billing: null,
        memberships: [],
        workspaces: [],
        teams: [],
        apiKeys: [],
        feedbackDirectories: [],
      } as unknown as Awaited<ReturnType<typeof prisma.organization.delete>>);

      await expect(deleteOrganization("org1")).resolves.toBeUndefined();

      expect(deleteWorkspaceFilesBestEffort).not.toHaveBeenCalled();
    });
  });

  describe("getMonthlyOrganizationWorkflowRunCount", () => {
    const mockOrganization = {
      id: "org_1",
      name: "Test Org",
      createdAt: new Date(),
      updatedAt: new Date(),
      billing: {
        stripeCustomerId: "cus_1",
        limits: { workspaces: 5, monthly: { responses: 5000, workflowRuns: 1000 } },
        usageCycleAnchor: null,
        stripe: null,
      },
      isAISmartToolsEnabled: false,
      whitelabel: null,
    };

    test("counts non-dry workflow runs across the organization's workspaces in the billing cycle", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue(mockOrganization as never);
      vi.mocked(getWorkspaces).mockResolvedValue([{ id: "ws_1" }, { id: "ws_2" }] as never);
      vi.mocked(prisma.workflowRun.aggregate).mockResolvedValue({ _count: { id: 42 } } as never);

      const result = await getMonthlyOrganizationWorkflowRunCount("cms634kob000001uzrelh0qeb");

      expect(result).toBe(42);
      const aggregateArgs = vi.mocked(prisma.workflowRun.aggregate).mock.calls[0][0];
      expect(aggregateArgs.where?.AND).toEqual(
        expect.arrayContaining([
          { workspaceId: { in: ["ws_1", "ws_2"] } },
          { isDryRun: false },
          expect.objectContaining({ createdAt: expect.any(Object) }),
        ])
      );
    });

    test("throws ResourceNotFoundError when the organization does not exist", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue(null);

      await expect(getMonthlyOrganizationWorkflowRunCount("cmmissingorg00000000000a")).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    test("wraps a known Prisma error in DatabaseError", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue(mockOrganization as never);
      vi.mocked(getWorkspaces).mockResolvedValue([{ id: "ws_1" }] as never);
      vi.mocked(prisma.workflowRun.aggregate).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("db down", { code: "P2002", clientVersion: "1.0.0" })
      );

      await expect(getMonthlyOrganizationWorkflowRunCount("cms634kob000001uzrelh0qeb")).rejects.toThrow(
        DatabaseError
      );
    });
  });

  describe("getMonthlyOrganizationResponseCount", () => {
    test("counts the organization's responses in the billing cycle, scoped through its workspaces", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue({
        id: "org_1",
        name: "Test Org",
        createdAt: new Date(),
        updatedAt: new Date(),
        billing: {
          stripeCustomerId: null,
          limits: { workspaces: 5, monthly: { responses: 5000 } },
          usageCycleAnchor: null,
          stripe: null,
        },
        isAISmartToolsEnabled: false,
        whitelabel: null,
      } as never);
      vi.mocked(prisma.response.count).mockResolvedValue(17);

      const result = await getMonthlyOrganizationResponseCount("cms634kob000001uzrelh0qeb");

      expect(result).toBe(17);
      expect(prisma.response.count).toHaveBeenCalledWith({
        where: {
          survey: { workspace: { organizationId: "cms634kob000001uzrelh0qeb" } },
          createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
        },
      });
    });

    // The layout reads this on every render; a minute-long cache keyed by org and cycle start keeps an org
    // with millions of responses from recounting them each time (ENG-3789).
    test("serves the count through the cache, keyed by organization and usage-cycle start", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue({
        id: "org_1",
        name: "Test Org",
        createdAt: new Date(),
        updatedAt: new Date(),
        billing: {
          stripeCustomerId: null,
          limits: { workspaces: 5, monthly: { responses: 5000 } },
          usageCycleAnchor: null,
          stripe: null,
        },
        isAISmartToolsEnabled: false,
        whitelabel: null,
      } as never);
      vi.mocked(cache.withCache).mockResolvedValueOnce(99);

      const result = await getMonthlyOrganizationResponseCount("cms634kob000001uzrelh0qeb");

      expect(result).toBe(99);
      expect(prisma.response.count).not.toHaveBeenCalled();
      expect(cache.withCache).toHaveBeenCalledWith(
        expect.any(Function),
        expect.stringMatching(/^fb:org:cms634kob000001uzrelh0qeb:monthly-response-count:\d+$/),
        60 * 1000
      );
    });
  });
});

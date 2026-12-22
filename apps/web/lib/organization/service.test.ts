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
import { updateUser } from "@/lib/user/service";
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
  createOrganization,
  createOrganizationIfNoneExists,
  deleteOrganization,
  getMonthlyOrganizationResponseCount,
  getMonthlyOrganizationWorkflowRunCount,
  getOrganization,
  getOrganizationsByUserId,
  select as organizationSelect,
  subscribeOrganizationMembersToSurveyResponses,
  updateOrganization,
} from "./service";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn().mockResolvedValue([]),
    organization: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    organizationBilling: {
      upsert: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    workflowRun: {
      aggregate: vi.fn(),
    },
    response: {
      count: vi.fn(),
    },
  },
}));

vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/cache", () => ({
  cache: { withCache: vi.fn((fn: () => Promise<unknown>) => fn()) },
}));

vi.mock("@/lib/cache/invalidate-workspace-states", () => ({ invalidateWorkspaceStates: vi.fn() }));

vi.mock("@/lib/user/service", () => ({
  updateUser: vi.fn(),
}));

vi.mock("@/lib/workspace/service", () => ({
  getWorkspaces: vi.fn(),
}));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedOrganizationIds: vi.fn() }));

vi.mock("@/lib/authzed/organization-membership", () => ({
  deleteOrganizationRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/api-key", () => ({
  reconcileApiKeyRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/feedback-directory", () => ({
  reconcileFeedbackDirectoryRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));

vi.mock("@/modules/ee/billing/lib/organization-billing", () => ({
  ensureCloudStripeSetupForOrganization: vi.fn().mockResolvedValue(undefined),
  cleanupStripeCustomer: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/hub/service", () => ({
  deleteHubTenantData: vi.fn().mockResolvedValue({
    data: { deletedFeedbackRecords: 0, deletedEmbeddings: 0, deletedWebhooks: 0 },
    error: null,
  }),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueOrganizationDeletionCleanups: vi.fn().mockResolvedValue({ drainNowIds: [] }),
}));
vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn().mockResolvedValue({ done: 0, again: 0, failed: 0 }),
}));

vi.mock("@/modules/storage/service", () => ({
  deleteWorkspaceFilesBestEffort: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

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

  describe("getOrganization", () => {
    test("should return organization when found", async () => {
      const mockOrganization = {
        id: "org1",
        name: "Test Org",
        createdAt: new Date(),
        updatedAt: new Date(),
        billing: {
          limits: {
            workspaces: 3,
            monthly: {
              responses: 1500,
            },
          },
          stripeCustomerId: null,
          usageCycleAnchor: new Date(),
        },
        isAISmartToolsEnabled: false,
        displayTimeZone: null,
        whitelabel: false,
      };

      vi.mocked(prisma.organization.findUnique).mockResolvedValue(mockOrganization as never);

      const result = await getOrganization("org1");

      expect(result).toEqual(mockOrganization);
      expect(prisma.organization.findUnique).toHaveBeenCalledWith({
        where: { id: "org1" },
        select: expect.any(Object),
      });
    });

    test("should return null when organization not found", async () => {
      vi.mocked(prisma.organization.findUnique).mockResolvedValue(null);

      const result = await getOrganization("nonexistent");

      expect(result).toBeNull();
    });

    test("should throw DatabaseError on prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.organization.findUnique).mockRejectedValue(prismaError);

      await expect(getOrganization("org1")).rejects.toThrow(DatabaseError);
    });
  });

  describe("getOrganizationsByUserId", () => {
    test("should return organizations for user", async () => {
      const mockOrganizations = [
        {
          id: "org1",
          name: "Test Org 1",
          createdAt: new Date(),
          updatedAt: new Date(),
          billing: {
            limits: {
              workspaces: 3,
              monthly: {
                responses: 1500,
              },
            },
            stripeCustomerId: null,
            usageCycleAnchor: new Date(),
          },
          isAISmartToolsEnabled: false,
          displayTimeZone: null,
          whitelabel: false,
        },
      ];

      vi.mocked(prisma.organization.findMany).mockResolvedValue(mockOrganizations as never);

      const result = await getOrganizationsByUserId("user1");

      expect(result).toEqual(mockOrganizations);
      expect(prisma.organization.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["org1"] },
        },
        select: expect.any(Object),
      });
    });

    test("should throw DatabaseError on prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.organization.findMany).mockRejectedValue(prismaError);

      await expect(getOrganizationsByUserId("user1")).rejects.toThrow(DatabaseError);
    });
  });

  describe("createOrganizationIfNoneExists (ENG-7313)", () => {
    const created = { id: "org1", name: "First", billing: {} } as never;

    beforeEach(() => {
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
      vi.mocked(prisma.organization.create).mockResolvedValue(created);
    });

    test("takes the instance-wide lock, then creates the organization when none exists", async () => {
      vi.mocked(prisma.organization.findFirst).mockResolvedValue(null);

      await expect(createOrganizationIfNoneExists({ name: "First" })).resolves.toBeTruthy();
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      // One instance-wide key, so every claim waits on the same lock.
      expect(vi.mocked(prisma.$executeRaw).mock.calls[0]).toContain("instance:first-organization");
      expect(vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.organization.findFirst).mock.invocationCallOrder[0]
      );
      expect(prisma.organization.create).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        { securityEvent: "organization.created", organizationId: "org1" },
        "Organization created"
      );
    });

    test("creates nothing, and logs nothing, when an organization already exists", async () => {
      vi.mocked(prisma.organization.findFirst).mockResolvedValue({ id: "existing" } as never);

      await expect(createOrganizationIfNoneExists({ name: "Second" })).resolves.toBeNull();
      expect(prisma.organization.create).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test("logs nothing when the transaction does not commit", async () => {
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        await callback(prisma);
        throw new Prisma.PrismaClientKnownRequestError("timeout", { code: "P2028", clientVersion: "test" });
      });
      vi.mocked(prisma.organization.findFirst).mockResolvedValue(null);

      await expect(createOrganizationIfNoneExists({ name: "First" })).rejects.toThrow(DatabaseError);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test("surfaces a Prisma failure as a DatabaseError", async () => {
      vi.mocked(prisma.$transaction).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P2034", clientVersion: "test" })
      );

      await expect(createOrganizationIfNoneExists({ name: "First" })).rejects.toThrow(DatabaseError);
    });
  });

  describe("createOrganization", () => {
    test("should create organization with default billing settings", async () => {
      const expectedBilling = {
        limits: {
          workspaces: IS_FORMBRICKS_CLOUD ? 1 : 3,
          monthly: {
            responses: IS_FORMBRICKS_CLOUD ? 100 : 1500,
          },
        },
        stripeCustomerId: null,
        usageCycleAnchor: null,
      };

      const mockOrganization = {
        id: "org1",
        name: "Test Org",
        createdAt: new Date(),
        updatedAt: new Date(),
        billing: expectedBilling,
        isAISmartToolsEnabled: false,
        displayTimeZone: null,
        whitelabel: false,
      };

      vi.mocked(prisma.organization.create).mockResolvedValue(mockOrganization as never);

      const result = await createOrganization({ name: "Test Org" });

      expect(result).toEqual(mockOrganization);
      expect(prisma.organization.create).toHaveBeenCalledWith({
        data: {
          name: "Test Org",
          billing: {
            create: {
              limits: {
                workspaces: IS_FORMBRICKS_CLOUD ? 1 : 3,
                monthly: {
                  responses: IS_FORMBRICKS_CLOUD ? 100 : 1500,
                  workflowRuns: null,
                },
              },
              stripeCustomerId: null,
              usageCycleAnchor: null,
            },
          },
        },
        select: organizationSelect,
      });
      expect(logger.warn).toHaveBeenCalledWith(
        {
          securityEvent: "organization.created",
          organizationId: "org1",
        },
        "Organization created"
      );
      // Stripe setup is now handled by the caller after membership creation
      expect(ensureCloudStripeSetupForOrganization).not.toHaveBeenCalled();
    });

    test("should throw DatabaseError on prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.organization.create).mockRejectedValue(prismaError);

      await expect(createOrganization({ name: "Test Org" })).rejects.toThrow(DatabaseError);
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("updateOrganization", () => {
    test("should update organization and revalidate cache", async () => {
      const mockOrganization = {
        id: "org1",
        name: "Updated Org",
        createdAt: new Date(),
        updatedAt: new Date(),
        billing: {
          limits: {
            workspaces: 3,
            monthly: {
              responses: 1500,
            },
          },
          stripeCustomerId: null,
          usageCycleAnchor: new Date(),
        },
        isAISmartToolsEnabled: false,
        displayTimeZone: null,
        whitelabel: false,
        memberships: [{ userId: "user1" }, { userId: "user2" }],
        workspaces: [
          {
            environments: [{ id: "env1" }, { id: "env2" }],
          },
        ],
      };

      vi.mocked(prisma.organization.update).mockResolvedValue(mockOrganization as never);
      vi.mocked(prisma.$transaction).mockImplementation(
        async (fn) =>
          await fn({
            organization: {
              update: prisma.organization.update,
              findUnique: vi.fn().mockResolvedValue(mockOrganization),
            },
            organizationBilling: {
              upsert: prisma.organizationBilling.upsert,
            },
          } as never)
      );

      const result = await updateOrganization("org1", { name: "Updated Org" });

      expect(result).toMatchObject({
        id: "org1",
        name: "Updated Org",
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        billing: {
          limits: {
            workspaces: 3,
            monthly: {
              responses: 1500,
            },
          },
          stripeCustomerId: null,
          usageCycleAnchor: expect.any(Date),
        },
        isAISmartToolsEnabled: false,
        whitelabel: false,
      });
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { id: "org1" },
        data: { name: "Updated Org" },
      });
    });

    test("should throw ResourceNotFoundError when the update targets a missing organization (P2025)", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Record to update not found", {
        code: "P2025",
        clientVersion: "5.0.0",
      });

      vi.mocked(prisma.$transaction).mockImplementation(
        async (fn) =>
          await fn({
            organization: {
              update: vi.fn().mockRejectedValue(prismaError),
              findUnique: vi.fn().mockResolvedValue({ id: "org1" }),
            },
            organizationBilling: {
              upsert: prisma.organizationBilling.upsert,
            },
          } as never)
      );

      await expect(updateOrganization("org1", { name: "Updated Org" })).rejects.toThrow(
        ResourceNotFoundError
      );
    });
  });

  describe("subscribeOrganizationMembersToSurveyResponses", () => {
    test("should subscribe user to survey responses when not unsubscribed", async () => {
      const mockUser = {
        id: "user-123",
        notificationSettings: {
          alert: { "existing-survey-id": true },
          unsubscribedOrganizationIds: [], // User is subscribed to all organizations
        },
      };

      const surveyId = "survey-123";
      const userId = "user-123";
      const organizationId = "org-123";

      vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValueOnce(mockUser);
      vi.mocked(updateUser, { partial: true }).mockResolvedValueOnce({});

      await subscribeOrganizationMembersToSurveyResponses(surveyId, userId, organizationId);

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: userId },
      });
      expect(updateUser).toHaveBeenCalledWith(userId, {
        notificationSettings: {
          alert: {
            "existing-survey-id": true,
            "survey-123": true,
          },

          unsubscribedOrganizationIds: [],
        },
      });
    });

    test("should not subscribe user when unsubscribed from organization", async () => {
      const mockUser = {
        id: "user-123",
        notificationSettings: {
          alert: { "existing-survey-id": true },
          unsubscribedOrganizationIds: ["org-123"], // User has unsubscribed from this organization
        },
      };

      const surveyId = "survey-123";
      const userId = "user-123";
      const organizationId = "org-123";

      vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValueOnce(mockUser);

      await subscribeOrganizationMembersToSurveyResponses(surveyId, userId, organizationId);

      // Should not call updateUser because user is unsubscribed from this organization
      expect(updateUser).not.toHaveBeenCalled();
    });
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

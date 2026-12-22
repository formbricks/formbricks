import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { lookupAuthorizedOrganizationIds } from "@/lib/authorization/resource-list";
import { ensureCloudStripeSetupForOrganization } from "@/modules/ee/billing/lib/organization-billing";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";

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

export const resetServiceMocks = () => {
  vi.mocked(ensureCloudStripeSetupForOrganization).mockResolvedValue(undefined);
  vi.mocked(lookupAuthorizedOrganizationIds).mockResolvedValue(["org1"]);
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
};

import { afterEach, vi } from "vitest";
import { accountDeletionBeforeDelete } from "../better-auth-account-deletion";

vi.mock("@formbricks/database", () => ({
  prisma: { invite: { deleteMany: vi.fn() }, user: { findUnique: vi.fn() } },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/authzed/organization-membership", () => ({
  deleteUserOrganizationRelationships: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  deleteUserTeamRelationships: vi.fn(),
}));
vi.mock("@/lib/organization/service", () => ({
  deleteOrganization: vi.fn(),
  getOrganizationsWhereUserIsSingleOwner: vi.fn(),
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/modules/auth/lib/brevo", () => ({ deleteBrevoCustomerByEmail: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsMultiOrgEnabled: vi.fn() }));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  activateEmailAuditErasureIntent: vi.fn(),
  requestEmailAuditErasureBeforeUserDeletion: vi.fn(),
}));
vi.mock("@/modules/email", () => ({ sendAccountDeletedEmail: vi.fn() }));
vi.mock("../account-deletion-audit", () => ({ queueAccountDeletionAuditEvent: vi.fn() }));
vi.mock("@/lib/instance/service", () => ({ markInstanceSetupCompleted: vi.fn() }));

export const user = { id: "user-1", email: "ada@example.com", name: "Ada" } as Parameters<
  typeof accountDeletionBeforeDelete
>[0];

afterEach(() => {
  vi.useRealTimers();
});

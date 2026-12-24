import { vi } from "vitest";
import { prisma } from "@formbricks/database";

export const mockUser = {
  id: "user123",
  email: "test@example.com",
  name: "Test User",
  lastLoginAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  isActive: true,
  password: "$2b$12$hashedPassword",
  twoFactorSecret: "encrypted-2fa-secret",
  backupCodes: "encrypted-backup-codes",
  identityProviderAccountId: "provider-account-id",
  role: "admin",
  memberships: [{ organizationId: "org456", role: "admin" }],
  teamUsers: [{ team: { name: "Test Team", id: "team123" } }],
};

vi.mock("@formbricks/database", () => ({
  prisma: {
    user: {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    team: {
      findMany: vi.fn(),
    },
    teamUser: {
      create: vi.fn(),
      delete: vi.fn(),
    },
    membership: {
      count: vi.fn(),
      findUnique: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/authzed/organization-membership", () => ({
  reconcileOrganizationMembership: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));
vi.mock("@/lib/user/reactivation", () => ({
  lockUserActiveState: vi.fn(),
  reactivateLockedUser: vi.fn(),
}));

/** Run the interactive transaction against the mocked client, standing in for `tx`. */
export const runInTransaction = () =>
  vi
    .mocked(prisma.$transaction)
    .mockImplementationOnce(((callback: (tx: typeof prisma) => unknown) => callback(prisma)) as never);

/** The account as `lockAndCheckAccountFields` reads it under the user row's lock. */
export const lockedAccount = (
  account: { name?: string; isActive?: boolean; otherOrganizations?: string[] } = {}
) =>
  vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValueOnce({
    name: account.name ?? mockUser.name,
    isActive: account.isActive ?? true,
    memberships: (account.otherOrganizations ?? []).map((organizationId) => ({ organizationId })),
  } as never);

/** The target's membership as the last-owner guard reads it inside the transaction, under the owners' lock. */
export const targetMembership = (role: string, isActive = true) =>
  vi.mocked(prisma.membership.findUnique).mockResolvedValueOnce({ role, user: { isActive } } as never);

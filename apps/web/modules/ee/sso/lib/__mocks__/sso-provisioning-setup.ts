import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { getIsFreshInstance } from "@/lib/instance/service";
import { verifyInviteToken } from "@/lib/jwt";
import { createMembership } from "@/lib/membership/service";
import { exchangeSetupTokenForProof } from "@/modules/auth/lib/setup-authorization";
import { applyInviteGrants, spendInvite } from "@/modules/auth/signup/lib/invite";
import { getAccessControlPermission, getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { ensureDefaultOrganization } from "@/modules/ee/sso/lib/default-organization";
import { getFirstOrganization } from "@/modules/ee/sso/lib/organization";
import { getOrganizationByTeamId } from "@/modules/ee/sso/lib/team";
import { provisionSsoUserMemberships } from "../sso-provisioning";

/** Answers for the queries about the attempt's own transaction. */
const transactionStatus = vi.hoisted(() => ({ status: "committed" }));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn((cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        user: { findUnique: vi.fn().mockResolvedValue({ notificationSettings: {} }) },
        $queryRaw: vi.fn(() => Promise.resolve([{ id: "7", status: transactionStatus.status }])),
      })
    ),
    invite: { findUnique: vi.fn() },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/authzed/organization-membership", () => ({
  reconcileOrganizationMembership: vi.fn(),
}));
vi.mock("@/lib/authzed/team-workspace", () => ({
  reconcileTeamWorkspaceRelationships: vi.fn(),
}));
vi.mock("@/lib/instance/service", () => ({ getIsFreshInstance: vi.fn() }));
vi.mock("@/lib/jwt", () => ({ verifyInviteToken: vi.fn() }));
vi.mock("@/lib/membership/service", () => ({ createMembership: vi.fn() }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn(), identifyPostHogPerson: vi.fn() }));
vi.mock("@/modules/auth/lib/brevo", () => ({ createBrevoCustomer: vi.fn() }));
vi.mock("@/modules/auth/lib/user", () => ({ updateUser: vi.fn() }));
vi.mock("@/modules/auth/signup/lib/invite", () => ({
  InviteNoLongerValidError: class InviteNoLongerValidError extends Error {},
  applyInviteGrants: vi.fn(),
  resolveInviteMatch: vi.fn(),
  spendInvite: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getAccessControlPermission: vi.fn(),
  getIsMultiOrgEnabled: vi.fn(),
}));
vi.mock("@/modules/ee/sso/lib/default-organization", () => ({ ensureDefaultOrganization: vi.fn() }));
vi.mock("@/modules/ee/sso/lib/organization", () => ({ getFirstOrganization: vi.fn() }));
vi.mock("@/modules/ee/sso/lib/team", () => ({
  getOrganizationByTeamId: vi.fn(),
  createDefaultTeamMembership: vi.fn(),
}));

const constantsOverrides = vi.hoisted(() => ({
  SKIP_INVITE_FOR_SSO: false as boolean,
  DEFAULT_TEAM_ID: "team-123" as string | undefined,
  DEFAULT_ORGANIZATION_ID: undefined as string | undefined,
  IS_FORMBRICKS_CLOUD: false as boolean,
  SIGNUP_DOMAIN_CHECK_ON_INVITES: false as boolean,
  SETUP_TOKEN: undefined as string | undefined,
}));
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    ENCRYPTION_KEY: "0".repeat(64),
    AUTH_SECRET: "test-auth-secret",
    get SKIP_INVITE_FOR_SSO() {
      return constantsOverrides.SKIP_INVITE_FOR_SSO;
    },
    get DEFAULT_TEAM_ID() {
      return constantsOverrides.DEFAULT_TEAM_ID;
    },
    get DEFAULT_ORGANIZATION_ID() {
      return constantsOverrides.DEFAULT_ORGANIZATION_ID;
    },
    get IS_FORMBRICKS_CLOUD() {
      return constantsOverrides.IS_FORMBRICKS_CLOUD;
    },
    get SIGNUP_DOMAIN_CHECK_ON_INVITES() {
      return constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES;
    },
    get SETUP_TOKEN() {
      return constantsOverrides.SETUP_TOKEN;
    },
  };
});

const mockOrg = { id: "org-1" } as never;
// AuthZed projections report a failure as a status; they do not throw.
const projected = { status: "projected", passes: 1 } as const;

beforeEach(() => {
  vi.clearAllMocks();
  constantsOverrides.SKIP_INVITE_FOR_SSO = false;
  constantsOverrides.DEFAULT_TEAM_ID = "team-123";
  constantsOverrides.DEFAULT_ORGANIZATION_ID = undefined;
  constantsOverrides.IS_FORMBRICKS_CLOUD = false;
  constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES = false;
  constantsOverrides.SETUP_TOKEN = undefined;
  // Defaults: established single-org instance, access allowed, orgs resolvable.
  vi.mocked(getIsFreshInstance).mockResolvedValue(false);
  vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);
  vi.mocked(getAccessControlPermission).mockResolvedValue(true);
  vi.mocked(getFirstOrganization).mockResolvedValue(mockOrg);
  vi.mocked(getOrganizationByTeamId).mockResolvedValue(mockOrg);
  vi.mocked(ensureDefaultOrganization).mockResolvedValue({ organizationId: "default-org", role: "manager" });
  // clearAllMocks keeps implementations, so reset the one tests override with rejections.
  vi.mocked(createMembership)
    .mockReset()
    .mockImplementation((organizationId, userId, data) =>
      Promise.resolve({ organizationId, userId, accepted: true, role: "member", ...data })
    );
  vi.mocked(reconcileOrganizationMembership).mockReset().mockResolvedValue(projected);
  vi.mocked(reconcileTeamWorkspaceRelationships).mockReset().mockResolvedValue(projected);
  vi.mocked(prisma.invite.findUnique).mockResolvedValue(null);
  transactionStatus.status = "committed";
  vi.mocked(spendInvite).mockReset().mockResolvedValue(spentInvite("member"));
  vi.mocked(applyInviteGrants).mockReset().mockResolvedValue([]);
  vi.mocked(verifyInviteToken).mockReturnValue({ inviteId: "inv-1", email: "a@b.com" });
});

export const baseArgs = {
  userId: "u1",
  email: "new@example.com",
  provider: "google",
  organizationId: "org-1" as string | null,
  assignToDefaultTeam: false,
  signupSource: "direct",
} as Parameters<typeof provisionSsoUserMemberships>[0];

/**
 * A fresh instance whose browser entered the setup token: the real proof for the configured token, so these
 * suites go through the real gate (`setup-authorization.ts`).
 */
export const openFreshInstance = async (): Promise<string> => {
  constantsOverrides.SETUP_TOKEN = "0123456789abcdef-setup-token";
  vi.mocked(getIsFreshInstance).mockResolvedValue(true);
  const proof = await exchangeSetupTokenForProof(constantsOverrides.SETUP_TOKEN);
  if (!proof) throw new Error("no setup proof for the configured token");
  return proof;
};

/** What spending the sign-up's invite returns. */
export const spentInvite = (role: TOrganizationRole) => ({
  id: "inv-1",
  organizationId: "org-1",
  role,
  teamIds: ["team-1"],
  attributeValues: [],
});

export { constantsOverrides, transactionStatus };

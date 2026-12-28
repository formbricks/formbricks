import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS, readJson } from "@/app/api/v3/lib/test-utils";
import { POST as CREATE } from "../route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getUser: vi.fn(),
  applyRateLimit: vi.fn(),
  getMembershipByUserIdOrganizationId: vi.fn(),
  getTeamsWhereUserIsAdmin: vi.fn(),
  checkRoleManagementPermission: vi.fn(),
  isFeatureOn: vi.fn(),
  getIsDashboardViewerRoleEnabled: vi.fn(),
  inviteUser: vi.fn(),
  sendInviteMemberEmail: vi.fn(),
  reserveInviteRateLimit: vi.fn(),
  settleInviteRateLimit: vi.fn(),
  capturePostHogEvent: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  inviteDisabled: false,
  isFormbricksCloud: false,
  userManagementMinimumRole: "manager",
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get INVITE_DISABLED() {
    return mocks.inviteDisabled;
  },
  get IS_FORMBRICKS_CLOUD() {
    return mocks.isFormbricksCloud;
  },
  get USER_MANAGEMENT_MINIMUM_ROLE() {
    return mocks.userManagementMinimumRole;
  },
}));
vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/user/service", () => ({ getUser: mocks.getUser }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/membership/service", () => ({
  getMembershipByUserIdOrganizationId: mocks.getMembershipByUserIdOrganizationId,
}));
vi.mock("@/modules/ee/teams/lib/roles", () => ({ getTeamsWhereUserIsAdmin: mocks.getTeamsWhereUserIsAdmin }));
// The real role rules (`assertCanAssignRole`); only the licence lookups are stubbed.
vi.mock("@/modules/ee/role-management/lib/permission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/role-management/lib/permission")>()),
  checkRoleManagementPermission: mocks.checkRoleManagementPermission,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getAccessControlPermission: vi.fn().mockResolvedValue(true),
  getIsDashboardViewerRoleEnabled: mocks.getIsDashboardViewerRoleEnabled,
}));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ isFeatureOn: mocks.isFeatureOn }));
vi.mock("@/modules/organization/settings/teams/lib/invite", () => ({ inviteUser: mocks.inviteUser }));
vi.mock("@/modules/organization/settings/teams/lib/invite-rate-limit", () => ({
  reserveInviteRateLimit: mocks.reserveInviteRateLimit,
  settleInviteRateLimit: mocks.settleInviteRateLimit,
}));
vi.mock("@/modules/email", () => ({ sendInviteMemberEmail: mocks.sendInviteMemberEmail }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const ORG_ID = "clorg11111111111111111111";
export const USER_ID = "cluser1111111111111111111";
export const TEAM_ID = "clteam1111111111111111111";
export const INVITE_ID = "6a3c1a9e-2f4b-4c8d-9e1f-0a1b2c3d4e5f";
export const RESERVATION = { organization: { key: "org" }, user: { key: "user" } };

export const post = (handler: typeof CREATE, path: string, body: unknown) =>
  handler(
    new NextRequest(`http://localhost/api/internal/${path}?organizationId=${ORG_ID}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(SAME_ORIGIN_HEADERS as Record<string, string>) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) }
  );

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
export const callerIs = (role: string | null) =>
  mocks.getMembershipByUserIdOrganizationId.mockResolvedValue(
    role ? { userId: USER_ID, organizationId: ORG_ID, role, accepted: true } : null
  );
export const denyFloor = () =>
  mocks.can.mockImplementation((_actor: unknown, action: string) =>
    Promise.resolve(action !== "organization.manage_access")
  );
export const detail = async (response: Response) => (await readJson(response)).detail;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inviteDisabled = false;
  mocks.isFormbricksCloud = false;
  mocks.userManagementMinimumRole = "manager";
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.getUser.mockResolvedValue({ id: USER_ID, name: "Inviter" });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  callerIs("owner");
  mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([]);
  mocks.checkRoleManagementPermission.mockResolvedValue(undefined);
  mocks.isFeatureOn.mockResolvedValue(true);
  mocks.getIsDashboardViewerRoleEnabled.mockResolvedValue(true);
  mocks.inviteUser.mockResolvedValue(INVITE_ID);
  mocks.sendInviteMemberEmail.mockResolvedValue(true);
  mocks.reserveInviteRateLimit.mockResolvedValue(RESERVATION);
  mocks.settleInviteRateLimit.mockResolvedValue(undefined);
});

export { mocks };

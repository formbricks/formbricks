import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_REQUEST_HEADERS } from "@/app/api/v3/lib/test-utils";
import { PATCH } from "../route";

const mocks = vi.hoisted(() => ({
  can: vi.fn<typeof import("@/lib/authorization").can>(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  getMembershipByUserIdOrganizationId: vi.fn(),
  runOwnerGuardedTransaction: vi.fn(),
  queryRaw: vi.fn(),
  lockUserActiveState: vi.fn(),
  updateMembership: vi.fn(),
  updateMembershipInTransaction: vi.fn(),
  projectMembershipRoleChange: vi.fn(),
  finishRevokedMcpGrants: vi.fn(),
  checkRoleManagementPermission: vi.fn(),
  getIsDashboardViewerRoleEnabled: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  isFormbricksCloud: true,
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get IS_FORMBRICKS_CLOUD() {
    return mocks.isFormbricksCloud;
  },
}));
vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/membership/service", () => ({
  getMembershipByUserIdOrganizationId: mocks.getMembershipByUserIdOrganizationId,
}));
// The owners' lock and its count are owner-guard's, covered by its own tests and the last-owner race
// integration test; here it runs the change with a stand-in tx, or refuses as the real guard would.
vi.mock("@/modules/organization/settings/teams/lib/owner-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/organization/settings/teams/lib/owner-guard")>()),
  runOwnerGuardedTransaction: mocks.runOwnerGuardedTransaction,
}));
vi.mock("@/modules/organization/settings/teams/lib/membership", () => ({ deleteMembership: vi.fn() }));
vi.mock("@/lib/user/reactivation", () => ({ lockUserActiveState: mocks.lockUserActiveState }));
vi.mock("@/modules/ee/role-management/lib/membership", () => ({
  updateMembership: mocks.updateMembership,
  updateMembershipInTransaction: mocks.updateMembershipInTransaction,
  projectMembershipRoleChange: mocks.projectMembershipRoleChange,
}));
vi.mock("@/modules/auth/lib/mcp-grant-revocation", () => ({
  finishRevokedMcpGrants: mocks.finishRevokedMcpGrants,
}));
// The real role rules (`assertCanAssignRole`); only the licence lookup is stubbed.
vi.mock("@/modules/ee/role-management/lib/permission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/role-management/lib/permission")>()),
  checkRoleManagementPermission: mocks.checkRoleManagementPermission,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getAccessControlPermission: vi.fn().mockResolvedValue(true),
  getIsDashboardViewerRoleEnabled: mocks.getIsDashboardViewerRoleEnabled,
}));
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

export const ORG_ID = "cm9gptbhg0000192zceq9ayuc";
export const CURRENT_USER_ID = "cm9gptbhg0001192zceq9ayud";
export const TARGET_USER_ID = "cm9gptbhg0002192zceq9ayue";
export const GRANT_AUDITS = [{ grantId: "grant-1" }];
// The guarded transaction's stand-in; `$queryRaw` answers the locked read of the member's role.
export const TX = { stand: "in", $queryRaw: mocks.queryRaw };

export const membership = (userId: string, role: string) => ({
  userId,
  organizationId: ORG_ID,
  role,
  accepted: true,
});

/** The caller's and the target's roles in the organization (`null` for no membership). */
export const roles = ({ caller, target }: { caller: string | null; target: string | null }) =>
  mocks.getMembershipByUserIdOrganizationId.mockImplementation((userId: string) => {
    const role = userId === CURRENT_USER_ID ? caller : target;
    return Promise.resolve(role ? membership(userId, role) : null);
  });

const url = (organizationId = ORG_ID, userId = TARGET_USER_ID) =>
  `http://localhost/api/internal/members/${userId}?organizationId=${organizationId}`;

export const patch = (
  body: unknown,
  { organizationId = ORG_ID, userId = TARGET_USER_ID, headers = SAME_ORIGIN_REQUEST_HEADERS } = {}
) =>
  PATCH(
    new NextRequest(url(organizationId, userId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ userId }) }
  );

export const setRole = (role: string) => patch({ role });

export const allow = (...actions: string[]) =>
  mocks.can.mockImplementation((_actor: unknown, action: string) =>
    Promise.resolve(actions.includes(action))
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isFormbricksCloud = true;
  mocks.getSession.mockResolvedValue({ user: { id: CURRENT_USER_ID } });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  allow("organization.manage_access", "organization.manage");
  roles({ caller: "owner", target: "owner" });
  mocks.checkRoleManagementPermission.mockResolvedValue(undefined);
  mocks.queryRaw.mockResolvedValue([{ role: "member" }]);
  // The last-owner guard runs the change in its own transaction; the fake runs the
  // callback with a stand-in tx so both still reach the mocks.
  mocks.runOwnerGuardedTransaction.mockImplementation(
    (_orgId: string, _userId: string | null, callback: (tx: unknown) => unknown) => Promise.try(callback, TX)
  );
  mocks.updateMembership.mockImplementation((userId: string, _orgId: string, data: { role: string }) =>
    Promise.resolve(membership(userId, data.role))
  );
  mocks.updateMembershipInTransaction.mockImplementation(
    (_tx: unknown, userId: string, _orgId: string, data: { role: string }) =>
      Promise.resolve({
        membership: membership(userId, data.role),
        grantAudits: GRANT_AUDITS,
        affectedTeamIds: ["team-1"],
      })
  );
  mocks.projectMembershipRoleChange.mockResolvedValue(undefined);
  mocks.finishRevokedMcpGrants.mockResolvedValue(undefined);
});

export { mocks };

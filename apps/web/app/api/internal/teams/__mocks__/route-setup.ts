import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";

const mocks = vi.hoisted(() => ({
  can: vi.fn<typeof import("@/lib/authorization").can>(),
  getSession: vi.fn(),
  getTeam: vi.fn(),
  checkRoleManagementPermission: vi.fn(),
  createTeam: vi.fn(),
  getTeamDetails: vi.fn(),
  updateTeamDetails: vi.fn(),
  deleteTeam: vi.fn(),
  getTeamRoleByTeamIdUserId: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  getIsDashboardViewerRoleEnabled: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/utils/services", () => ({ getTeam: mocks.getTeam }));
vi.mock("@/modules/ee/role-management/lib/permission", () => ({
  checkRoleManagementPermission: mocks.checkRoleManagementPermission,
}));
vi.mock("@/modules/ee/teams/team-list/lib/team", () => ({
  createTeam: mocks.createTeam,
  getTeamDetails: mocks.getTeamDetails,
  updateTeamDetails: mocks.updateTeamDetails,
  deleteTeam: mocks.deleteTeam,
}));
vi.mock("@/modules/ee/dashboard-access/lib/team-dashboard-limits", async () => {
  const { TeamDashboardLimitsInvalidError } = await vi.importActual<
    typeof import("@/modules/ee/dashboard-access/lib/team-dashboard-limits")
  >("@/modules/ee/dashboard-access/lib/team-dashboard-limits");
  return {
    TEAM_DASHBOARD_LIMIT_MAX: 200,
    TeamDashboardLimitsInvalidError,
  };
});
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsDashboardViewerRoleEnabled: mocks.getIsDashboardViewerRoleEnabled,
}));
vi.mock("@/modules/ee/teams/lib/roles", () => ({
  getTeamRoleByTeamIdUserId: mocks.getTeamRoleByTeamIdUserId,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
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
export const OTHER_ORG_ID = "clorg22222222222222222222";
export const USER_ID = "cluser1111111111111111111";
export const TEAM_ID = "clteam1111111111111111111";
export const WORKSPACE_ID = "clwork1111111111111111111";

export const team = (overrides: Record<string, unknown> = {}) => ({
  id: TEAM_ID,
  name: "Team",
  organizationId: ORG_ID,
  members: [{ userId: USER_ID, name: "User", role: "admin" }],
  workspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Workspace", permission: "read" }],
  ...overrides,
});

export type THeaders = Record<string, string>;
export const sameOrigin = SAME_ORIGIN_HEADERS as THeaders;
export const teamUrl = (id = TEAM_ID) => `http://localhost/api/internal/teams/${id}`;
export const props = (id = TEAM_ID) => ({ params: Promise.resolve({ teamId: id }) });

/** Grant exactly these actions, on any resource. */
export const allow = (...actions: string[]) =>
  mocks.can.mockImplementation((_actor: unknown, action: string) =>
    Promise.resolve(actions.includes(action))
  );

export const checkedActions = () => mocks.can.mock.calls.map(([, action]) => action);

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  allow("organization.manage", "team.manage", "team.delete");
  mocks.getTeam.mockResolvedValue({ organizationId: ORG_ID });
  mocks.checkRoleManagementPermission.mockResolvedValue(undefined);
  mocks.createTeam.mockResolvedValue(TEAM_ID);
  mocks.getTeamDetails.mockResolvedValue(team());
  mocks.updateTeamDetails.mockResolvedValue({ dashboardLimits: null });
  mocks.deleteTeam.mockResolvedValue(true);
  mocks.getTeamRoleByTeamIdUserId.mockResolvedValue("admin");
  mocks.getIsDashboardViewerRoleEnabled.mockResolvedValue(true);
});

export { mocks };

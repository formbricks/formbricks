import {
  ORG_ID,
  OTHER_ORG_ID,
  TEAM_ID,
  USER_ID,
  WORKSPACE_ID,
  allow,
  checkedActions,
  lastAudit,
  mocks,
  props,
  sameOrigin,
  team,
  teamUrl,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { PICKED_ITEMS_MAX } from "@/app/api/internal/lib/limits";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import {
  TeamAssignmentOutsideOrganizationError,
  TeamNameTakenError,
} from "@/modules/ee/teams/team-list/lib/errors";
import { DELETE, PATCH } from "./[teamId]/route";

const OTHER_WORKSPACE_ID = "clwork2222222222222222222";

/** The settings form as the modal submits it: the full member and grant lists. */
const updateBody = (overrides: Record<string, unknown> = {}) => ({
  name: "Renamed",
  members: [{ userId: USER_ID, role: "admin" }],
  workspaces: [{ workspaceId: WORKSPACE_ID, permission: "read" }],
  ...overrides,
});

const update = (body: unknown, { id = TEAM_ID, headers = sameOrigin } = {}) =>
  PATCH(
    new NextRequest(teamUrl(id), {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    props(id)
  );

const remove = ({ id = TEAM_ID, headers = sameOrigin } = {}) =>
  DELETE(new NextRequest(teamUrl(id), { method: "DELETE", headers }), props(id));

describe("PATCH /api/internal/teams/{teamId}", () => {
  test("lets a team admin change members while sending the workspace grants back unchanged", async () => {
    allow("team.manage");
    mocks.getTeamDetails.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ name: "Renamed" }));
    const response = await update(updateBody());

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(team({ name: "Renamed" }));
    expect(checkedActions()).toEqual(["team.manage"]);
    expect(mocks.updateTeamDetails).toHaveBeenCalledWith(TEAM_ID, updateBody(), undefined);
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "updated",
        targetType: "team",
        status: "success",
        organizationId: ORG_ID,
        targetId: TEAM_ID,
        oldObject: team(),
        newObject: team({ name: "Renamed" }),
      })
    );
  });

  test.each([
    [
      "adds a workspace",
      [...updateBody().workspaces, { workspaceId: OTHER_WORKSPACE_ID, permission: "read" }],
    ],
    ["raises a permission", [{ workspaceId: WORKSPACE_ID, permission: "manage" }]],
    ["removes a workspace and adds another", [{ workspaceId: OTHER_WORKSPACE_ID, permission: "read" }]],
  ])(
    "refuses a team admin who %s, since that needs organization.manage, and writes nothing",
    async (_label, workspaces) => {
      allow("team.manage");
      const response = await update(updateBody({ workspaces }));

      expect(response.status).toBe(403);
      expect(checkedActions()).toEqual(["team.manage", "organization.manage"]);
      expect(mocks.can).toHaveBeenLastCalledWith(expect.anything(), "organization.manage", {
        type: "organization",
        id: ORG_ID,
      });
      expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
      expect(lastAudit()).toEqual(
        expect.objectContaining({ status: "failure", organizationId: ORG_ID, targetId: TEAM_ID })
      );
    }
  );

  test("lets an owner or manager change the workspace grants", async () => {
    const workspaces = [{ workspaceId: WORKSPACE_ID, permission: "manage" }];
    expect((await update(updateBody({ workspaces }))).status).toBe(200);
    expect(checkedActions()).toEqual(["team.manage", "organization.manage"]);
    expect(mocks.updateTeamDetails).toHaveBeenCalledWith(TEAM_ID, updateBody({ workspaces }), undefined);
  });

  test("refuses a caller without team.manage with 403, and audits the refusal against the team", async () => {
    allow();
    expect((await update(updateBody())).status).toBe(403);
    expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(
      expect.objectContaining({ status: "failure", organizationId: ORG_ID, targetId: TEAM_ID })
    );
  });

  test("refuses when the licence has no role management, and writes nothing", async () => {
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );
    expect((await update(updateBody())).status).toBe(403);
    expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
  });

  test("answers 409 with the reason for a name another team of the organization has, as create does", async () => {
    mocks.updateTeamDetails.mockRejectedValue(new TeamNameTakenError());
    const response = await update(updateBody());

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("Team name already exists");
  });

  test.each(["members", "workspaces"] as const)(
    "answers 422 naming %s from outside the organization",
    async (field) => {
      mocks.updateTeamDetails.mockRejectedValue(new TeamAssignmentOutsideOrganizationError(field));
      const response = await update(updateBody());
      const body = await response.json();

      expect(response.status).toBe(422);
      expect(body.invalid_params).toEqual([{ name: field, reason: body.detail }]);
    }
  );

  test("accepts a team with no members, which can still hold workspace access", async () => {
    expect((await update(updateBody({ members: [] }))).status).toBe(200);
    expect(mocks.updateTeamDetails).toHaveBeenCalledWith(TEAM_ID, updateBody({ members: [] }), undefined);
  });

  test("answers 403 when the team is gone by the time it is written", async () => {
    mocks.updateTeamDetails.mockRejectedValue(new ResourceNotFoundError("Team", TEAM_ID));
    expect((await update(updateBody())).status).toBe(403);
  });

  test.each([
    ["no workspaces", updateBody({ workspaces: [] })],
    ["a blank name", updateBody({ name: " " })],
    ["an unknown team role", updateBody({ members: [{ userId: USER_ID, role: "owner" }] })],
    ["an unknown field", { ...updateBody(), organizationId: OTHER_ORG_ID }],
    [
      "an unknown key in a member entry",
      updateBody({ members: [{ userId: USER_ID, role: "admin", name: "User" }] }),
    ],
    [
      "an unknown key in a workspace entry",
      updateBody({ workspaces: [{ workspaceId: WORKSPACE_ID, permission: "read", workspaceName: "W" }] }),
    ],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await update(body)).status).toBe(400);
    expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
  });

  test.each([
    [
      "members",
      V3_REQUEST_ARRAY_MAX_ITEMS,
      (n: number) =>
        updateBody({
          members: Array.from({ length: n }, (_, i) => ({
            userId: `cluser${String(i).padStart(19, "0")}`,
            role: "contributor",
          })),
        }),
    ],
    [
      "workspaces",
      PICKED_ITEMS_MAX,
      (n: number) =>
        updateBody({
          workspaces: Array.from({ length: n }, (_, i) => ({
            workspaceId: `clwork${String(i).padStart(19, "0")}`,
            permission: "read",
          })),
        }),
    ],
  ])("takes %s up to %i entries and answers 400 naming the list past it", async (field, max, build) => {
    expect((await update(build(max))).status).not.toBe(400);

    mocks.updateTeamDetails.mockClear();
    const response = await update(build(max + 1));
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: field })]);
    expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await update(updateBody(), { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
  });

  describe("with a dashboard limit", () => {
    const DASHBOARD_ID = "cldash1111111111111111111";
    const workspaces = [...updateBody().workspaces, { workspaceId: OTHER_WORKSPACE_ID, permission: "read" }];

    test("saves the grants and the limit in one write behind Access Control write, and audits both as the write saw them", async () => {
      allow("team.manage", "organization.manage", "organization.manage_access");
      const limited = { teamId: TEAM_ID, limited: true, dashboardIds: [DASHBOARD_ID] };
      // The audit takes the limit from the write's own transaction, not from reads around it.
      mocks.updateTeamDetails.mockResolvedValueOnce({
        dashboardLimits: { before: { teamId: TEAM_ID, limited: false, dashboardIds: [] }, after: limited },
      });
      mocks.getTeamDetails.mockResolvedValueOnce(team()).mockResolvedValueOnce(team({ name: "Renamed" }));

      const response = await update(updateBody({ workspaces, dashboardIds: [DASHBOARD_ID] }));

      expect(response.status).toBe(200);
      expect(checkedActions()).toEqual(["team.manage", "organization.manage", "organization.manage_access"]);
      expect(mocks.getIsDashboardViewerRoleEnabled).toHaveBeenCalledWith(ORG_ID);
      expect(mocks.updateTeamDetails).toHaveBeenCalledTimes(1);
      expect(mocks.updateTeamDetails).toHaveBeenCalledWith(TEAM_ID, updateBody({ workspaces }), [
        DASHBOARD_ID,
      ]);
      expect(lastAudit()).toEqual(
        expect.objectContaining({
          status: "success",
          oldObject: { ...team(), dashboardLimits: { teamId: TEAM_ID, limited: false, dashboardIds: [] } },
          newObject: { ...team({ name: "Renamed" }), dashboardLimits: limited },
        })
      );
    });

    test("passes an empty list through as All dashboards", async () => {
      allow("team.manage", "organization.manage_access");
      expect((await update(updateBody({ dashboardIds: [] }))).status).toBe(200);
      expect(mocks.updateTeamDetails).toHaveBeenCalledWith(TEAM_ID, updateBody(), []);
    });

    test("refuses a caller without Access Control write, and writes neither the team nor the limit", async () => {
      allow("team.manage", "organization.manage");
      const response = await update(updateBody({ workspaces, dashboardIds: [DASHBOARD_ID] }));

      expect(response.status).toBe(403);
      expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
    });

    test("refuses without the Access Control and Dashboards plan, and writes nothing", async () => {
      allow("team.manage", "organization.manage", "organization.manage_access");
      mocks.getIsDashboardViewerRoleEnabled.mockResolvedValue(false);
      const response = await update(updateBody({ workspaces, dashboardIds: [DASHBOARD_ID] }));

      expect(response.status).toBe(403);
      expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
    });

    test("answers 422 naming a dashboard outside the team's workspaces", async () => {
      allow("team.manage", "organization.manage", "organization.manage_access");
      const { TeamDashboardLimitsInvalidError } =
        await import("@/modules/ee/dashboard-access/lib/team-dashboard-limits");
      mocks.updateTeamDetails.mockRejectedValue(new TeamDashboardLimitsInvalidError([DASHBOARD_ID]));
      const response = await update(updateBody({ workspaces, dashboardIds: [DASHBOARD_ID] }));

      expect(response.status).toBe(422);
      expect((await response.json()).invalid_params).toEqual([
        expect.objectContaining({ name: "dashboardIds" }),
      ]);
    });

    test("answers 400 for a dashboard id that is not a cuid", async () => {
      expect((await update(updateBody({ dashboardIds: ["not a cuid"] }))).status).toBe(400);
      expect(mocks.updateTeamDetails).not.toHaveBeenCalled();
    });
  });
});

describe("DELETE /api/internal/teams/{teamId}", () => {
  test("deletes the team behind team.delete with a 204, and audits what was removed", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "team.delete", {
      type: "team",
      id: TEAM_ID,
    });
    expect(checkedActions()).toEqual(["team.delete"]);
    expect(mocks.deleteTeam).toHaveBeenCalledWith(TEAM_ID);
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "deleted",
        targetType: "team",
        status: "success",
        organizationId: ORG_ID,
        targetId: TEAM_ID,
        oldObject: team(),
      })
    );
  });

  test("refuses a team admin without team.delete, deletes nothing, and audits the refusal", async () => {
    allow("team.manage");
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteTeam).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "deleted",
        status: "failure",
        organizationId: ORG_ID,
        targetId: TEAM_ID,
      })
    );
  });

  test("refuses when the licence has no role management, and deletes nothing", async () => {
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteTeam).not.toHaveBeenCalled();
  });

  test("answers 403 for a team that does not exist, and audits the attempt against its id", async () => {
    mocks.getTeam.mockResolvedValue(null);
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteTeam).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(expect.objectContaining({ status: "failure", targetId: TEAM_ID }));
  });

  test("refuses a request with neither Sec-Fetch-Site nor Origin (CSRF, fail-safe)", async () => {
    expect((await remove({ headers: {} })).status).toBe(403);
    expect(mocks.deleteTeam).not.toHaveBeenCalled();
  });
});

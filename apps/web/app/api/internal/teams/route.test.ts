import {
  ORG_ID,
  OTHER_ORG_ID,
  TEAM_ID,
  type THeaders,
  USER_ID,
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
import { TeamNameTakenError } from "@/modules/ee/teams/team-list/lib/errors";
import { GET } from "./[teamId]/route";
import { POST } from "./route";

const teamsUrl = (organizationId = ORG_ID) =>
  `http://localhost/api/internal/teams?organizationId=${organizationId}`;

const create = (
  body: unknown,
  { organizationId = ORG_ID, headers = sameOrigin }: { organizationId?: string; headers?: THeaders } = {}
) =>
  POST(
    new NextRequest(teamsUrl(organizationId), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    {}
  );

const read = (id = TEAM_ID) => GET(new NextRequest(teamUrl(id), { method: "GET" }), props(id));

describe("POST /api/internal/teams", () => {
  test("lets an owner or manager create a team, answers 201 with it, and audits the creation", async () => {
    const response = await create({ name: "  Team  " });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/internal/teams/${TEAM_ID}`);
    expect((await response.json()).data).toEqual(team());
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
    expect(checkedActions()).toEqual(["organization.manage"]);
    expect(mocks.createTeam).toHaveBeenCalledWith(ORG_ID, "Team");
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "created",
        targetType: "team",
        status: "success",
        organizationId: ORG_ID,
        targetId: TEAM_ID,
        newObject: team(),
      })
    );
  });

  test("checks the licence only after authorizing the caller", async () => {
    const callOrder: string[] = [];
    mocks.can.mockImplementation(() => {
      callOrder.push("authorize");
      return Promise.resolve(true);
    });
    mocks.checkRoleManagementPermission.mockImplementation(() => {
      callOrder.push("entitlement");
      return Promise.resolve();
    });

    expect((await create({ name: "Team" })).status).toBe(201);
    expect(callOrder).toEqual(["authorize", "entitlement"]);
    expect(mocks.checkRoleManagementPermission).toHaveBeenCalledWith(ORG_ID);
  });

  test("refuses a member with 403, checks no licence, and audits the refusal against the organization", async () => {
    allow("team.manage");
    expect((await create({ name: "Team" })).status).toBe(403);
    expect(mocks.checkRoleManagementPermission).not.toHaveBeenCalled();
    expect(mocks.createTeam).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(
      expect.objectContaining({ action: "created", status: "failure", organizationId: ORG_ID })
    );
  });

  test("asks about the organization the caller named, and refuses one they don't manage", async () => {
    mocks.can.mockImplementation((_actor: unknown, _action: string, resource: { id: string }) =>
      Promise.resolve(resource.id === ORG_ID)
    );
    expect((await create({ name: "Team" }, { organizationId: OTHER_ORG_ID })).status).toBe(403);
    expect(mocks.can).toHaveBeenCalledWith(expect.anything(), "organization.manage", {
      type: "organization",
      id: OTHER_ORG_ID,
    });
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });

  test("refuses with the licence's reason when the organization has no role management", async () => {
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );
    const response = await create({ name: "Team" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Role management is not allowed for this organization");
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });

  test("answers the plain 403 when the organization is gone by the licence check", async () => {
    mocks.checkRoleManagementPermission.mockRejectedValue(new ResourceNotFoundError("Organization", ORG_ID));
    const response = await create({ name: "Team" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
  });

  test("answers 409 with the reason when a team with that name already exists", async () => {
    mocks.createTeam.mockRejectedValue(new TeamNameTakenError());
    const response = await create({ name: "Team" });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("Team name already exists");
  });

  test.each([
    ["a blank name", { name: "   " }],
    ["no name", {}],
    ["a name over 255 characters", { name: "x".repeat(256) }],
    ["an unknown field", { name: "Team", organizationId: OTHER_ORG_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });

  test("answers 400 for a malformed organization id", async () => {
    expect((await create({ name: "Team" }, { organizationId: "not a cuid" })).status).toBe(400);
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await create({ name: "Team" })).status).toBe(401);
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await create({ name: "Team" }, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403
    );
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });
});

describe("GET /api/internal/teams/{teamId}", () => {
  test("returns the team and the caller's role in it, behind team.manage on that team", async () => {
    const response = await read();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ ...team(), currentUserRole: "admin" });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "team.manage", {
      type: "team",
      id: TEAM_ID,
    });
    expect(checkedActions()).toEqual(["team.manage"]);
    expect(mocks.checkRoleManagementPermission).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getTeamRoleByTeamIdUserId).toHaveBeenCalledWith(TEAM_ID, USER_ID);
  });

  test("returns a null role for an owner who isn't in the team", async () => {
    mocks.getTeamRoleByTeamIdUserId.mockResolvedValue(null);
    expect((await (await read()).json()).data.currentUserRole).toBeNull();
  });

  test("refuses a caller without team.manage with 403, and reads nothing", async () => {
    allow("organization.manage");
    expect((await read()).status).toBe(403);
    expect(mocks.getTeamDetails).not.toHaveBeenCalled();
    expect(mocks.checkRoleManagementPermission).not.toHaveBeenCalled();
  });

  test("answers 403 for a team that does not exist, the same as for one the caller can't see", async () => {
    mocks.getTeam.mockResolvedValue(null);
    const response = await read();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("checks the licence of the organization the team belongs to", async () => {
    mocks.getTeam.mockResolvedValue({ organizationId: OTHER_ORG_ID });
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );

    expect((await read()).status).toBe(403);
    expect(mocks.checkRoleManagementPermission).toHaveBeenCalledWith(OTHER_ORG_ID);
    expect(mocks.getTeamDetails).not.toHaveBeenCalled();
  });
});

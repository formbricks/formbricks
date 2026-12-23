import {
  INVITE_ID,
  ORG_ID,
  RESERVATION,
  TEAM_ID,
  USER_ID,
  callerIs,
  denyFloor,
  detail,
  lastAudit,
  mocks,
  post,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  InvalidInputError,
  OperationNotAllowedError,
  TooManyRequestsError,
  ValidationError,
} from "@formbricks/types/errors";
import { POST as CREATE } from "./route";
import { INVITE_MAX_TEAMS } from "./schemas";

const OTHER_TEAM_ID = "clteam2222222222222222222";

const invitee = { email: "invitee@example.com", name: "Invitee", role: "member", teamIds: [] as string[] };
const invite = (body: Record<string, unknown> = {}) => post(CREATE, "invites", { ...invitee, ...body });

describe("POST /api/internal/invites", () => {
  test("invites one person, spends one recipient, emails them and audits and tracks it", async () => {
    const response = await invite();

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({ id: INVITE_ID });
    expect(mocks.inviteUser).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      invitee: { email: "invitee@example.com", name: "Invitee", role: "member", teamIds: [] },
      currentUserId: USER_ID,
    });
    expect(mocks.reserveInviteRateLimit).toHaveBeenCalledWith(ORG_ID, USER_ID, undefined);
    expect(mocks.settleInviteRateLimit).toHaveBeenCalledWith(RESERVATION, 1);
    // The organization carries the email's per-recipient cap (ENG-3823).
    expect(mocks.sendInviteMemberEmail).toHaveBeenCalledWith(
      INVITE_ID,
      "invitee@example.com",
      "Inviter",
      "Invitee",
      ORG_ID,
      USER_ID
    );
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "team_member_invited",
      { organization_id: ORG_ID, invitee_role: "member" },
      { organizationId: ORG_ID }
    );
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "created",
        targetType: "invite",
        status: "success",
        organizationId: ORG_ID,
        targetId: INVITE_ID,
        newObject: { email: "invitee@example.com", name: "Invitee", role: "member", teamIds: [] },
      })
    );
  });

  test("signs the email with an empty name for an unnamed inviter", async () => {
    mocks.getUser.mockResolvedValue({ id: USER_ID, name: null });

    await invite();

    expect(mocks.sendInviteMemberEmail).toHaveBeenCalledWith(
      INVITE_ID,
      "invitee@example.com",
      "",
      "Invitee",
      ORG_ID,
      USER_ID
    );
  });

  test("keeps the invite and its recipient when the email can't be sent", async () => {
    mocks.sendInviteMemberEmail.mockRejectedValue(new Error("smtp unavailable"));

    expect((await invite()).status).toBe(201);
    expect(mocks.settleInviteRateLimit).toHaveBeenCalledWith(RESERVATION, 1);
  });

  test.each([
    ["an existing invite", new InvalidInputError("Invite already exists"), 409],
    ["an existing member", new InvalidInputError("User is already a member of this organization"), 409],
    ["repeated teams", new ValidationError("teamIds must be unique"), 422],
    ["foreign teams", new ValidationError("Invalid teamIds"), 422],
  ])("hands the recipient back and names the reason for %s", async (_label, error, status) => {
    mocks.inviteUser.mockRejectedValue(error);

    const response = await invite();

    expect(response.status).toBe(status);
    // The invite form maps this exact reason to its message (`getInviteFailureReasonFromMessage`).
    expect(await detail(response)).toBe(error.message);
    expect(mocks.settleInviteRateLimit).toHaveBeenCalledWith(RESERVATION, 0);
    expect(mocks.sendInviteMemberEmail).not.toHaveBeenCalled();
  });

  test("answers a spent invite budget with 429 and invites nobody", async () => {
    mocks.reserveInviteRateLimit.mockRejectedValue(new TooManyRequestsError("Invite limit reached", 3600));

    expect((await invite()).status).toBe(429);
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("refuses while invites are disabled", async () => {
    mocks.inviteDisabled = true;

    const response = await invite();

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Invite disabled");
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("refuses the billing role off Cloud with 400", async () => {
    const response = await invite({ role: "billing" });

    expect(response.status).toBe(400);
    expect(await detail(response)).toBe("Billing role is not allowed");
    expect(mocks.getMembershipByUserIdOrganizationId).not.toHaveBeenCalled();
  });

  test("refuses a non-member with the uniform 403", async () => {
    callerIs(null);

    expect((await invite()).status).toBe(403);
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("refuses a member who administers no team", async () => {
    callerIs("member");

    const response = await invite({ teamIds: [TEAM_ID] });

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Not authorized to invite members");
    expect(mocks.can).not.toHaveBeenCalled();
  });

  // ENG-6812: `USER_MANAGEMENT_MINIMUM_ROLE` reaches the server as `organization.manage_access`.
  test("refuses an owner or manager below the user-management floor", async () => {
    callerIs("manager");
    denyFloor();

    const response = await invite();

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("User management is not allowed for your role");
    expect(mocks.reserveInviteRateLimit).not.toHaveBeenCalled();
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("lets a team admin invite a Member into their own team, without the floor", async () => {
    callerIs("member");
    mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([TEAM_ID]);
    denyFloor();

    expect((await invite({ teamIds: [TEAM_ID, TEAM_ID] })).status).toBe(201);
    expect(mocks.can).toHaveBeenCalledTimes(1);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "team.manage", {
      type: "team",
      id: TEAM_ID,
    });
  });

  test.each(["owner", "manager"])("still lets a team admin invite at the %s floor", async (floor) => {
    mocks.userManagementMinimumRole = floor;
    callerIs("member");
    mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([TEAM_ID]);
    denyFloor();

    expect((await invite({ teamIds: [TEAM_ID] })).status).toBe(201);
  });

  // ENG-7376: `disabled` switches user management off for everyone, team admins included.
  test("refuses a non-owner/manager while user management is disabled, before any lookup or write", async () => {
    mocks.userManagementMinimumRole = "disabled";
    callerIs("member");
    mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([TEAM_ID]);

    const response = await invite({ teamIds: [TEAM_ID] });

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("User management is not allowed for your role");
    expect(mocks.getTeamsWhereUserIsAdmin).not.toHaveBeenCalled();
    expect(mocks.can).not.toHaveBeenCalled();
    expect(mocks.reserveInviteRateLimit).not.toHaveBeenCalled();
    expect(mocks.inviteUser).not.toHaveBeenCalled();
    expect(mocks.sendInviteMemberEmail).not.toHaveBeenCalled();
  });

  test.each([
    [
      "another role than Member",
      { role: "manager", teamIds: [TEAM_ID] },
      "Team admins can only invite users as members",
      403,
    ],
    [
      "a team they don't administer",
      { teamIds: [OTHER_TEAM_ID] },
      "Team admins can only add users to teams where they are admin",
      403,
    ],
    ["no team at all", { teamIds: [] }, "Team admins must add invited users to at least one team", 422],
  ])("holds a team admin to their rules: %s", async (_label, body, reason, status) => {
    callerIs("member");
    mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([TEAM_ID]);
    mocks.can.mockImplementation((_actor: unknown, action: string, resource: { id: string }) =>
      Promise.resolve(action === "team.manage" && resource.id === TEAM_ID)
    );

    const response = await invite(body);

    expect(response.status).toBe(status);
    expect(await detail(response)).toBe(reason);
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("holds a manager to the roles they may give", async () => {
    callerIs("manager");

    const response = await invite({ role: "owner" });

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Managers can only give the Member and Dashboard viewer roles");
  });

  test("needs the role management licence for anything but a team-less Owner invite", async () => {
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );

    expect((await invite({ role: "owner" })).status).toBe(201);
    const refused = await invite();
    expect(refused.status).toBe(403);
    expect(await detail(refused)).toBe("Role management is not allowed for this organization");
  });

  test.each([
    ["two addresses", { email: "a@example.com, b@example.com" }],
    ["a display-name address", { email: '"Bob" <b@example.com>' }],
    ["not an address", { email: "nobody" }],
    ["a blank name", { name: "   " }],
    ["too many teams", { teamIds: Array.from({ length: INVITE_MAX_TEAMS + 1 }, () => TEAM_ID) }],
    ["an unknown key", { organizationId: ORG_ID }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await invite(body)).status).toBe(400);
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });
});

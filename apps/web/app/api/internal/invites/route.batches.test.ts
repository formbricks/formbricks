import {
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
import { InvalidInputError } from "@formbricks/types/errors";
import { POST as CREATE_BATCH } from "./batches/route";
import { BULK_INVITE_MAX_INVITEES } from "./schemas";

const row = (email: string, role = "member", teamIds: string[] = []) => ({
  email,
  name: "Row",
  role,
  teamIds,
});
const bulk = (invitees: unknown[]) => post(CREATE_BATCH, "invites/batches", { invitees });

describe("POST /api/internal/invites/batches", () => {
  test("invites each row on its own, answers every row's outcome and charges only the created invites", async () => {
    mocks.inviteUser
      .mockResolvedValueOnce("invite-1")
      .mockRejectedValueOnce(new InvalidInputError("User is already a member of this organization"))
      .mockResolvedValueOnce("invite-3");

    const response = await bulk([
      row("First@Example.com"),
      row("member@example.com"),
      row("third@example.com"),
    ]);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      { email: "first@example.com", success: true },
      { email: "member@example.com", success: false, failureReason: "user_already_member" },
      { email: "third@example.com", success: true },
    ]);
    expect(mocks.reserveInviteRateLimit).toHaveBeenCalledWith(ORG_ID, USER_ID, 3);
    expect(mocks.settleInviteRateLimit).toHaveBeenCalledWith(RESERVATION, 2);
    expect(mocks.sendInviteMemberEmail).toHaveBeenCalledWith(
      "invite-1",
      "first@example.com",
      "Inviter",
      "Row",
      ORG_ID,
      USER_ID
    );
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "team_members_bulk_invited",
      { organization_id: ORG_ID, invited_count: 2, total_count: 3 },
      { organizationId: ORG_ID }
    );
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "created",
        targetType: "invite",
        status: "success",
        organizationId: ORG_ID,
        newObject: {
          invitedCount: 2,
          totalCount: 3,
          emails: ["first@example.com", "third@example.com"],
        },
      })
    );
  });

  test("hands the whole reservation back when every row fails", async () => {
    mocks.inviteUser.mockRejectedValue(new InvalidInputError("Invite already exists"));

    const response = await bulk([row("a@example.com"), row("b@example.com")]);

    expect((await response.json()).data).toEqual([
      { email: "a@example.com", success: false, failureReason: "invite_already_exists" },
      { email: "b@example.com", success: false, failureReason: "invite_already_exists" },
    ]);
    expect(mocks.settleInviteRateLimit).toHaveBeenCalledWith(RESERVATION, 0);
  });

  test("keeps a created row a success when its email can't be sent", async () => {
    mocks.sendInviteMemberEmail.mockRejectedValue(new Error("smtp unavailable"));

    expect((await (await bulk([row("a@example.com")])).json()).data).toEqual([
      { email: "a@example.com", success: true },
    ]);
  });

  test("refuses the bulk invite without its entitlement", async () => {
    mocks.isFeatureOn.mockResolvedValue(false);

    const response = await bulk([row("a@example.com")]);

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Bulk invite is not available on your current plan");
    expect(mocks.reserveInviteRateLimit).not.toHaveBeenCalled();
  });

  test("refuses an owner or manager below the floor, and a team admin", async () => {
    denyFloor();
    const belowFloor = await bulk([row("a@example.com")]);
    expect(belowFloor.status).toBe(403);
    expect(await detail(belowFloor)).toBe("User management is not allowed for your role");

    mocks.can.mockResolvedValue(true);
    callerIs("member");
    mocks.getTeamsWhereUserIsAdmin.mockResolvedValue([TEAM_ID]);
    mocks.can.mockImplementation((_actor: unknown, action: string) =>
      Promise.resolve(action === "team.manage")
    );
    expect((await bulk([row("a@example.com", "member", [TEAM_ID])])).status).toBe(403);
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("refuses the whole batch for one row the caller may not give, before anything is written", async () => {
    callerIs("manager");

    const response = await bulk([row("a@example.com"), row("b@example.com", "owner")]);

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Managers can only give the Member and Dashboard viewer roles");
    expect(mocks.inviteUser).not.toHaveBeenCalled();
  });

  test("refuses a billing row off Cloud with 400 naming the invitees", async () => {
    const response = await bulk([row("a@example.com", "billing")]);

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "invitees", reason: "Billing role is not allowed" },
    ]);
  });

  test("refuses while invites are disabled", async () => {
    mocks.inviteDisabled = true;

    const response = await bulk([row("a@example.com")]);

    expect(response.status).toBe(403);
    expect(await detail(response)).toBe("Invite disabled");
  });

  test.each([
    ["no rows", [], "No invitees provided"],
    [
      `more than ${BULK_INVITE_MAX_INVITEES} rows`,
      Array.from({ length: BULK_INVITE_MAX_INVITEES + 1 }, (_unused, index) => row(`r${index}@example.com`)),
      `A bulk invite is limited to ${BULK_INVITE_MAX_INVITEES} members at a time`,
    ],
  ])("rejects %s with 400 and its reason", async (_label, invitees, reason) => {
    const response = await bulk(invitees);

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params[0].reason).toBe(reason);
    expect(mocks.reserveInviteRateLimit).not.toHaveBeenCalled();
  });

  test(`accepts exactly ${BULK_INVITE_MAX_INVITEES} rows`, async () => {
    const invitees = Array.from({ length: BULK_INVITE_MAX_INVITEES }, (_unused, index) =>
      row(`r${index}@example.com`)
    );

    expect((await bulk(invitees)).status).toBe(200);
    expect(mocks.reserveInviteRateLimit).toHaveBeenCalledWith(ORG_ID, USER_ID, BULK_INVITE_MAX_INVITEES);
  });
});

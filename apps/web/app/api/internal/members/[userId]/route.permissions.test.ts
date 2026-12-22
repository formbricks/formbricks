import {
  CURRENT_USER_ID,
  ORG_ID,
  TARGET_USER_ID,
  allow,
  membership,
  mocks,
  patch,
  roles,
  setRole,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { PATCH } from "./route";

const OTHER_ORG_ID = "cm9gptbhg0003192zceq9ayuf";

const checkedActions = () => mocks.can.mock.calls.map(([, action]) => action);
const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

describe("PATCH /api/internal/members/{userId}", () => {
  // A sole owner demoting themselves would leave an organization nobody can repair (ENG-2177): no manager
  // may make an owner, and only an owner may change an owner's role.
  test("refuses the caller changing their own role with 403, and writes nothing", async () => {
    const response = await patch({ role: "member" }, { userId: CURRENT_USER_ID });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You cannot change your own role");
    expect(mocks.runOwnerGuardedTransaction).not.toHaveBeenCalled();
    expect(mocks.updateMembership).not.toHaveBeenCalled();
    expect(mocks.updateMembershipInTransaction).not.toHaveBeenCalled();
  });

  test("asks organization.manage_access, then organization.manage, of the named organization", async () => {
    roles({ caller: "owner", target: "member" });
    await setRole("manager");

    expect(checkedActions()).toEqual(["organization.manage_access", "organization.manage"]);
    expect(mocks.can).toHaveBeenCalledWith(
      { type: "user", id: CURRENT_USER_ID },
      "organization.manage_access",
      { type: "organization", id: ORG_ID }
    );
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: CURRENT_USER_ID }, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
  });

  test("refuses a caller without user management with 403 and its reason, and writes nothing", async () => {
    allow("organization.manage");
    const response = await setRole("member");

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("User management is not allowed for your role");
    expect(mocks.runOwnerGuardedTransaction).not.toHaveBeenCalled();
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("answers user management's reason even when organization.manage is refused too", async () => {
    allow();
    const response = await setRole("member");

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("User management is not allowed for your role");
  });

  test("refuses a caller without organization.manage, and audits the refusal against the membership", async () => {
    allow("organization.manage_access");
    expect((await setRole("member")).status).toBe(403);
    expect(mocks.updateMembership).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "updated",
        targetType: "membership",
        status: "failure",
        organizationId: ORG_ID,
        targetId: `${TARGET_USER_ID}-${ORG_ID}`,
      })
    );
  });

  test("refuses a caller who isn't a member of the named organization, before any check", async () => {
    mocks.getMembershipByUserIdOrganizationId.mockResolvedValue(null);
    const response = await setRole("member");

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.getMembershipByUserIdOrganizationId).toHaveBeenCalledWith(CURRENT_USER_ID, ORG_ID);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("checks the caller's membership in the organization named, not their own", async () => {
    mocks.getMembershipByUserIdOrganizationId.mockImplementation((userId: string, organizationId: string) =>
      Promise.resolve(organizationId === ORG_ID ? membership(userId, "owner") : null)
    );
    expect((await patch({ role: "member" }, { organizationId: OTHER_ORG_ID })).status).toBe(403);
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("spends the organization's state-mutation budget", async () => {
    roles({ caller: "owner", target: "member" });
    await setRole("manager");
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, ORG_ID);
  });

  test("answers 400 for the billing role outside Formbricks Cloud", async () => {
    mocks.isFormbricksCloud = false;
    roles({ caller: "owner", target: "member" });
    const response = await setRole("billing");

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe("Billing role is not allowed");
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("refuses a manager who assigns anything but the member role", async () => {
    roles({ caller: "manager", target: "member" });
    const response = await setRole("manager");

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "Managers can only give the Member and Dashboard viewer roles"
    );
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("lets a manager assign the member role to a non-owner", async () => {
    roles({ caller: "manager", target: "billing" });
    expect((await setRole("member")).status).toBe(200);
  });

  test("lets a manager give the Dashboard viewer role when the plan has it, and refuses it when not", async () => {
    roles({ caller: "manager", target: "member" });
    mocks.getIsDashboardViewerRoleEnabled.mockResolvedValue(true);
    expect((await setRole("dashboard_viewer")).status).toBe(200);

    mocks.updateMembership.mockClear();
    mocks.getIsDashboardViewerRoleEnabled.mockResolvedValue(false);
    const refused = await setRole("dashboard_viewer");
    expect(refused.status).toBe(403);
    expect((await refused.json()).detail).toBe("The Dashboard viewer role is not available on this plan");
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("refuses with the licence's reason after authorizing, when there is no role management", async () => {
    roles({ caller: "owner", target: "member" });
    mocks.checkRoleManagementPermission.mockRejectedValue(
      new OperationNotAllowedError("Role management is not allowed for this organization")
    );
    const response = await setRole("manager");

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Role management is not allowed for this organization");
    expect(mocks.updateMembership).not.toHaveBeenCalled();
    // Both authorization checks ran, and both before the licence: a caller who may not manage the
    // organization never learns whether it holds the entitlement.
    expect(checkedActions()).toEqual(["organization.manage_access", "organization.manage"]);
    const [licenceCheck] = mocks.checkRoleManagementPermission.mock.invocationCallOrder;
    expect(Math.max(...mocks.can.mock.invocationCallOrder)).toBeLessThan(licenceCheck);
  });

  test("answers 403 for a user who isn't a member of the organization", async () => {
    roles({ caller: "owner", target: null });
    expect((await setRole("member")).status).toBe(403);
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("audits a role change with the membership before and after", async () => {
    roles({ caller: "owner", target: "member" });
    await setRole("manager");

    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "updated",
        targetType: "membership",
        status: "success",
        organizationId: ORG_ID,
        targetId: `${TARGET_USER_ID}-${ORG_ID}`,
        oldObject: membership(TARGET_USER_ID, "member"),
        newObject: membership(TARGET_USER_ID, "manager"),
      })
    );
  });

  test.each([
    ["an unknown role", { role: "admin" }],
    ["an unknown field", { role: "member", accepted: false }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await patch(body)).status).toBe(400);
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });

  test("answers 400 without an organization", async () => {
    const response = await PATCH(
      new NextRequest(`http://localhost/api/internal/members/${TARGET_USER_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
        body: JSON.stringify({ role: "member" }),
      }),
      { params: Promise.resolve({ userId: TARGET_USER_ID }) }
    );
    expect(response.status).toBe(400);
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await setRole("member")).status).toBe(401);
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await patch({ role: "member" }, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403
    );
    expect(mocks.updateMembership).not.toHaveBeenCalled();
  });
});

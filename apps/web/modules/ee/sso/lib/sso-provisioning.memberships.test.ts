import { baseArgs, spentInvite, transactionStatus } from "./__mocks__/sso-provisioning-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { createMembership } from "@/lib/membership/service";
import { capturePostHogEvent, identifyPostHogPerson } from "@/lib/posthog";
import { createBrevoCustomer } from "@/modules/auth/lib/brevo";
import { updateUser } from "@/modules/auth/lib/user";
import { InviteNoLongerValidError, applyInviteGrants, spendInvite } from "@/modules/auth/signup/lib/invite";
import { ensureDefaultOrganization } from "@/modules/ee/sso/lib/default-organization";
import { createDefaultTeamMembership } from "@/modules/ee/sso/lib/team";
import { provisionSsoUserMemberships } from "./sso-provisioning";

describe("provisionSsoUserMemberships", () => {
  test("assigns the user to the org, unsubscribes from org alerts, and syncs analytics", async () => {
    await provisionSsoUserMemberships(baseArgs);
    expect(createMembership).toHaveBeenCalledWith(
      "org-1",
      "u1",
      { role: "member", accepted: true },
      expect.objectContaining({ projection: "deferred", transaction: expect.anything() })
    );
    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org-1", "u1");
    expect(createDefaultTeamMembership).not.toHaveBeenCalled();
    expect(updateUser).toHaveBeenCalledWith(
      "u1",
      { notificationSettings: { alert: {}, unsubscribedOrganizationIds: ["org-1"] } },
      expect.anything()
    );
    expect(createBrevoCustomer).toHaveBeenCalledWith({ id: "u1", email: "new@example.com" });
    expect(identifyPostHogPerson).toHaveBeenCalledWith("u1", { email: "new@example.com", name: undefined });
    expect(capturePostHogEvent).toHaveBeenCalledWith("u1", "user_signed_up", {
      auth_provider: "google",
      email_domain: "example.com",
      signup_source: "direct",
      invite_organization_id: "org-1",
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  // ENG-7097: the invite page no longer changes an existing member's role, so an SSO sign-up from an
  // invite link has to get the invite's role here.
  test("gives the new member the role of the invite it spent", async () => {
    vi.mocked(spendInvite).mockResolvedValue(spentInvite("manager"));
    await provisionSsoUserMemberships({ ...baseArgs, signupSource: "invite", inviteId: "inv-1" });
    expect(createMembership).toHaveBeenCalledWith(
      "org-1",
      "u1",
      { role: "manager", accepted: true },
      expect.anything()
    );
  });

  test("lets an invite set a restricted role on the ordinary path, where member is only a default", async () => {
    vi.mocked(spendInvite).mockResolvedValue(spentInvite("billing"));
    await provisionSsoUserMemberships({ ...baseArgs, signupSource: "invite", inviteId: "inv-1" });
    expect(createMembership).toHaveBeenCalledWith(
      "org-1",
      "u1",
      { role: "billing", accepted: true },
      expect.anything()
    );
  });

  // ENG-8359: an invite left unspent lets its holder rejoin after a removal.
  describe("spending the invite", () => {
    const inviteArgs = {
      ...baseArgs,
      signupSource: "invite",
      inviteId: "inv-1",
    } as Parameters<typeof provisionSsoUserMemberships>[0];

    test("spends it, applies its grants and projects its teams", async () => {
      vi.mocked(spendInvite).mockResolvedValue(spentInvite("owner"));
      vi.mocked(applyInviteGrants).mockResolvedValue(["team-1"]);

      expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: true });

      expect(spendInvite).toHaveBeenCalledWith(expect.anything(), { id: "inv-1", organizationId: "org-1" });
      expect(applyInviteGrants).toHaveBeenCalledWith(expect.anything(), {
        invite: spentInvite("owner"),
        userId: "u1",
        role: "owner",
      });
      expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
        teamMemberships: [{ teamId: "team-1", userId: "u1" }],
      });
    });

    test("keeps the role of a membership another acceptance created, in its teams too", async () => {
      vi.mocked(createMembership).mockResolvedValueOnce({
        userId: "u1",
        organizationId: "org-1",
        accepted: true,
        role: "owner",
      });

      expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: true });

      expect(createMembership).toHaveBeenCalledWith(
        "org-1",
        "u1",
        { role: "member", accepted: true },
        expect.objectContaining({ keepExisting: true })
      );
      expect(applyInviteGrants).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ userId: "u1", role: "owner" })
      );
    });

    test("spends nothing without an invite", async () => {
      expect(await provisionSsoUserMemberships(baseArgs)).toEqual({ inviteSpent: false });
      expect(spendInvite).not.toHaveBeenCalled();
      expect(applyInviteGrants).not.toHaveBeenCalled();
    });

    test("grants nothing, and does not retry, when the required invite is no longer valid", async () => {
      vi.mocked(spendInvite).mockRejectedValue(new InviteNoLongerValidError());

      expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: false });

      expect(spendInvite).toHaveBeenCalledTimes(1);
      expect(createMembership).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("keeps the role without the invite when SKIP_INVITE_FOR_SSO admits everyone anyway", async () => {
      vi.mocked(spendInvite).mockRejectedValue(new InviteNoLongerValidError());

      expect(await provisionSsoUserMemberships({ ...inviteArgs, assignToDefaultTeam: true })).toEqual({
        inviteSpent: false,
      });

      expect(createMembership).toHaveBeenCalledWith(
        "org-1",
        "u1",
        { role: "member", accepted: true },
        expect.anything()
      );
      expect(applyInviteGrants).not.toHaveBeenCalled();
    });

    test("retries a database failure while spending it", async () => {
      vi.mocked(spendInvite).mockRejectedValueOnce(new Error("db down"));

      expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: true });
      expect(spendInvite).toHaveBeenCalledTimes(2);
    });

    describe("when the answer to an attempt's commit was lost", () => {
      beforeEach(() => {
        const run = vi.mocked(prisma.$transaction).getMockImplementation() as unknown as (
          callback: unknown
        ) => Promise<unknown>;
        vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback: unknown) => {
          await run(callback);
          throw new Error("connection lost");
        });
        vi.mocked(applyInviteGrants).mockResolvedValue(["team-1"]);
      });

      test("only projects what it wrote, and reports the invite spent", async () => {
        expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: true });

        expect(spendInvite).toHaveBeenCalledTimes(1);
        expect(createMembership).toHaveBeenCalledTimes(1);
        expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org-1", "u1");
        expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
          teamMemberships: [{ teamId: "team-1", userId: "u1" }],
        });
      });

      test("does not report an invite spent that the attempt could not spend", async () => {
        vi.mocked(spendInvite).mockRejectedValue(new InviteNoLongerValidError());

        expect(await provisionSsoUserMemberships({ ...inviteArgs, assignToDefaultTeam: true })).toEqual({
          inviteSpent: false,
        });

        expect(createMembership).toHaveBeenCalledTimes(1);
        expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
          teamMemberships: [{ teamId: "team-123", userId: "u1" }],
        });
      });

      test("writes again when the attempt turns out to have rolled back", async () => {
        transactionStatus.status = "aborted";

        expect(await provisionSsoUserMemberships(inviteArgs)).toEqual({ inviteSpent: true });

        expect(spendInvite).toHaveBeenCalledTimes(2);
        expect(createMembership).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("useDefaultOrganization (ENG-2089)", () => {
    const defaultOrgArgs = {
      ...baseArgs,
      name: "Ada",
      organizationId: "default-org",
      useDefaultOrganization: true,
    } as Parameters<typeof provisionSsoUserMemberships>[0];

    test("uses the role ensureDefaultOrganization resolved instead of the hardcoded member", async () => {
      vi.mocked(ensureDefaultOrganization).mockResolvedValue({
        organizationId: "default-org",
        role: "manager",
      });
      await provisionSsoUserMemberships(defaultOrgArgs);
      expect(ensureDefaultOrganization).toHaveBeenCalledWith({ userId: "u1", userName: "Ada" });
      expect(createMembership).toHaveBeenCalledWith(
        "default-org",
        "u1",
        { role: "manager", accepted: true },
        expect.anything()
      );
      expect(reconcileOrganizationMembership).toHaveBeenCalledWith("default-org", "u1");
    });

    test("makes the sign-up that created the org its owner", async () => {
      vi.mocked(ensureDefaultOrganization).mockResolvedValue({
        organizationId: "default-org",
        role: "owner",
      });
      await provisionSsoUserMemberships(defaultOrgArgs);
      expect(createMembership).toHaveBeenCalledWith(
        "default-org",
        "u1",
        { role: "owner", accepted: true },
        expect.anything()
      );
    });

    // ENG-7097: the configured role is the operator's floor; an invite may raise it, never lower it.
    test("keeps the configured role when the invite's role is lower", async () => {
      vi.mocked(ensureDefaultOrganization).mockResolvedValue({
        organizationId: "default-org",
        role: "manager",
      });
      vi.mocked(spendInvite).mockResolvedValue(spentInvite("member"));
      await provisionSsoUserMemberships({ ...defaultOrgArgs, inviteId: "inv-1" });
      expect(createMembership).toHaveBeenCalledWith(
        "default-org",
        "u1",
        { role: "manager", accepted: true },
        expect.anything()
      );
    });

    test("raises the configured role to the invite's when the invite's is higher", async () => {
      vi.mocked(ensureDefaultOrganization).mockResolvedValue({
        organizationId: "default-org",
        role: "member",
      });
      vi.mocked(spendInvite).mockResolvedValue(spentInvite("owner"));
      await provisionSsoUserMemberships({ ...defaultOrgArgs, inviteId: "inv-1" });
      expect(createMembership).toHaveBeenCalledWith(
        "default-org",
        "u1",
        { role: "owner", accepted: true },
        expect.anything()
      );
    });

    test("falls back to the email local part when the IdP gave no name", async () => {
      await provisionSsoUserMemberships({ ...defaultOrgArgs, name: null });
      expect(ensureDefaultOrganization).toHaveBeenCalledWith({ userId: "u1", userName: "new" });
    });

    test("skips the org writes but still syncs analytics when the org cannot be resolved", async () => {
      vi.mocked(ensureDefaultOrganization).mockResolvedValue(null);
      await provisionSsoUserMemberships(defaultOrgArgs);
      expect(createMembership).not.toHaveBeenCalled();
      expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
      expect(createBrevoCustomer).toHaveBeenCalledWith({ id: "u1", email: "new@example.com" });
      expect(capturePostHogEvent).toHaveBeenCalledWith(
        "u1",
        "user_signed_up",
        expect.objectContaining({ invite_organization_id: null })
      );
    });

    test("is not consulted on the ordinary path, which still assigns member", async () => {
      await provisionSsoUserMemberships(baseArgs);
      expect(ensureDefaultOrganization).not.toHaveBeenCalled();
      expect(createMembership).toHaveBeenCalledWith(
        "org-1",
        "u1",
        { role: "member", accepted: true },
        expect.anything()
      );
    });
  });

  test("creates a default team membership when requested", async () => {
    await provisionSsoUserMemberships({ ...baseArgs, assignToDefaultTeam: true });
    expect(createDefaultTeamMembership).toHaveBeenCalledWith("u1", expect.anything());
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledWith({
      teamMemberships: [{ teamId: "team-123", userId: "u1" }],
    });
  });

  test("skips org writes when there is no organization but still syncs analytics", async () => {
    await provisionSsoUserMemberships({ ...baseArgs, organizationId: null });
    expect(createMembership).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
    expect(createBrevoCustomer).toHaveBeenCalledWith({ id: "u1", email: "new@example.com" });
    expect(capturePostHogEvent).toHaveBeenCalledWith(
      "u1",
      "user_signed_up",
      expect.objectContaining({ invite_organization_id: null })
    );
  });

  test("preserves existing alert settings and dedups the org in unsubscribedOrganizationIds", async () => {
    vi.mocked(prisma.$transaction).mockImplementationOnce(((cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        user: {
          findUnique: vi.fn().mockResolvedValue({
            notificationSettings: {
              alert: { weeklySummary: true },
              unsubscribedOrganizationIds: ["org-1", "org-2"],
            },
          }),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: "7" }]),
      })) as never);
    await provisionSsoUserMemberships(baseArgs); // baseArgs.organizationId === "org-1"
    expect(updateUser).toHaveBeenCalledWith(
      "u1",
      {
        notificationSettings: {
          alert: { weeklySummary: true },
          unsubscribedOrganizationIds: ["org-1", "org-2"], // org-1 deduped, org-2 + alert preserved
        },
      },
      expect.anything()
    );
  });
});

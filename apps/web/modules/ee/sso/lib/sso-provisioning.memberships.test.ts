import { constantsOverrides } from "./__mocks__/sso-provisioning-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE } from "@formbricks/types/errors";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { getIsFreshInstance } from "@/lib/instance/service";
import { createMembership } from "@/lib/membership/service";
import { capturePostHogEvent, identifyPostHogPerson } from "@/lib/posthog";
import { createBrevoCustomer } from "@/modules/auth/lib/brevo";
import { updateUser } from "@/modules/auth/lib/user";
import { resolveInviteMatch } from "@/modules/auth/signup/lib/invite";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { ensureDefaultOrganization } from "@/modules/ee/sso/lib/default-organization";
import { createDefaultTeamMembership } from "@/modules/ee/sso/lib/team";
import { gateSsoProvisioning, provisionSsoUserMemberships } from "./sso-provisioning";

const projectionFailed = {
  status: "failed",
  attempts: 1,
  code: "authzed_unavailable",
  retryable: true,
} as never;

describe("gateSsoProvisioning — personal email domain block (Cloud)", () => {
  const blockedEmail = "spammer@gmail.com";

  test("rejects a personal-domain SSO sign-up even when multi-org would otherwise bypass the gate", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true); // the check must run BEFORE this bypass
    expect(await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "" })).toEqual({
      action: "reject",
      reason: SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE,
    });
  });

  test("rejects a personal-domain SSO sign-up on a fresh instance too", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);
    expect(await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "" })).toEqual({
      action: "reject",
      reason: SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE,
    });
  });

  test("exempts a personal-domain sign-up backed by a valid matching invite", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    expect(
      await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "https://app.test/?token=t" })
    ).toEqual({
      action: "provision",
      organizationId: "org-1",
      assignToDefaultTeam: false,
      signupSource: "invite",
    });
  });

  test("blocks a personal-domain invite when SIGNUP_DOMAIN_CHECK_ON_INVITES is enabled", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    constantsOverrides.SIGNUP_DOMAIN_CHECK_ON_INVITES = true;
    // Kill-switch on: the invite exemption isn't consulted, so resolveInviteMatch is irrelevant.
    expect(
      await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "https://app.test/?token=t" })
    ).toEqual({ action: "reject", reason: SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE });
  });

  test("does not block a personal domain when not on Formbricks Cloud (self-hosted)", async () => {
    // IS_FORMBRICKS_CLOUD stays false (default); fresh instance so it provisions cleanly.
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);
    expect(await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "" })).toEqual({
      action: "provision",
      isBootstrapAdmin: true,
      wasFreshInstance: true,
      organizationId: null,
      assignToDefaultTeam: false,
      signupSource: "direct",
    });
  });

  test("allows a company-domain SSO sign-up on Cloud", async () => {
    constantsOverrides.IS_FORMBRICKS_CLOUD = true;
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    expect(await gateSsoProvisioning({ email: "person@acme-corp.com", callbackUrl: "" })).toEqual({
      action: "provision",
      isBootstrapAdmin: false,
      organizationId: null,
      assignToDefaultTeam: false,
      signupSource: "direct",
    });
  });
});

describe("provisionSsoUserMemberships", () => {
  const baseArgs = {
    userId: "u1",
    email: "new@example.com",
    provider: "google",
    organizationId: "org-1" as string | null,
    assignToDefaultTeam: false,
    signupSource: "direct",
  } as Parameters<typeof provisionSsoUserMemberships>[0];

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
  test("gives the new member the gate's token-validated invite role", async () => {
    await provisionSsoUserMemberships({ ...baseArgs, signupSource: "invite", inviteRole: "manager" });
    expect(createMembership).toHaveBeenCalledWith(
      "org-1",
      "u1",
      { role: "manager", accepted: true },
      expect.anything()
    );
  });

  test("lets an invite set a restricted role on the ordinary path, where member is only a default", async () => {
    await provisionSsoUserMemberships({ ...baseArgs, signupSource: "invite", inviteRole: "billing" });
    expect(createMembership).toHaveBeenCalledWith(
      "org-1",
      "u1",
      { role: "billing", accepted: true },
      expect.anything()
    );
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
      await provisionSsoUserMemberships({ ...defaultOrgArgs, inviteRole: "member" });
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
      await provisionSsoUserMemberships({ ...defaultOrgArgs, inviteRole: "owner" });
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

  test("logs (does not throw) when assignment fails on every attempt, and still syncs analytics", async () => {
    vi.mocked(createMembership).mockRejectedValue(new Error("db down"));
    await expect(provisionSsoUserMemberships(baseArgs)).resolves.toBeUndefined();
    expect(createMembership).toHaveBeenCalledTimes(2); // initial + one retry
    expect(reconcileOrganizationMembership).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(createBrevoCustomer).toHaveBeenCalled();
    expect(capturePostHogEvent).toHaveBeenCalled();
  });

  test("retries once and succeeds without logging an error", async () => {
    vi.mocked(createMembership)
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue(undefined as never);
    await provisionSsoUserMemberships(baseArgs);
    expect(createMembership).toHaveBeenCalledTimes(2);
    expect(reconcileOrganizationMembership).toHaveBeenCalledWith("org-1", "u1");
    expect(logger.error).not.toHaveBeenCalled();
  });

  // ENG-7097: once the membership is committed, a retry must not write the role again, or it would
  // undo a role change an administrator made between the attempts.
  test("retries only the projection when it fails after the membership committed", async () => {
    vi.mocked(createMembership).mockResolvedValue(undefined as never);
    vi.mocked(reconcileOrganizationMembership).mockResolvedValueOnce(projectionFailed);
    await provisionSsoUserMemberships(baseArgs);
    expect(createMembership).toHaveBeenCalledTimes(1);
    expect(reconcileOrganizationMembership).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test("logs once when the projection fails on every attempt, without rewriting the membership", async () => {
    vi.mocked(createMembership).mockResolvedValue(undefined as never);
    vi.mocked(reconcileOrganizationMembership).mockResolvedValue(projectionFailed);
    await expect(provisionSsoUserMemberships(baseArgs)).resolves.toBeUndefined();
    expect(createMembership).toHaveBeenCalledTimes(1);
    expect(reconcileOrganizationMembership).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: expect.any(String) }),
      "SSO provisioning: failed to project new SSO user's organization membership"
    );
  });

  test("retries when the default-team projection reports a failure", async () => {
    vi.mocked(createMembership).mockResolvedValue(undefined as never);
    vi.mocked(reconcileTeamWorkspaceRelationships).mockResolvedValueOnce(projectionFailed);
    await provisionSsoUserMemberships({ ...baseArgs, assignToDefaultTeam: true });
    expect(createMembership).toHaveBeenCalledTimes(1);
    expect(reconcileTeamWorkspaceRelationships).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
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

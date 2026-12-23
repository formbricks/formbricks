import { baseArgs, constantsOverrides } from "./__mocks__/sso-provisioning-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { reconcileOrganizationMembership } from "@/lib/authzed/organization-membership";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { getIsFreshInstance } from "@/lib/instance/service";
import { createMembership } from "@/lib/membership/service";
import { capturePostHogEvent } from "@/lib/posthog";
import { createBrevoCustomer } from "@/modules/auth/lib/brevo";
import { resolveInviteMatch } from "@/modules/auth/signup/lib/invite";
import { getAccessControlPermission, getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { getFirstOrganization } from "@/modules/ee/sso/lib/organization";
import { getOrganizationByTeamId } from "@/modules/ee/sso/lib/team";
import { gateSsoProvisioning, provisionSsoUserMemberships } from "./sso-provisioning";

const projectionFailed = {
  status: "failed",
  attempts: 1,
  code: "authzed_unavailable",
  retryable: true,
} as never;

describe("gateSsoProvisioning — bypass branches", () => {
  // ENG-2247: fresh AND single-org, so freshness is what admits this sign-up — the row carries the
  // single-use bootstrap marker, and a second concurrent SSO sign-up loses on the unique index.
  test("fresh instance bypasses all gates, assigns no org, and marks the bootstrap admin", async () => {
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "provision",
      isBootstrapAdmin: true,
      wasFreshInstance: true,
      organizationId: null,
      assignToDefaultTeam: false,
      signupSource: "direct",
    });
  });

  // ENG-7313: a fresh instance under a multi-org licence is still fresh, so the first SSO user must
  // record setup even though `admitsAsBootstrapAdmin` is false there.
  test("a fresh multi-org instance carries wasFreshInstance without the bootstrap marker", async () => {
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);

    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "provision",
      isBootstrapAdmin: false,
      wasFreshInstance: true,
      organizationId: null,
      assignToDefaultTeam: false,
      signupSource: "direct",
    });
  });

  // ENG-2247: multi-org admits everyone through this branch, so freshness is incidental and the marker
  // must NOT be stamped — doing so would make the second SSO account ever created fail on the index.
  test("multi-org bypasses all gates and assigns no org, without marking a bootstrap admin", async () => {
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "provision",
      isBootstrapAdmin: false,
      organizationId: null,
      assignToDefaultTeam: false,
      signupSource: "direct",
    });
  });

  // ENG-7313: the DEFAULT_ORGANIZATION_ID route would create that organization with the first IdP account
  // as owner, so on a fresh instance with SETUP_TOKEN set it is refused like every other SSO claim.
  test("SETUP_TOKEN also blocks the DEFAULT_ORGANIZATION_ID route on a fresh instance", async () => {
    constantsOverrides.SETUP_TOKEN = "0123456789abcdef-setup-token";
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "org-default";
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);

    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "reject",
      reason: "no_organization_found",
    });
  });

  test("DEFAULT_ORGANIZATION_ID still provisions once the instance is set up, with SETUP_TOKEN set", async () => {
    constantsOverrides.SETUP_TOKEN = "0123456789abcdef-setup-token";
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "org-default";

    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toMatchObject({
      action: "provision",
      organizationId: "org-default",
    });
  });

  // ENG-7313: SSO has no form to carry the setup token, so with one configured the SSO route is not a
  // way to claim a fresh instance. The user sees "no organization"; the log names the real cause.
  test("a fresh instance with SETUP_TOKEN configured is not claimable through SSO", async () => {
    constantsOverrides.SETUP_TOKEN = "0123456789abcdef-setup-token";
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);

    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "reject",
      reason: "no_organization_found",
    });
    expect(getIsFreshInstance).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { reason: "setup_token_required" },
      expect.stringContaining("SETUP_TOKEN is set")
    );
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(constantsOverrides.SETUP_TOKEN);
  });
});

describe("gateSsoProvisioning — DEFAULT_ORGANIZATION_ID (ENG-2089)", () => {
  test("provisions into the configured org without an invite, deferring creation to the write phase", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    constantsOverrides.SKIP_INVITE_FOR_SSO = false;
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "provision",
      organizationId: "default-org",
      assignToDefaultTeam: false,
      signupSource: "direct",
      useDefaultOrganization: true,
    });
    // No invite was consulted, and no org was resolved from the database — that is the whole point of
    // the env var, and what regressed: without it these gates rejected the sign-up.
    expect(resolveInviteMatch).not.toHaveBeenCalled();
    expect(getFirstOrganization).not.toHaveBeenCalled();
  });

  test("wins over multi-org, which would otherwise assign no org at all", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(true);
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" });
    expect(decision).toMatchObject({ action: "provision", organizationId: "default-org" });
  });

  test("wins over a fresh instance, which would otherwise assign no org at all", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    vi.mocked(getIsFreshInstance).mockResolvedValue(true);
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" });
    expect(decision).toMatchObject({
      action: "provision",
      organizationId: "default-org",
      wasFreshInstance: true,
    });
  });

  test("does not also join DEFAULT_TEAM_ID's team, which may belong to another org", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    constantsOverrides.DEFAULT_TEAM_ID = "team-123";
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" });
    expect(decision).toMatchObject({ assignToDefaultTeam: false });
  });

  test("carries the invite signup source when the callback URL has a token", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    const decision = await gateSsoProvisioning({
      email: "a@b.com",
      callbackUrl: "/auth/signup?token=abc",
    });
    expect(decision).toMatchObject({ signupSource: "invite" });
  });
});

describe("gateSsoProvisioning — rejects", () => {
  test("skip-invite without DEFAULT_TEAM_ID is rejected", async () => {
    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    constantsOverrides.DEFAULT_TEAM_ID = undefined;
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "reject",
      reason: "missing_default_team_id",
    });
  });

  test("invite required but missing callback URL is rejected", async () => {
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "reject",
      reason: "missing_callback_url",
    });
  });

  test("signin source without an invite token is rejected", async () => {
    expect(
      await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?source=signin" })
    ).toEqual({ action: "reject", reason: "signin_without_invite_token" });
  });

  test("invite token email mismatch is rejected", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("email_mismatch");
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?token=t" })).toEqual(
      { action: "reject", reason: "invite_email_mismatch" }
    );
  });

  test("invalid/expired invite token is rejected", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("invalid_or_expired");
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?token=t" })).toEqual(
      { action: "reject", reason: "invalid_invite_token" }
    );
  });

  test("a callback URL without a token is rejected", async () => {
    // "not-a-url" resolves against WEBAPP_URL to a tokenless URL → resolveInviteMatch sees no token.
    vi.mocked(resolveInviteMatch).mockResolvedValue("missing");
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "not-a-url" })).toEqual({
      action: "reject",
      reason: "invite_token_validation_error",
    });
  });

  test("an unverifiable invite token is rejected", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("verification_error");
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?token=t" })).toEqual(
      { action: "reject", reason: "invite_token_validation_error" }
    );
  });

  test("no resolvable organization is rejected", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(getFirstOrganization).mockResolvedValue(null);
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?token=t" })).toEqual(
      { action: "reject", reason: "no_organization_found" }
    );
  });

  test("access control denied without a callback URL is rejected", async () => {
    constantsOverrides.SKIP_INVITE_FOR_SSO = true; // skip-invite path reaches org resolution with empty callbackUrl
    constantsOverrides.DEFAULT_TEAM_ID = "team-123";
    vi.mocked(getAccessControlPermission).mockResolvedValue(false);
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" })).toEqual({
      action: "reject",
      reason: "insufficient_role_permissions",
    });
  });
});

describe("gateSsoProvisioning — provisions", () => {
  test("skip-invite with DEFAULT_TEAM_ID provisions into the default team's org", async () => {
    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    constantsOverrides.DEFAULT_TEAM_ID = "team-123";
    const result = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" });
    expect(getOrganizationByTeamId).toHaveBeenCalledWith("team-123");
    expect(getFirstOrganization).not.toHaveBeenCalled();
    expect(result).toEqual({
      action: "provision",
      organizationId: "org-1",
      assignToDefaultTeam: true,
      signupSource: "direct",
    });
  });

  test("a valid invite provisions into the first org with invite source", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      organizationId: "org-1",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const result = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "https://app.test/?token=t" });
    expect(getFirstOrganization).toHaveBeenCalled();
    expect(result).toEqual({
      action: "provision",
      organizationId: "org-1",
      assignToDefaultTeam: false,
      signupSource: "invite",
      inviteId: "inv-1",
    });
  });
});

describe("provisionSsoUserMemberships", () => {
  test("logs (does not throw) when assignment fails on every attempt, and still syncs analytics", async () => {
    vi.mocked(createMembership).mockRejectedValue(new Error("db down"));
    await expect(provisionSsoUserMemberships(baseArgs)).resolves.toEqual({ inviteSpent: false });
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
    await expect(provisionSsoUserMemberships(baseArgs)).resolves.toEqual({ inviteSpent: false });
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
});

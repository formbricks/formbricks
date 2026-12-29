import { constantsOverrides, openFreshInstance } from "./__mocks__/sso-provisioning-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { SIGNUP_EMAIL_DOMAIN_BLOCKED_ERROR_CODE } from "@formbricks/types/errors";
import { getIsFreshInstance } from "@/lib/instance/service";
import { verifyInviteToken } from "@/lib/jwt";
import { resolveInviteMatch } from "@/modules/auth/signup/lib/invite";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { gateSsoProvisioning } from "./sso-provisioning";

// ENG-7097: the invite reaches the write phase only through a valid invite token, never through
// an email match, because the IdP may assert an email it does not vouch for.
describe("gateSsoProvisioning — invite", () => {
  const inviteCallback = "/invite?token=tok";

  test("carries the invite whose token the callback URL holds", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      organizationId: "org-1",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const decision = await gateSsoProvisioning({ email: "A@b.com", callbackUrl: inviteCallback });
    expect(verifyInviteToken).toHaveBeenCalledWith("tok");
    expect(prisma.invite.findUnique).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      select: { organizationId: true, expiresAt: true },
    });
    expect(decision).toMatchObject({
      action: "provision",
      organizationId: "org-1",
      inviteId: "inv-1",
    });
  });

  test("ignores an invite that belongs to another organization", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      organizationId: "other-org",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });
    expect(decision).toMatchObject({ action: "provision" });
    expect(decision).not.toHaveProperty("inviteId");
  });

  // Validated a moment earlier in the same gate, so it was revoked or ran out in between.
  const goneInvites = [
    ["revoked", null],
    ["expired", { organizationId: "org-1", expiresAt: new Date(Date.now() - 60_000) }],
  ] as const;

  test.each(goneInvites)("rejects the sign-up when its required invite was just %s", async (_, invite) => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(prisma.invite.findUnique).mockResolvedValue(invite as never);
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback })).toEqual({
      action: "reject",
      reason: "invalid_invite_token",
    });
  });

  test("rejects the sign-up when its required invite's token stopped verifying since", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(verifyInviteToken).mockImplementation(() => {
      throw new Error("jwt expired");
    });
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback })).toEqual({
      action: "reject",
      reason: "invalid_invite_token",
    });
  });

  test.each(goneInvites)("provisions without a %s invite when none is required", async (_, invite) => {
    vi.mocked(prisma.invite.findUnique).mockResolvedValue(invite as never);

    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    const skipInvite = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    const defaultOrganization = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });

    for (const decision of [skipInvite, defaultOrganization]) {
      expect(decision).toMatchObject({ action: "provision" });
      expect(decision).not.toHaveProperty("inviteId");
    }
  });

  test("ignores a token issued for another email", async () => {
    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    vi.mocked(verifyInviteToken).mockReturnValue({ inviteId: "inv-1", email: "someone@else.com" });
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });
    expect(decision).toMatchObject({ action: "provision" });
    expect(decision).not.toHaveProperty("inviteId");
    expect(prisma.invite.findUnique).not.toHaveBeenCalled();
  });

  test("keeps the default role and still provisions when the token cannot be read", async () => {
    constantsOverrides.SKIP_INVITE_FOR_SSO = true;
    vi.mocked(verifyInviteToken).mockImplementation(() => {
      throw new Error("bad token");
    });
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });
    expect(decision).toMatchObject({ action: "provision" });
    expect(decision).not.toHaveProperty("inviteId");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errName: expect.any(String) }),
      "SSO provisioning: could not read the sign-up's invite token"
    );
  });

  // A valid billing invite must not land as member just because the lookup failed: the invite page
  // keeps an existing role, so nothing would correct it later. Rejecting lets the user sign in again.
  test("rejects the sign-up when the invite cannot be looked up", async () => {
    vi.mocked(resolveInviteMatch).mockResolvedValue("valid");
    vi.mocked(prisma.invite.findUnique).mockRejectedValue(new Error("db down"));
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback })).toEqual({
      action: "reject",
      reason: "invite_token_validation_error",
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errName: expect.any(String) }),
      "SSO provisioning: could not look up the sign-up's invite"
    );
  });

  test("rejects the sign-up when the invite cannot be looked up with DEFAULT_ORGANIZATION_ID set", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    vi.mocked(prisma.invite.findUnique).mockRejectedValue(new Error("db down"));
    expect(await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback })).toEqual({
      action: "reject",
      reason: "invite_token_validation_error",
    });
  });

  // The reported escalation: an identity whose email the IdP does not vouch for, signing up without
  // an invite link while an owner invite for that email is pending, used to become owner.
  test("carries no invite without a token, even with DEFAULT_ORGANIZATION_ID set", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: "" });
    expect(decision).not.toHaveProperty("inviteId");
    expect(prisma.invite.findUnique).not.toHaveBeenCalled();
  });

  test("carries a valid invite with DEFAULT_ORGANIZATION_ID set", async () => {
    constantsOverrides.DEFAULT_ORGANIZATION_ID = "default-org";
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      organizationId: "default-org",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const decision = await gateSsoProvisioning({ email: "a@b.com", callbackUrl: inviteCallback });
    expect(decision).toMatchObject({
      useDefaultOrganization: true,
      inviteId: "inv-1",
    });
  });
});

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
    const setupProof = await openFreshInstance();
    expect(await gateSsoProvisioning({ email: blockedEmail, callbackUrl: "", setupProof })).toEqual({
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

import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as postSignup } from "@/app/api/internal/signups/route";
import { flushAfter } from "@/integration/after";
import { postToPreLoginRoute } from "@/integration/pre-login-routes";
import { resetDb } from "@/integration/reset-db";
import { createInviteToken } from "@/lib/jwt";
import { subscribeUserToMailingList } from "@/modules/ee/mailing/lib/mailing-subscription";
import { sendInviteAcceptedEmail, sendVerificationLinkEmail } from "@/modules/email";

/**
 * The reported ENG-2091 user signs in with Azure, so the account they already had is SSO-only: an
 * `identityProvider` of `azuread` and NO credential account, therefore no password to verify against.
 *
 * That matters because the duplicate detection this fix relies on reads the id Better Auth returns from
 * `signUpEmail`. The rest of the suite exercises credential accounts; this file pins the SSO-only shape,
 * which reaches `signUpEmail`'s duplicate branch by a different route (the user row exists but has no
 * `credential` account row).
 */

vi.mock("next/headers", () => ({
  cookies: vi.fn(() =>
    Promise.resolve({ get: () => undefined, set: () => undefined, delete: () => undefined })
  ),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}));

// `after()` needs a Next request scope. Sign-up defers the verification send and all new-account work
// to it (ENG-7094), so the suite flushes it after each call, as a finished request would.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

/**
 * Cloud-shaped instance: public sign-up open and multi-org licensed. That is the environment ENG-2091
 * was reported in, and stating it here does two things. It satisfies the closed-instance gate added in
 * #8681 — these are the only uninvited sign-ups in the suite, and the DB is not empty, so the
 * fresh-instance branch that lets them through elsewhere does not apply. And it makes the
 * organization assertions meaningful: with multi-org off, `handleOrganizationCreation` returns early
 * and "no organization was created" would pass whether or not the fix is present.
 */
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  SIGNUP_ENABLED: true,
}));

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsMultiOrgEnabled: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/modules/ee/mailing/lib/mailing-subscription", () => ({
  subscribeUserToMailingList: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>();
  return { ...actual, queueAuditEventBackground: vi.fn().mockResolvedValue(undefined) };
});

/** The sign-up form's request, through the real `POST /api/internal/signups`. */
const createSignup = (body: Record<string, unknown>) =>
  postToPreLoginRoute(postSignup, "/api/internal/signups", body);

const SSO_EMAIL = "azure.person@corporate-example.com";

/** An SSO-provisioned user: verified by the IdP, no credential account, so no password exists. */
const seedSsoUser = async () =>
  prisma.user.create({
    data: {
      name: "Azure Person",
      email: SSO_EMAIL,
      emailVerified: true,
      identityProvider: "azuread",
      identityProviderAccountId: "azure-object-id-123",
    },
  });

const seedInviteFor = async (email: string) => {
  const organization = await prisma.organization.create({ data: { name: "Corporate Example" } });
  const inviter = await prisma.user.create({
    data: { name: "Inviter", email: "owner@corporate-example.com" },
  });
  const invite = await prisma.invite.create({
    data: {
      email,
      organizationId: organization.id,
      creatorId: inviter.id,
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });
  return {
    inviteToken: createInviteToken(invite.id, invite.email, { expiresIn: "7d" }),
    organizationId: organization.id,
  };
};

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe("invite sign-up when the existing account is SSO-only (real Postgres)", () => {
  test("is detected as already-existing, and nothing is written to the SSO account", async () => {
    const ssoUser = await seedSsoUser();
    const { inviteToken, organizationId } = await seedInviteFor(SSO_EMAIL);
    // No credential account for this user — the precondition that distinguishes this from the
    // password-account cases covered elsewhere.
    expect(await prisma.account.count({ where: { userId: ssoUser.id } })).toBe(0);
    vi.clearAllMocks();

    const result = await createSignup({
      name: "Azure Person",
      email: SSO_EMAIL,
      password: "SomePassword1!",
      inviteToken,
    });
    await flushAfter();

    // Same indistinguishable response as the credential case (ENG-2099).
    expect(result.data).toEqual({ success: true, emailToken: expect.any(String) });
    expect(sendVerificationLinkEmail).not.toHaveBeenCalled();

    // Critically: no credential account may be created for an SSO-only user by an unauthenticated
    // caller — that would attach a password to an account the caller does not own.
    expect(await prisma.account.count({ where: { userId: ssoUser.id } })).toBe(0);

    // And none of the post-creation side effects touch the account.
    expect(await prisma.membership.count({ where: { organizationId, userId: ssoUser.id } })).toBe(0);
    expect(await prisma.invite.count({ where: { email: SSO_EMAIL } })).toBe(1);
    expect(sendInviteAcceptedEmail).not.toHaveBeenCalled();
    expect(subscribeUserToMailingList).not.toHaveBeenCalled();

    // The IdP-attested verification state and provider are untouched.
    const after = await prisma.user.findUnique({ where: { id: ssoUser.id } });
    expect(after?.emailVerified).toBe(true);
    expect(after?.identityProvider).toBe("azuread");
    expect(after?.password).toBeNull();
  });

  test("a plain sign-up with an SSO address creates nothing either", async () => {
    const ssoUser = await seedSsoUser();
    const orgsBefore = await prisma.organization.count();
    vi.clearAllMocks();

    const result = await createSignup({
      name: "Impersonator",
      email: SSO_EMAIL,
      password: "AttackerPassword1!",
    });
    await flushAfter();

    // Enumeration-safe: no invite, so the generic screen — identical to a brand-new address.
    expect(result.data).toEqual({ success: true, emailToken: expect.any(String) });
    expect(await prisma.account.count({ where: { userId: ssoUser.id } })).toBe(0);
    expect(await prisma.organization.count()).toBe(orgsBefore);
    expect(await prisma.membership.count({ where: { userId: ssoUser.id } })).toBe(0);
  });
});

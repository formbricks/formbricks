import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as postPasswordResetRequest } from "@/app/api/internal/password-reset-requests/route";
import { flushAfter } from "@/integration/after";
import { postToPreLoginRoute } from "@/integration/pre-login-routes";
import { resetDb } from "@/integration/reset-db";
import { hashSecret } from "@/lib/crypto";
import { auth } from "@/modules/auth/lib/auth";
import { getIsSsoEnabled } from "@/modules/ee/license-check/lib/utils";
import { sendPasswordResetLinkEmail, sendSsoSignInHintEmail } from "@/modules/email";

/**
 * ENG-3262 at the route boundary: real `POST /api/internal/password-reset-requests` → real Postgres → real Better Auth, with
 * only the mailer captured.
 *
 * The provider names come from `Account` rows, so this is what proves the query, the legacy-id
 * normalization and the routing between "reset link" and "SSO hint" agree on rows stored the way
 * production stores them. The action answers `{ success: true }` either way, so every test asserts on
 * which mail went out.
 */

// No Next request scope under vitest; the action reads headers for rate limiting and for Better Auth.
// `after()` needs a Next request scope; this suite drives code that defers work with it (ENG-3639).
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => Promise.resolve({ get: () => undefined, delete: () => undefined })),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}));

// Pinned rather than inherited from `.env`: either reset flag at its other value routes every user away
// from the branch under test, and a provider the login page does not offer is left out of the mail — so
// without this the suite would pass or fail on the developer's env instead of the code.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  PASSWORD_RESET_DISABLED: false,
  EMAIL_AUTH_ENABLED: true,
  AZURE_OAUTH_ENABLED: true,
  GOOGLE_OAUTH_ENABLED: true,
}));

// The SSO buttons are licence-gated; there is no licence in this environment.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSsoEnabled: vi.fn().mockResolvedValue(true),
  getIsSamlSsoEnabled: vi.fn().mockResolvedValue(true),
}));

/** Send the request and let its after-response work finish, as a real request would. */

/** The forgot-password form's request, through the real `POST /api/internal/password-reset-requests`. */
const forgotPassword = (body: { email: string }) =>
  postToPreLoginRoute(postPasswordResetRequest, "/api/internal/password-reset-requests", body);

const requestReset = async (email: string) => {
  const result = await forgotPassword({ email });
  await flushAfter();
  return result;
};

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>();
  return { ...actual, queueAuditEventBackground: vi.fn().mockResolvedValue(undefined) };
});

const SSO_EMAIL = "silvija@corporate-example.com";

/** An SSO-provisioned user: an `azuread` account row and no credential row, so no password exists. */
const seedSsoUser = async (extraProviders: string[] = []) =>
  prisma.user.create({
    data: {
      name: "Silvija",
      email: SSO_EMAIL,
      emailVerified: true,
      locale: "nl-NL",
      identityProvider: "azuread",
      identityProviderAccountId: "azure-object-id-123",
      accounts: {
        create: ["azuread", ...extraProviders].map((provider) => ({
          type: "oauth",
          provider,
          providerAccountId: `${provider}-subject`,
        })),
      },
    },
  });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  // `clearAllMocks` keeps an implementation a test set, so the licence is put back explicitly.
  vi.mocked(getIsSsoEnabled).mockResolvedValue(true);
});

/** The token in the reset link the one reset mail sent in this test carried. */
const mailedResetToken = () => {
  const link = vi.mocked(sendPasswordResetLinkEmail).mock.calls[0]?.[0].verifyLink ?? "";
  return /\/reset-password\/([^?]+)/.exec(link)?.[1] ?? null;
};

describe("POST /api/internal/password-reset-requests for an account without a password (real Postgres + Better Auth)", () => {
  test("mails an SSO-only user which provider to sign in with, and no reset link", async () => {
    await seedSsoUser();

    const result = await requestReset(SSO_EMAIL);

    expect(result.status).toBe(204);
    expect(sendSsoSignInHintEmail).toHaveBeenCalledExactlyOnceWith({
      email: SSO_EMAIL,
      locale: "nl-NL",
      providerNames: ["Microsoft"],
    });
    expect(sendPasswordResetLinkEmail).not.toHaveBeenCalled();
  });

  test("names every provider linked to the account, including a legacy `azure-ad` row only once", async () => {
    await seedSsoUser(["google", "azure-ad"]);

    await requestReset(SSO_EMAIL);

    expect(vi.mocked(sendSsoSignInHintEmail).mock.calls[0]?.[0].providerNames).toEqual([
      "Microsoft",
      "Google",
    ]);
  });

  test("sends a password user their reset link and no hint", async () => {
    // The control: without it, routing every user to the hint would leave the tests above green.
    await auth.api.signUpEmail({
      body: { email: "alice@corporate-example.com", password: "Passw0rd!", name: "Alice" },
    });

    await requestReset("alice@corporate-example.com");

    expect(sendPasswordResetLinkEmail).toHaveBeenCalledOnce();
    expect(sendSsoSignInHintEmail).not.toHaveBeenCalled();
  });

  test("sends nothing for an address that belongs to no account", async () => {
    const result = await requestReset("nobody@corporate-example.com");

    expect(result.status).toBe(204);
    expect(sendSsoSignInHintEmail).not.toHaveBeenCalled();
    expect(sendPasswordResetLinkEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/password-reset-requests follows the SSO sign-in rule (ENG-2590)", () => {
  test("case 1: an SSO user with a password gets the hint while their provider is offered", async () => {
    // The password cannot sign them in, so a reset link would only set one they cannot use.
    const user = await seedSsoUser();
    await prisma.account.create({
      data: {
        userId: user.id,
        type: "credential",
        provider: "credential",
        providerAccountId: user.id,
        password: await hashSecret("Old-Password-1", 4),
      },
    });

    await requestReset(SSO_EMAIL);

    expect(sendSsoSignInHintEmail).toHaveBeenCalledOnce();
    expect(sendPasswordResetLinkEmail).not.toHaveBeenCalled();
  });

  test("case 2: an SSO user who never had a password gets a working reset link while SSO is unavailable", async () => {
    vi.mocked(getIsSsoEnabled).mockResolvedValue(false);
    const user = await seedSsoUser();

    await requestReset(SSO_EMAIL);

    expect(sendSsoSignInHintEmail).not.toHaveBeenCalled();
    const token = mailedResetToken();
    expect(token).toBeTruthy();

    // The link sets a password where there was none: Better Auth creates the credential account.
    await auth.api.resetPassword({ body: { token: token ?? "", newPassword: "New-Passw0rd-123!" } });

    const credential = await prisma.account.findUnique({
      where: { provider_providerAccountId: { provider: "credential", providerAccountId: user.id } },
      select: { password: true },
    });
    expect(credential?.password).toBeTruthy();
    // And the new password signs them in while SSO stays unavailable: they are not locked out.
    const signIn = await auth.api.signInEmail({ body: { email: SSO_EMAIL, password: "New-Passw0rd-123!" } });
    expect(signIn.user.email).toBe(SSO_EMAIL);
  });

  test("case 3: the hint comes back once SSO is available again", async () => {
    await seedSsoUser();
    vi.mocked(getIsSsoEnabled).mockResolvedValue(false);
    await requestReset(SSO_EMAIL);
    expect(sendPasswordResetLinkEmail).toHaveBeenCalledOnce();

    vi.mocked(getIsSsoEnabled).mockResolvedValue(true);
    await requestReset(SSO_EMAIL);

    expect(sendSsoSignInHintEmail).toHaveBeenCalledOnce();
    expect(sendPasswordResetLinkEmail).toHaveBeenCalledOnce();
  });

  test("sends a deactivated user nothing", async () => {
    const user = await seedSsoUser();
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });

    await requestReset(SSO_EMAIL);

    expect(sendSsoSignInHintEmail).not.toHaveBeenCalled();
    expect(sendPasswordResetLinkEmail).not.toHaveBeenCalled();
  });
});

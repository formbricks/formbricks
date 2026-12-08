import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { completePasswordResetOperation } from "@/app/api/internal/password-resets/lib/operations";
import { requestPasswordResetToken } from "@/integration/password-reset";
import { resetDb } from "@/integration/reset-db";
import { InvalidEmailChangeTokenError, createEmailChangeToken, verifyEmailChangeToken } from "@/lib/jwt";
import { auth } from "@/modules/auth/lib/auth";
import { sendPasswordResetLinkEmail } from "@/modules/email";

/**
 * ENG-2440. An email-change token is bound to the user's credential `Account.updatedAt`
 * (`getEmailChangeCredentialFingerprint` in `lib/jwt.ts`), on the assumption that every password write
 * Better Auth makes bumps that column and nothing else a signed-in user does touches it. `jwt.test.ts`
 * mocks Prisma, so it cannot see that assumption break: a Better Auth upgrade that writes the password
 * without `@updatedAt`, or that starts touching the row on sign-in, would land on a green unit suite. These
 * cases run the real reset and sign-in against real Postgres, and read the token back the way the
 * email-change verification route does.
 *
 * Out of scope: the first sign-in on a legacy credential row with a NULL `issuer` also moves `updatedAt`,
 * because `credential-issuer-heal.ts` fills the column in. That fails closed (the user re-requests the
 * change), and rows created today carry their issuer from the start, as this suite's user does.
 */

// `after()` needs a Next request scope; the reset-request route mails from one (ENG-3639).
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined, delete: () => undefined })),
  headers: vi.fn(async () => new Headers()),
}));

// Pin the flags the reset routes gate on, so the suite does not depend on the developer's `.env`.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  PASSWORD_RESET_DISABLED: false,
  EMAIL_AUTH_ENABLED: true,
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>();
  return { ...actual, queueAuditEventBackground: vi.fn(async () => undefined) };
});

const EMAIL = "email-change-binding@example.com";
const NEW_EMAIL = "email-change-target@example.com";
const PASSWORD = "Email-Change-Passw0rd!";
const NEW_PASSWORD = "Email-Change-N3w-Passw0rd!";

let userId: string;

/** Resets the password the way a user does: the forgot-password route, the mailed link, the reset route. */
const resetPassword = async (newPassword: string): Promise<void> => {
  const token = await requestPasswordResetToken(EMAIL);

  const response = await completePasswordResetOperation({
    body: { token, password: newPassword },
    requestId: "req_reset",
  });
  expect(response.status).toBe(204);
};

/** The credential row's `updatedAt`, read with the same filter the fingerprint uses. */
const credentialUpdatedAt = async (): Promise<Date> =>
  (
    await prisma.account.findFirstOrThrow({
      where: { provider: "credential", providerAccountId: userId },
      select: { updatedAt: true },
    })
  ).updatedAt;

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  vi.mocked(sendPasswordResetLinkEmail).mockResolvedValue(true);

  const { user } = await auth.api.signUpEmail({
    body: { email: EMAIL, password: PASSWORD, name: "Binding" },
  });
  // Sign-in requires a verified address; that gate is not what this suite is about.
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  userId = user.id;
});

describe("email-change token binding to the credential account (real Better Auth + Postgres)", () => {
  test("a pending token verifies while nothing has touched the credential", async () => {
    const token = await createEmailChangeToken(userId, NEW_EMAIL);

    await expect(verifyEmailChangeToken(token)).resolves.toEqual({ id: userId, email: NEW_EMAIL });
  });

  test("a real password reset invalidates a pending token", async () => {
    const token = await createEmailChangeToken(userId, NEW_EMAIL);
    const before = await credentialUpdatedAt();

    await resetPassword(NEW_PASSWORD);

    // The premise the binding rests on: the reset moved the column, not just the hash.
    expect((await credentialUpdatedAt()).getTime()).toBeGreaterThan(before.getTime());
    // The stale-binding refusal specifically, not "user has no credential account", which a reset that
    // replaced the row would also throw.
    await expect(verifyEmailChangeToken(token)).rejects.toThrow(
      new InvalidEmailChangeTokenError("Email change token is no longer valid")
    );
  });

  test("a real sign-in leaves a pending token valid", async () => {
    const token = await createEmailChangeToken(userId, NEW_EMAIL);
    const before = await credentialUpdatedAt();

    const signIn = await auth.api.signInEmail({ body: { email: EMAIL, password: PASSWORD } });
    expect(signIn.user.id).toBe(userId);

    expect(await credentialUpdatedAt()).toEqual(before);
    await expect(verifyEmailChangeToken(token)).resolves.toEqual({ id: userId, email: NEW_EMAIL });
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { completePasswordResetOperation } from "@/app/api/internal/password-resets/lib/operations";
import { requestPasswordResetToken } from "@/integration/password-reset";
import { resetDb } from "@/integration/reset-db";
import { auth } from "@/modules/auth/lib/auth";
import { sendPasswordResetLinkEmail } from "@/modules/email";

/**
 * ENG-3258 against real Postgres + real Better Auth: a credential `Account` row whose `issuer` is NULL,
 * the shape a 1.6 pod writes during a rolling upgrade, and the shape Better Auth 1.7.7 itself writes now.
 * 1.7.0 filtered its credential lookup on `issuer`, so a NULL one was invisible to it. 1.7.7 no longer
 * reads the column, so every flow below must work with or without it; the heal hook stays only so a
 * rollback to 1.7.0 still finds the row.
 */

// `after()` needs a Next request scope; this suite drives code that defers work with it (ENG-3639).
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(() => Promise.resolve({ get: () => undefined, delete: () => undefined })),
  headers: vi.fn(() => Promise.resolve(new Headers())),
}));

// Pin the flags the reset actions gate on, so the suite does not depend on the developer's `.env`.
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  PASSWORD_RESET_DISABLED: false,
  EMAIL_AUTH_ENABLED: true,
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/audit-logs/lib/handler")>();
  return { ...actual, queueAuditEventBackground: vi.fn().mockResolvedValue(undefined) };
});

const EMAIL = "null-issuer@example.com";
const PASSWORD = "Passw0rd!";
const NEW_PASSWORD = "N3wPassw0rd!";

const dropCredentialIssuer = () =>
  prisma.account.updateMany({ where: { provider: "credential" }, data: { issuer: null } });

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  vi.mocked(sendPasswordResetLinkEmail).mockResolvedValue(true);

  await auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: "Null Issuer" } });
  // Sign-in requires a verified address; that gate is not what this suite is about.
  await prisma.user.update({ where: { email: EMAIL }, data: { emailVerified: true } });
  await dropCredentialIssuer();
});

describe("credential row written by Better Auth 1.7.7 (real Postgres)", () => {
  test("carries the issuer a 1.7.0 pod looks it up by", async () => {
    await resetDb();
    await auth.api.signUpEmail({ body: { email: EMAIL, password: PASSWORD, name: "Fresh Sign-up" } });

    const account = await prisma.account.findFirstOrThrow({
      where: { provider: "credential", user: { email: EMAIL } },
      select: { issuer: true },
    });
    expect(account.issuer).toBe("local:credential");
  });
});

describe("credential row with a NULL issuer (real Postgres + Better Auth)", () => {
  test("signs in with the correct password", async () => {
    const result = await auth.api.signInEmail({ body: { email: EMAIL, password: PASSWORD } });

    expect(result.user.email).toBe(EMAIL);
  });

  test("resets the password from a newly requested link, and the new password signs in", async () => {
    const token = await requestPasswordResetToken(EMAIL);

    const response = await completePasswordResetOperation({
      body: { token, password: NEW_PASSWORD },
      requestId: "req_reset",
    });

    expect(response.status).toBe(204);
    const signIn = await auth.api.signInEmail({ body: { email: EMAIL, password: NEW_PASSWORD } });
    expect(signIn.user.email).toBe(EMAIL);
  });

  test("a link mailed while the row had a NULL issuer still resets the password", async () => {
    // Requesting the link heals the row; put it back as it was when the link went out. 1.7.0 rejected
    // this as an invalid link, 1.7.7 does not look at the issuer at all.
    const token = await requestPasswordResetToken(EMAIL);
    await dropCredentialIssuer();

    const response = await completePasswordResetOperation({
      body: { token, password: NEW_PASSWORD },
      requestId: "req_reset",
    });

    expect(response.status).toBe(204);
    const signIn = await auth.api.signInEmail({ body: { email: EMAIL, password: NEW_PASSWORD } });
    expect(signIn.user.email).toBe(EMAIL);
  });
});

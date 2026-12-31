import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as passwordResetsPost } from "@/app/api/internal/password-resets/route";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { ORIGIN } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { ACCOUNT_DELETION_SOLE_OWNER_BLOCK_MESSAGE } from "@/modules/account/constants";
import { queueAccountDeletionAuditEvent } from "@/modules/account/lib/account-deletion-audit";
import { auth } from "@/modules/auth/lib/auth";
import { auditPasswordReset } from "@/modules/auth/lib/better-auth-observability";
import { deleteBrevoCustomerByEmail } from "@/modules/auth/lib/brevo";
import { revokeOAuthGrantsAfterPasswordReset } from "@/modules/auth/lib/mcp-grant-revocation";
import { redisSecondaryStorage } from "@/modules/auth/lib/secondary-storage";
import { getIsMultiOrgEnabled } from "@/modules/ee/license-check/lib/utils";
import { sendPasswordResetLinkEmail, sendPasswordResetNotifyEmail } from "@/modules/email";

// The follow-ups under test, observed rather than run: each is covered by its own suite.
vi.mock("@/modules/auth/lib/mcp-grant-revocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/mcp-grant-revocation")>()),
  revokeOAuthGrantsAfterPasswordReset: vi.fn(async () => {}),
}));
vi.mock("@/modules/auth/lib/better-auth-observability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/better-auth-observability")>()),
  auditPasswordReset: vi.fn(async () => {}),
}));
vi.mock("@/modules/auth/lib/brevo", () => ({ deleteBrevoCustomerByEmail: vi.fn(async () => {}) }));
vi.mock("@/modules/account/lib/account-deletion-audit", () => ({
  queueAccountDeletionAuditEvent: vi.fn(async () => {}),
}));
// The internal route reads the request's headers and cookies through Next, which has no request scope
// in a test.
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getIsMultiOrgEnabled: vi.fn(),
}));

/**
 * Since Better Auth 1.7.28 the session-cache cleanup that runs after a password reset or a user deletion
 * commits throws when Redis fails (better-auth#12806, #12858), and the endpoint never reaches its
 * `onPasswordReset` / `afterDelete` callback. Our follow-ups run from after-commit database hooks instead
 * (password-reset-follow-ups.ts, `accountDeletionAfterUserDelete`), so they must still run, once, when
 * that cleanup fails, and exactly once when it doesn't.
 *
 * The failure is injected where the cleanup writes the user's revoked-before marker, the first write it
 * makes after the commit, against the real Redis and Postgres.
 */
const PASSWORD = "Initial-passphrase-1";
const NEW_PASSWORD = "Fresh-unique-passphrase-2";

/** Fails the cleanup's marker write: every time by default, or only the first `times` writes. */
const failCacheCleanup = (times = Infinity) => {
  const realSet = redisSecondaryStorage.set.bind(redisSecondaryStorage);
  let failures = 0;
  return vi.spyOn(redisSecondaryStorage, "set").mockImplementation(async (key, value, ttl) => {
    if (key.startsWith("revoked-sessions-before-") && failures < times) {
      failures++;
      throw new Error("Socket closed unexpectedly");
    }
    return realSet(key, value, ttl);
  });
};

/**
 * Fails Better Auth's read of the user's active-session index once the user row is gone: in 1.7.29
 * `deleteUser` makes that read after deleting the row and before queueing `user.delete.after`, so the hook
 * never runs (review of #10308).
 */
const failActiveSessionsReadAfterDeletion = (userId: string) => {
  const realGet = redisSecondaryStorage.get.bind(redisSecondaryStorage);
  const injected = { failures: 0 };
  vi.spyOn(redisSecondaryStorage, "get").mockImplementation(async (key) => {
    if (key === `active-sessions-${userId}` && !(await prisma.user.findUnique({ where: { id: userId } }))) {
      injected.failures++;
      throw new Error("Socket closed unexpectedly");
    }
    return realGet(key);
  });
  return injected;
};

/** The reset form's request, through the internal route. */
const completeReset = (token: string) =>
  passwordResetsPost(
    new NextRequest(`${ORIGIN}/api/internal/password-resets`, {
      method: "POST",
      headers: { "content-type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify({ token, password: NEW_PASSWORD }),
    }),
    {}
  );

/** A browser request to the Better Auth catch-all, as the delete dialog or the emailed link sends it. */
const authRequest = (method: "GET" | "POST", path: string, cookie: string, body?: unknown) =>
  new Request(`${ORIGIN}/api/auth${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const expiresSessionCookie = (response: Response) =>
  expect(response.headers.getSetCookie().some((c) => /session_token=;.*Max-Age=0/.test(c))).toBe(true);

const createUser = async (email: string): Promise<string> => {
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Follow" }, asResponse: true });
  return (await prisma.user.update({ where: { email }, data: { emailVerified: true } })).id;
};

const signInCookie = async (email: string, password: string): Promise<string> => {
  const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
};

/** A real reset token, captured from the mocked reset email. */
const resetToken = async (email: string): Promise<string> => {
  vi.mocked(sendPasswordResetLinkEmail).mockClear();
  await auth.api.requestPasswordReset({ body: { email } });
  const link = vi.mocked(sendPasswordResetLinkEmail).mock.calls[0]?.[0]?.verifyLink;
  const token = link ? new URL(link).pathname.split("/").filter(Boolean).pop() : null;
  if (!token) throw new Error("no reset token in the mocked email");
  return token;
};

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  vi.mocked(getIsMultiOrgEnabled).mockResolvedValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("password reset follow-ups", () => {
  const expectFollowUpsOnce = (userId: string) => {
    expect(revokeOAuthGrantsAfterPasswordReset).toHaveBeenCalledOnce();
    expect(revokeOAuthGrantsAfterPasswordReset).toHaveBeenCalledWith(userId);
    expect(sendPasswordResetNotifyEmail).toHaveBeenCalledOnce();
    expect(auditPasswordReset).toHaveBeenCalledOnce();
    expect(auditPasswordReset).toHaveBeenCalledWith(userId);
  };

  test("run once on a normal reset", async () => {
    const userId = await createUser("reset-ok@example.com");
    const token = await resetToken("reset-ok@example.com");

    await auth.api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } });

    expectFollowUpsOnce(userId);
  });

  test("still run once when the session-cache cleanup fails after the reset commits", async () => {
    const userId = await createUser("reset-redis@example.com");
    await signInCookie("reset-redis@example.com", PASSWORD); // a session for the cleanup to clear
    const token = await resetToken("reset-redis@example.com");
    const cleanup = failCacheCleanup();

    // The request fails, as Better Auth means it to: the cache may still hold revoked sessions.
    await expect(auth.api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } })).rejects.toThrow(
      "Socket closed unexpectedly"
    );
    expect(cleanup).toHaveBeenCalled();
    cleanup.mockRestore();

    // The reset itself committed: the new password works and the session rows are gone.
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
    expect(await signInCookie("reset-redis@example.com", NEW_PASSWORD)).toContain("session_token");
    // …and everything that follows it ran, once.
    expectFollowUpsOnce(userId);
  });

  test("the reset form hears the password changed, not a 500, when the cleanup keeps failing", async () => {
    const userId = await createUser("reset-route@example.com");
    const token = await resetToken("reset-route@example.com");
    failCacheCleanup();

    const response = await completeReset(token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { otherSessionsSignedOut: false } });
    expectFollowUpsOnce(userId);
  });

  test("the reset form hears a plain success when a retry of the cleanup works", async () => {
    const userId = await createUser("reset-retry@example.com");
    const cookie = await signInCookie("reset-retry@example.com", PASSWORD);
    const token = await resetToken("reset-retry@example.com");
    failCacheCleanup(1);

    const response = await completeReset(token);

    expect(response.status).toBe(204);
    expectFollowUpsOnce(userId);
    // The retried cleanup really ended the old session in the store (Redis and Postgres). Read past the
    // browser's own 5-minute cookie cache, which no server-side cleanup can reach.
    expect(
      await auth.api.getSession({ headers: new Headers({ cookie }), query: { disableCookieCache: true } })
    ).toBeNull();
  });

  test("the native reset endpoint answers done, not a 500, when the cleanup keeps failing", async () => {
    const userId = await createUser("reset-native@example.com");
    const token = await resetToken("reset-native@example.com");
    failCacheCleanup();

    const response = await authPost(
      authRequest("POST", "/reset-password", "", { token, newPassword: NEW_PASSWORD })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true, otherSessionsSignedOut: false });
    expectFollowUpsOnce(userId);
  });

  test("don't run again when the spent token is replayed after the reset", async () => {
    const userId = await createUser("reset-replay@example.com");
    const token = await resetToken("reset-replay@example.com");
    await auth.api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } });

    await expect(
      auth.api.resetPassword({ body: { token, newPassword: "Another-unique-passphrase-3" } })
    ).rejects.toMatchObject({ body: { code: "INVALID_TOKEN" } });

    expectFollowUpsOnce(userId);
  });
});

describe("account deletion follow-ups", () => {
  const expectCleanupOnce = (userId: string, email: string) => {
    expect(deleteBrevoCustomerByEmail).toHaveBeenCalledOnce();
    expect(deleteBrevoCustomerByEmail).toHaveBeenCalledWith({ email });
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledOnce();
    expect(queueAccountDeletionAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "success", targetUserId: userId })
    );
    // Better Auth's user output, as the session user was: `returned: false` fields stay out of the audit.
    const { oldUser } = vi.mocked(queueAccountDeletionAuditEvent).mock.calls[0][0];
    expect(oldUser).toMatchObject({ id: userId, email });
    expect(oldUser).not.toHaveProperty("isBootstrapAdmin");
  };

  test("run once on a normal deletion", async () => {
    const userId = await createUser("delete-ok@example.com");
    const cookie = await signInCookie("delete-ok@example.com", PASSWORD);

    await auth.api.deleteUser({ body: { password: PASSWORD }, headers: { cookie } });

    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    expectCleanupOnce(userId, "delete-ok@example.com");
  });

  test("don't run for a deletion the sole-owner guard blocks", async () => {
    const userId = await createUser("delete-blocked@example.com");
    const organization = await prisma.organization.create({ data: { name: "Solo Org" } });
    await prisma.membership.create({
      data: { userId, organizationId: organization.id, role: "owner", accepted: true },
    });
    const cookie = await signInCookie("delete-blocked@example.com", PASSWORD);

    await expect(auth.api.deleteUser({ body: { password: PASSWORD }, headers: { cookie } })).rejects.toThrow(
      ACCOUNT_DELETION_SOLE_OWNER_BLOCK_MESSAGE
    );

    expect(await prisma.user.findUnique({ where: { id: userId } })).not.toBeNull();
    expect(deleteBrevoCustomerByEmail).not.toHaveBeenCalled();
    expect(queueAccountDeletionAuditEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: "success" })
    );
  });

  test("still run once when the session-cache cleanup fails after the deletion commits", async () => {
    const userId = await createUser("delete-redis@example.com");
    const cookie = await signInCookie("delete-redis@example.com", PASSWORD);
    const cleanup = failCacheCleanup();

    await expect(auth.api.deleteUser({ body: { password: PASSWORD }, headers: { cookie } })).rejects.toThrow(
      "Socket closed unexpectedly"
    );
    expect(cleanup).toHaveBeenCalled();
    cleanup.mockRestore();

    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    expectCleanupOnce(userId, "delete-redis@example.com");
  });

  test("the delete dialog hears the account is deleted, with its cookies expired, not a 500", async () => {
    const userId = await createUser("delete-dialog@example.com");
    const cookie = await signInCookie("delete-dialog@example.com", PASSWORD);
    failCacheCleanup();

    const response = await authPost(authRequest("POST", "/delete-user", cookie, { password: PASSWORD }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, message: "User deleted" });
    expiresSessionCookie(response);
    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    expectCleanupOnce(userId, "delete-dialog@example.com");
  });

  test("the emailed link lands on the account-deleted page, signed out, not a 500", async () => {
    const userId = await createUser("delete-link@example.com");
    const cookie = await signInCookie("delete-link@example.com", PASSWORD);
    const ctx = await auth.$context;
    await ctx.internalAdapter.createVerificationValue({
      identifier: "delete-account-link-token",
      value: userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    failCacheCleanup();

    const response = await authGet(
      authRequest(
        "GET",
        `/delete-user/callback?token=link-token&callbackURL=${encodeURIComponent("/auth/account-deleted")}`,
        cookie
      )
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/auth/account-deleted");
    expiresSessionCookie(response);
    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    expectCleanupOnce(userId, "delete-link@example.com");
  });

  describe("when Better Auth fails after deleting the user but before its after-delete hook", () => {
    test("the delete dialog still hears the account is deleted, and the follow-ups run once", async () => {
      const userId = await createUser("delete-nohook@example.com");
      const cookie = await signInCookie("delete-nohook@example.com", PASSWORD);
      const injected = failActiveSessionsReadAfterDeletion(userId);

      const response = await authPost(authRequest("POST", "/delete-user", cookie, { password: PASSWORD }));

      // The failure must land in the window the settlement covers: after the row is gone.
      expect(injected.failures).toBeGreaterThan(0);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, message: "User deleted" });
      expiresSessionCookie(response);
      expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
      expectCleanupOnce(userId, "delete-nohook@example.com");
    });

    test("the emailed link still lands on the account-deleted page, and the follow-ups run once", async () => {
      const userId = await createUser("delete-nohook-link@example.com");
      const cookie = await signInCookie("delete-nohook-link@example.com", PASSWORD);
      const ctx = await auth.$context;
      await ctx.internalAdapter.createVerificationValue({
        identifier: "delete-account-nohook-token",
        value: userId,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const injected = failActiveSessionsReadAfterDeletion(userId);

      const response = await authGet(
        authRequest(
          "GET",
          `/delete-user/callback?token=nohook-token&callbackURL=${encodeURIComponent("/auth/account-deleted")}`,
          cookie
        )
      );

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/auth/account-deleted");
      expiresSessionCookie(response);
      expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
      expect(injected.failures).toBeGreaterThan(0);
      expectCleanupOnce(userId, "delete-nohook-link@example.com");
    });
  });
});

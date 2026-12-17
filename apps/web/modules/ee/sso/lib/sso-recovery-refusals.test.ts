import { completeWithValidProof, mocks } from "./__mocks__/sso-recovery-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { finalizeSuccessfulSignIn } from "@/modules/auth/lib/sign-in-tracking";
import { syncSsoIdentityForUser } from "./account-linking";
import {
  SsoRecoveryError,
  getSsoRecoveryFailureRedirectUrl,
  getSsoRecoverySecondFactorRedirectUrl,
  getSsoRecoverySecondFactorUnavailableRedirectUrl,
} from "./recovery-outcomes";

/** The guards that refuse a completion, how a refusal is reported, and where it redirects. */
describe("sso-recovery", () => {
  test("rejects recovery when the signed-in user does not match the intent owner", async () => {
    await expect(
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_2",
      })
    ).rejects.toThrow("OAuthAccountNotLinked");

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "user_1",
        newObject: expect.objectContaining({
          failureReason: "session_user_mismatch",
        }),
      })
    );
  });

  test("rejects recovery when there is no signed-in session", async () => {
    await expect(
      completeWithValidProof({
        stateId: "test-state",
      })
    ).rejects.toThrow("OAuthAccountNotLinked");

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "user_1",
        newObject: expect.objectContaining({
          failureReason: "missing_session",
        }),
      })
    );
  });

  test("rejects recovery when the intent provider is invalid", async () => {
    mocks.readSsoRecoveryIntent.mockResolvedValue({
      userId: "user_1",
      email: "john.doe@example.com",
      provider: "unknown-provider",
      providerAccountId: "provider-account-1",
      callbackUrl: "http://localhost:3000/environments/env_1",
    });

    await expect(
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_1",
      })
    ).rejects.toThrow("OAuthAccountNotLinked");

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "user_1",
        newObject: expect.objectContaining({
          failureReason: "invalid_provider",
        }),
      })
    );
  });

  test("rejects invalid or expired recovery intents before looking up any user", async () => {
    mocks.readSsoRecoveryIntent.mockResolvedValue(null);

    await expect(
      completeWithValidProof({
        stateId: "expired-state",
        sessionUserId: "user_1",
      })
    ).rejects.toThrow("OAuthAccountNotLinked");

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "unknown",
        newObject: expect.objectContaining({
          failureReason: "invalid_or_expired_intent",
        }),
      })
    );
  });

  /**
   * The failure KIND, not the message.
   *
   * Both kinds carry `OAUTH_ACCOUNT_NOT_LINKED_ERROR`, so every `rejects.toThrow("OAuthAccountNotLinked")`
   * in this file passes for either one — which left the discriminant itself untested. It is what the
   * completion route branches on to decide whether to revoke the caller's session, so reporting an
   * absent intent as a rejection silently undoes the fix for a second open of a link that is replayable
   * by design: the user gets signed in by the link and then signed straight back out, told the linking
   * failed, after it had already succeeded. Caught by mutation, not by reading.
   */
  const failureKindOf = async (completion: Promise<unknown>): Promise<unknown> => {
    const error = await completion.then(() => null).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(SsoRecoveryError);

    return (error as SsoRecoveryError).failure;
  };

  test("reports an intent that did not come back as unusable, never as a rejection", async () => {
    // Null covers all five: expired, already consumed, never issued, Redis unreadable, malformed.
    mocks.readSsoRecoveryIntent.mockResolvedValue(null);

    await expect(
      failureKindOf(completeWithValidProof({ stateId: "expired-state", sessionUserId: "user_1" }))
    ).resolves.toBe("intent_unusable");
  });

  test("reports a guard turning a live intent down as a rejection", async () => {
    // No session, so completion stops at `missing_session` with the record still readable.
    await expect(failureKindOf(completeWithValidProof({ stateId: "test-state" }))).resolves.toBe("rejected");
  });

  test("rejects recovery when the verified user no longer matches the intended email", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "different@example.com",
      locale: "en-US",
      emailVerified: new Date("2024-01-01T00:00:00.000Z"),
      isActive: true,
      identityProvider: "google",
      identityProviderAccountId: "provider-account-1",
      password: null,
      twoFactorEnabled: false,
      twoFactorSecret: null,
      backupCodes: null,
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await expect(
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_1",
      })
    ).rejects.toThrow("OAuthAccountNotLinked");

    expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "user_1",
        newObject: expect.objectContaining({
          failureReason: "user_mismatch",
        }),
      })
    );
  });

  test("still completes recovery when sign-in finalization fails", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: new Date("2024-01-01T00:00:00.000Z"),
      isActive: true,
      identityProvider: "google",
      identityProviderAccountId: "provider-account-1",
      password: null,
      twoFactorEnabled: false,
      twoFactorSecret: null,
      backupCodes: null,
    } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(finalizeSuccessfulSignIn).mockRejectedValue(new Error("tracking unavailable"));

    await expect(
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_1",
      })
    ).resolves.toBe("http://localhost:3000/environments/env_1");

    expect(syncSsoIdentityForUser).toHaveBeenCalledOnce();
    // It was tried, and its failure didn't fail the recovery.
    expect(finalizeSuccessfulSignIn).toHaveBeenCalledOnce();
  });

  /**
   * The failure redirect must not tell an unauthenticated caller whether a state id exists. Carrying the
   * stored callback on the pre-session branches did exactly that — a held id got the record's callback
   * back, an unknown one got a bare redirect — and leaked where that user was headed with it.
   */
  test.each([
    ["missing_recovery_proof", "unproven", { recoveryProof: undefined, sessionUserId: "user_1" }],
    ["missing_session", "rejected", {}],
    ["session_user_mismatch", "rejected", { sessionUserId: "someone-else" }],
  ] as const)(
    "withholds the stored callback from a caller who is not the intent's user (%s)",
    async (failureReason, failure, args) => {
      // A valid proof unless the row removes it, so each row reaches the guard it is named for.
      const outcome = completeWithValidProof({ stateId: "test-state", ...args });

      await expect(outcome).rejects.toBeInstanceOf(SsoRecoveryError);
      await expect(outcome).rejects.toMatchObject({ failure, callbackUrl: undefined });
      expect(mocks.queueAuditEventBackground).toHaveBeenCalledTimes(1);
      expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sso_recovery_failed",
          newObject: expect.objectContaining({ failureReason }),
        })
      );
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    }
  );

  test("withholds the stored callback when the provider is unusable, before any session is checked", async () => {
    mocks.readSsoRecoveryIntent.mockResolvedValue({
      userId: "user_1",
      email: "john.doe@example.com",
      provider: "unknown-provider",
      providerAccountId: "provider-account-1",
      callbackUrl: "http://localhost:3000/environments/env_1",
      createdAt: Date.now(),
    });

    await expect(
      completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" })
    ).rejects.toMatchObject({ callbackUrl: undefined });
  });

  test("returns the callback once the caller is proven to be the intent's own user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "someone.else@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await expect(
      completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" })
    ).rejects.toMatchObject({ callbackUrl: "http://localhost:3000/environments/env_1" });
  });

  /**
   * The last guard between an unsigned Redis record and an open redirect.
   *
   * `readSsoRecoveryIntent` type-checks the stored `callbackUrl`, but it cannot vouch for the origin —
   * the record carries no signature, unlike the JWT it replaced. So completion re-validates before
   * handing the value back, and this is the test that keeps that line alive: a mutation sweep showed
   * the whole return could be reduced to `intent.callbackUrl` with the entire suite still green.
   */
  test.each([
    ["an off-origin absolute URL", "https://evil.example/steal"],
    ["a scheme-relative pathname (ENG-1636)", "http://localhost:3000//evil.example"],
    ["a non-http scheme", "javascript:alert(1)"],
    ["credentials in the authority", "http://user:pass@localhost:3000/x"],
  ])("falls back to the app origin rather than redirecting to %s", async (_label, callbackUrl) => {
    mocks.readSsoRecoveryIntent.mockResolvedValue({
      userId: "user_1",
      email: "john.doe@example.com",
      provider: "google",
      providerAccountId: "provider-account-1",
      callbackUrl,
      createdAt: Date.now(),
    });
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await expect(completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" })).resolves.toBe(
      "http://localhost:3000"
    );
  });

  test("preserves only safe callback URLs in the failure redirect", () => {
    expect(getSsoRecoveryFailureRedirectUrl("http://localhost:3000/invite?token=invite-token")).toBe(
      "http://localhost:3000/auth/login?error=OAuthAccountNotLinked&callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Finvite%3Ftoken%3Dinvite-token"
    );
    expect(getSsoRecoveryFailureRedirectUrl("https://evil.example/phish")).toBe(
      "http://localhost:3000/auth/login?error=OAuthAccountNotLinked"
    );
  });

  test("sends a 2FA user to the login page with the completion URL as callbackUrl and no error", () => {
    expect(
      getSsoRecoverySecondFactorRedirectUrl(
        "http://localhost:3000/api/auth/sso/recovery/complete?state=test-state"
      )
    ).toBe(
      "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fauth%2Fsso%2Frecovery%2Fcomplete%3Fstate%3Dtest-state"
    );
    expect(getSsoRecoverySecondFactorRedirectUrl("https://evil.example/phish")).toBe(
      "http://localhost:3000/auth/login"
    );
    expect(getSsoRecoverySecondFactorRedirectUrl()).toBe("http://localhost:3000/auth/login");
  });

  test("names the dead end when credential sign-in is off, filtering callbacks the same way", () => {
    expect(
      getSsoRecoverySecondFactorUnavailableRedirectUrl(
        "http://localhost:3000/api/auth/sso/recovery/complete?state=test-state"
      )
    ).toBe(
      "http://localhost:3000/auth/login?error=sso_recovery_second_factor_unavailable&callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fauth%2Fsso%2Frecovery%2Fcomplete%3Fstate%3Dtest-state"
    );
    expect(getSsoRecoverySecondFactorUnavailableRedirectUrl("https://evil.example/phish")).toBe(
      "http://localhost:3000/auth/login?error=sso_recovery_second_factor_unavailable"
    );
  });
});

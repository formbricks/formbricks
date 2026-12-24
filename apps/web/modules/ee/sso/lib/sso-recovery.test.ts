import {
  commitTracking,
  completeWithValidProof,
  mocks,
  tx,
  txAccountUpdateMany,
  txApiKeyDeleteMany,
  txOauthAccessUpdateMany,
  txOauthConsentDeleteMany,
  txOauthRefreshUpdateMany,
  txTwoFactorDeleteMany,
  txUserUpdate,
  txUserUpdateMany,
  withApiKeys,
} from "./__mocks__/sso-recovery-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { reconcileApiKeyRelationships } from "@/lib/authzed/api-key";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { finalizeSuccessfulSignIn } from "@/modules/auth/lib/sign-in-tracking";
import { syncSsoIdentityForUser } from "./account-linking";
import { SsoRecoveryError } from "./recovery-outcomes";

/** Completing a recovery: the reclaim of an unproven account, and when the intent is spent. */
describe("sso-recovery", () => {
  test("reclaims unverified local auth factors before linking SSO", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    withApiKeys(["apikey_1", "apikey_2"]);
    // Same commit-step trick as `consumeSsoRecoveryIntent`: SpiceDB is not part of the transaction, so a
    // reconciliation issued inside it would survive a rollback and delete relationships for keys that
    // still exist.
    let reconciledAfterCommit: boolean | null = null;
    vi.mocked(reconcileApiKeyRelationships).mockImplementation(() => {
      reconciledAfterCommit = commitTracking.transactionCommitted;
      return Promise.resolve({ passes: 1, status: "projected" });
    });

    const callbackUrl = await completeWithValidProof({
      stateId: "test-state",
      sessionUserId: "user_1",
      sessionToken: "current-session-token",
    });

    // The reclaim may end the user's MCP grants, whose rows a reconciling pass can hold for 30 s.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    // Exact-match on purpose: the legacy nulls are load-bearing, not leftovers. The verify hooks'
    // fallback (`legacy-two-factor-copy.ts`) inserts a `TwoFactor` row from `twoFactorEnabled &&
    // twoFactorSecret` when the row is missing, so dropping them from this payload would let the stripped
    // factor come back.
    expect(txUserUpdate).toHaveBeenCalledWith({
      where: {
        id: "user_1",
      },
      data: {
        backupCodes: null,
        emailVerified: true,
        twoFactorEnabled: false,
        twoFactorSecret: null,
      },
    });
    // The two legacy writes, asserted on the CALL and not only on the counts they feed. Their payloads
    // are load-bearing for the same reason the exact-match above is: a hash or a latch left behind is a
    // factor that survives an account changing hands, and `data: {}` would keep every derived count and
    // every assertion below green.
    expect(txUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "user_1", password: { not: null } },
      data: { password: null },
    });
    expect(txUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "user_1", twoFactorEnabled: true },
      data: { twoFactorEnabled: false },
    });
    // The live stores, which the pre-ENG-2557 implementation never touched.
    expect(txTwoFactorDeleteMany).toHaveBeenCalledWith({ where: { userId: "user_1" } });
    // Scoped by owner, NOT by `providerAccountId`/`issuer`: those are account-key columns and a drifted key
    // (ENG-2555) would make a key-filtered query walk past a row still holding a live hash.
    // `password: { not: null }` narrows to rows that actually held a credential, so the reported count
    // is rows CHANGED rather than rows matched — an already-null row must not read as a factor removed.
    expect(txAccountUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user_1", provider: "credential", password: { not: null } },
      data: { password: null },
    });
    // Post-commit, sparing the caller's own session so the redirect still lands signed in.
    expect(revokeUserSessionsExcept).toHaveBeenCalledWith({
      userId: "user_1",
      keepSessionToken: "current-session-token",
    });
    // The OAuth grants the account minted while unproven: a refresh token outlives every session, so
    // the sweep is incomplete without this.
    expect(txOauthAccessUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user_1", revoked: null },
      data: { revoked: expect.any(Date) },
    });
    expect(txOauthRefreshUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user_1", revoked: null },
      data: { revoked: expect.any(Date) },
    });
    // Consent too: `/authorize` skips the consent screen when a row exists, so leaving it would let a
    // still-cookie-cached session mint a replacement refresh token and undo the revocation above.
    expect(txOauthConsentDeleteMany).toHaveBeenCalledWith({ where: { userId: "user_1" } });
    // The keys THIS user minted (ENG-2634): scoped by creator, not by organization, so a colleague's key
    // on an organization the squatter reached is left alone.
    expect(txApiKeyDeleteMany).toHaveBeenCalledWith({ where: { createdBy: "user_1" } });
    expect(reconcileApiKeyRelationships).toHaveBeenCalledWith({ apiKeyIds: ["apikey_1", "apikey_2"] });
    expect(reconciledAfterCommit).toBe(true);
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_completed",
        status: "success",
        newObject: expect.objectContaining({
          credentialPasswordsCleared: 1,
          legacyPasswordCleared: false,
          twoFactorRowsRemoved: 1,
          // Distinct fields, and the stub returns distinct counts (1 access / 2 refresh) on purpose: a
          // summed field would read 3 either way and could not catch the two being swapped.
          oauthAccessTokensRevoked: 1,
          oauthRefreshTokensRevoked: 2,
          oauthConsentsRevoked: 1,
          apiKeysRevoked: 2,
          sessionsRevoked: 2,
        }),
      })
    );
    expect(syncSsoIdentityForUser).toHaveBeenCalledWith({
      userId: "user_1",
      provider: "google",
      account: {
        type: "oauth",
        provider: "google",
        providerAccountId: "provider-account-1",
      },
      tx,
    });
    expect(finalizeSuccessfulSignIn).toHaveBeenCalledWith({
      userId: "user_1",
      email: "john.doe@example.com",
      provider: "google",
    });
    expect(callbackUrl).toBe("http://localhost:3000/environments/env_1");
  });

  test("consumes the intent once the link commits, but never before", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" });

    expect(mocks.consumeSsoRecoveryIntent).toHaveBeenCalledWith("test-state");
    // After the COMMIT, not merely somewhere in the function: Redis is outside the transaction, so
    // consuming inside it would spend the intent even on a rollback.
    expect(commitTracking.consumedAfterCommit).toBe(true);
  });

  /**
   * The link is what the intent pays for, so a transaction that rolls back must leave the intent
   * spendable — otherwise a transient database fault burns the user's one recovery and the emailed
   * link they still hold goes nowhere.
   */
  test("keeps the intent when the linking transaction rolls back", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(syncSsoIdentityForUser).mockRejectedValue(new Error("deadlock detected"));

    await expect(completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" })).rejects.toThrow(
      "deadlock detected"
    );

    expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
  });

  test("leaves the intent in place when the recovery is rejected", async () => {
    // A mail scanner reaching the completion URL has no session, so it lands on `missing_session`.
    // Consuming there would spend the record before the real user ever clicked their link.
    await expect(completeWithValidProof({ stateId: "test-state" })).rejects.toThrow("OAuthAccountNotLinked");

    expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
  });

  /**
   * Single use is hygiene here, not the thing that makes replay safe.
   *
   * If `consumeSsoRecoveryIntent` cannot delete — Redis unreachable at exactly that moment — the record
   * survives to its TTL and a second completion runs. That is harmless by construction rather than by
   * luck: `syncSsoIdentityForUser` upserts, and the first completion set `emailVerified`, so
   * `reclaimUnverifiedLocalAuthIfNeeded` finds nothing to strip and the session sweep it guards never
   * fires. This is the alternative to claiming an `in_progress` state before the transaction, which
   * would need the same Redis that just failed the delete and would strand the user until TTL if the
   * process died between claim and commit.
   */
  test("a Link that claims the intent after a failed spend relinks idempotently, stripping and sweeping nothing", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    // First completion: the account is unproven, so this is the one that strips and sweeps. Its delete
    // fails, so the record stays readable, and it keeps its claim: no other request acts on the intent
    // until that claim lapses.
    mocks.consumeSsoRecoveryIntent.mockResolvedValue(false);
    await completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" });
    expect(txUserUpdate).toHaveBeenCalled();
    expect(revokeUserSessionsExcept).toHaveBeenCalled();
    expect(mocks.releaseClaim).not.toHaveBeenCalled();

    // The claim has lapsed at its TTL, and a later Link takes a fresh one on the record that is still
    // there. The user row is now proven, exactly as the first completion left it.
    const laterRelease = vi.fn().mockResolvedValue(undefined);
    // Cleared of the first completion's call, so the assertion below needs a claim by this one.
    mocks.claimSsoRecoveryIntent.mockClear();
    mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind: "claimed", release: laterRelease });
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    txUserUpdate.mockClear();
    vi.mocked(revokeUserSessionsExcept).mockClear();
    vi.mocked(syncSsoIdentityForUser).mockClear();

    await expect(completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" })).resolves.toBe(
      "http://localhost:3000/environments/env_1"
    );

    expect(mocks.claimSsoRecoveryIntent).toHaveBeenCalledExactlyOnceWith("test-state");
    expect(syncSsoIdentityForUser).toHaveBeenCalledOnce(); // an upsert, so no second identity
    expect(txUserUpdate).not.toHaveBeenCalled(); // nothing left to strip
    expect(revokeUserSessionsExcept).not.toHaveBeenCalled(); // and so no second session sweep
  });

  test("a deleted intent refuses a second open before it writes", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    // The first completion deletes the record, so a later open reads nothing and stops at the read. The
    // claim gate, which also answers `spent` here, is pinned by the claim table below.
    mocks.consumeSsoRecoveryIntent.mockImplementation(() => {
      mocks.readSsoRecoveryIntent.mockResolvedValue(null);
      mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind: "spent" });
      return Promise.resolve(true);
    });
    await completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" });
    vi.mocked(prisma.$transaction).mockClear();

    const replay = completeWithValidProof({ stateId: "test-state", sessionUserId: "user_1" });

    await expect(replay.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("intent_unusable");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("does not clear local auth material for already verified users", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await completeWithValidProof({
      stateId: "test-state",
      sessionUserId: "user_1",
      sessionToken: "current-session-token",
    });

    expect(txUserUpdate).not.toHaveBeenCalled();
    expect(txTwoFactorDeleteMany).not.toHaveBeenCalled();
    expect(txAccountUpdateMany).not.toHaveBeenCalled();
    expect(txOauthAccessUpdateMany).not.toHaveBeenCalled();
    expect(txOauthRefreshUpdateMany).not.toHaveBeenCalled();
    expect(txOauthConsentDeleteMany).not.toHaveBeenCalled();
    expect(txApiKeyDeleteMany).not.toHaveBeenCalled();
    expect(reconcileApiKeyRelationships).not.toHaveBeenCalled();
    // A proven account is a legitimate one: linking another provider to it must not sign its other
    // sessions out, and must not report a strip that did not happen.
    expect(revokeUserSessionsExcept).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_completed",
        newObject: expect.not.objectContaining({ credentialPasswordsCleared: expect.anything() }),
      })
    );
    expect(syncSsoIdentityForUser).toHaveBeenCalledOnce();
  });

  /**
   * The guard keys on `emailVerified` alone. It used to also require `identityProvider === "email"`, but
   * that column is denormalized onto `User` by an `account.create.after` hook, so a security control
   * resting on it goes silently dead if it ever drifts. An unproven address is unproven whatever the
   * denormalized column happens to say.
   */
  test("strips an unverified account even when identityProvider says otherwise", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "google",
      identityProviderAccountId: "provider-account-1",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await completeWithValidProof({
      stateId: "test-state",
      sessionUserId: "user_1",
      sessionToken: "current-session-token",
    });

    // `password: { not: null }` narrows to rows that actually held a credential, so the reported count
    // is rows CHANGED rather than rows matched — an already-null row must not read as a factor removed.
    expect(txAccountUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user_1", provider: "credential", password: { not: null } },
      data: { password: null },
    });
    expect(txTwoFactorDeleteMany).toHaveBeenCalledOnce();
    expect(revokeUserSessionsExcept).toHaveBeenCalledOnce();
  });

  /**
   * The strip has already committed by the time sessions are swept, so a revocation failure must not undo
   * it or fail the recovery — the user would be left with a stripped password and no way through.
   */
  test("still completes recovery when the session sweep fails", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: false,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(revokeUserSessionsExcept).mockRejectedValue(new Error("redis unavailable"));

    const callbackUrl = await completeWithValidProof({
      stateId: "test-state",
      sessionUserId: "user_1",
      sessionToken: "current-session-token",
    });

    expect(callbackUrl).toBe("http://localhost:3000/environments/env_1");
    expect(txAccountUpdateMany).toHaveBeenCalledOnce();
    // A failed sweep must NOT be recorded as "0 sessions revoked" — same number, opposite incident.
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_completed",
        newObject: expect.objectContaining({
          credentialPasswordsCleared: 1,
          sessionRevocationFailed: true,
        }),
      })
    );
    // `action` discriminator is load-bearing: `toHaveBeenCalledWith` passes when ANY call matches, so
    // without it this would be satisfied by any other queued event lacking the key, and could go green
    // without ever proving the completion event omits it.
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_completed",
        newObject: expect.not.objectContaining({ sessionsRevoked: expect.anything() }),
      })
    );
  });
});

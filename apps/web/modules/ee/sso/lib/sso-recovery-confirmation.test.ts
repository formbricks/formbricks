import {
  lockedEmailVerified,
  lockedUserEmail,
  mocks,
  txTwoFactorDeleteMany,
} from "./__mocks__/sso-recovery-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { finalizeSuccessfulSignIn } from "@/modules/auth/lib/sign-in-tracking";
import { sendSsoRecoveryFactorsRemovedEmail } from "@/modules/email/lib/account-security-emails";
import { syncSsoIdentityForUser } from "./account-linking";
import { cancelSsoRecovery, getSsoRecoveryConfirmation } from "./recovery-authorize";
import { SsoRecoveryError, getSsoRecoveryConfirmUrl, getSsoRecoveryRefusal } from "./recovery-outcomes";
import { createSsoRecoveryProof } from "./recovery-proof";
import { completeSsoRecovery } from "./sso-recovery";

/** The confirmation step between the emailed link and the link itself (ENG-7395), and its claim. */
describe("sso-recovery", () => {
  describe("the confirmation step (ENG-7395)", () => {
    const verifiedUser = {
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      emailVerified: true,
      isActive: true,
      identityProvider: "email",
      identityProviderAccountId: null,
      twoFactorEnabled: false,
    };

    test("names the provider and writes nothing", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(verifiedUser as never);

      await expect(
        getSsoRecoveryConfirmation({
          stateId: "test-state",
          recoveryProof: createSsoRecoveryProof("user_1", "test-state"),
          sessionUserId: "user_1",
        })
      ).resolves.toEqual({ provider: "google", email: "john.doe@example.com" });

      // A page view must not link, strip, consume or finalize anything.
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
      expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
      expect(finalizeSuccessfulSignIn).not.toHaveBeenCalled();
    });

    test.each([
      ["no proof", undefined, "user_1", "unproven"],
      ["another user's session", createSsoRecoveryProof("user_1", "test-state"), "user_2", "rejected"],
      ["no session", createSsoRecoveryProof("user_1", "test-state"), undefined, "rejected"],
    ])(
      "refuses %s exactly as the completion would",
      async (_label, recoveryProof, sessionUserId, failure) => {
        const outcome = getSsoRecoveryConfirmation({ stateId: "test-state", recoveryProof, sessionUserId });

        await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe(failure);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }
    );

    test("a cancel spends the intent, links nothing, and records why", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(verifiedUser as never);

      await cancelSsoRecovery({
        stateId: "test-state",
        recoveryProof: createSsoRecoveryProof("user_1", "test-state"),
        sessionUserId: "user_1",
      });

      expect(mocks.consumeSsoRecoveryIntent).toHaveBeenCalledWith("test-state");
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
      expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sso_recovery_failed",
          userId: "user_1",
          newObject: expect.objectContaining({ failureReason: "cancelled_by_user" }),
        })
      );
    });

    test("a cancel that loses the race to a link records no cancellation", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(verifiedUser as never);
      mocks.consumeSsoRecoveryIntent.mockResolvedValue(false);

      const outcome = cancelSsoRecovery({
        stateId: "test-state",
        recoveryProof: createSsoRecoveryProof("user_1", "test-state"),
        sessionUserId: "user_1",
      });

      await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe(
        "intent_unusable"
      );
      // The guards passed, so they audited nothing; the lost race must not audit either.
      expect(mocks.queueAuditEventBackground).not.toHaveBeenCalled();
    });

    test("only the browser that could link can cancel", async () => {
      const outcome = cancelSsoRecovery({ stateId: "test-state", sessionUserId: "user_1" });

      await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("unproven");
      // Someone holding just the state id cannot burn the account holder's recovery.
      expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
    });

    /**
     * Link and Cancel each authorize, then write. Clicked together, both used to pass the guards and both
     * acted: the identity linked while the cancellation was recorded. Now each takes a claim first, and
     * the one that loses it writes nothing.
     */
    describe("link and cancel take turns", () => {
      const proven = () => ({
        stateId: "test-state",
        recoveryProof: createSsoRecoveryProof("user_1", "test-state"),
        sessionUserId: "user_1",
      });

      beforeEach(() => {
        vi.mocked(prisma.user.findUnique).mockResolvedValue(verifiedUser as never);
      });

      test("a link that cannot claim the recovery writes nothing", async () => {
        mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind: "held" });

        const outcome = completeSsoRecovery(proven());

        await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe(
          "intent_unusable"
        );
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
      });

      test("a cancel that cannot claim the recovery spends nothing and records no cancellation", async () => {
        mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind: "held" });

        const outcome = cancelSsoRecovery(proven());

        await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe(
          "intent_unusable"
        );
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
        expect(mocks.queueAuditEventBackground).not.toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "cancelled_by_user" }),
          })
        );
        expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "claimed_by_another_request" }),
          })
        );
      });

      test("a link holds its claim until the intent is spent, then gives it back", async () => {
        let spend: (consumed: boolean) => void = () => undefined;
        mocks.consumeSsoRecoveryIntent.mockImplementation(
          () => new Promise<boolean>((resolve) => (spend = resolve))
        );

        const completion = completeSsoRecovery(proven());

        // The intent is still being spent: the claim must still be held.
        await vi.waitFor(() => expect(mocks.consumeSsoRecoveryIntent).toHaveBeenCalledTimes(1));
        expect(mocks.releaseClaim).not.toHaveBeenCalled();

        spend(true);
        await completion;

        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
      });

      test("a browser the guards refuse never takes the claim, so it cannot hold the recovery up", async () => {
        const unproven = { stateId: "test-state", sessionUserId: "user_1" };

        await expect(completeSsoRecovery(unproven)).rejects.toThrow("OAuthAccountNotLinked");
        await expect(cancelSsoRecovery(unproven)).rejects.toThrow("OAuthAccountNotLinked");
        expect(mocks.claimSsoRecoveryIntent).not.toHaveBeenCalled();
      });

      /** Why the claim was lost decides the audit reason: a Redis outage is not another request. */
      test.each([
        ["held", "claimed_by_another_request"],
        ["spent", "intent_already_spent"],
        ["unavailable", "claim_unavailable"],
      ] as const)("a claim lost as %s is audited as %s", async (kind, failureReason) => {
        mocks.claimSsoRecoveryIntent.mockResolvedValue({ kind });

        await expect(completeSsoRecovery(proven())).rejects.toThrow("OAuthAccountNotLinked");
        expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
          expect.objectContaining({
            action: "sso_recovery_failed",
            newObject: expect.objectContaining({ failureReason }),
          })
        );
      });

      test("a link whose intent could not be spent keeps its claim", async () => {
        mocks.consumeSsoRecoveryIntent.mockResolvedValue(false);

        await completeSsoRecovery(proven());

        expect(syncSsoIdentityForUser).toHaveBeenCalled();
        expect(mocks.releaseClaim).not.toHaveBeenCalled();
      });

      /**
       * The kept claim lapses at its TTL; the intent the link could not spend does not. A cancel that claims
       * it then must not record a cancellation for an identity that is already linked.
       */
      test("a cancel after a committed link whose intent survived records no cancellation", async () => {
        // What the link left: the identity on the intent's user, and the intent still live and claimable.
        vi.mocked(prisma.account.findUnique).mockResolvedValue({ userId: "user_1" } as never);

        const outcome = cancelSsoRecovery(proven());

        await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe(
          "intent_unusable"
        );
        expect(prisma.account.findUnique).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              provider_providerAccountId: { provider: "google", providerAccountId: "provider-account-1" },
            },
          })
        );
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
        expect(mocks.queueAuditEventBackground).not.toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "cancelled_by_user" }),
          })
        );
        expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "intent_already_spent" }),
          })
        );
      });

      // Held by someone else, the identity never came from this recovery, whose link could only fail.
      test("an identity linked to another account does not stop the cancel", async () => {
        vi.mocked(prisma.account.findUnique).mockResolvedValue({ userId: "user_2" } as never);

        await cancelSsoRecovery(proven());

        expect(mocks.consumeSsoRecoveryIntent).toHaveBeenCalledWith("test-state");
        expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "cancelled_by_user" }),
          })
        );
      });

      // A failed read decides nothing: the session stays, the intent stays live, and the cancel can be retried.
      test("a cancel whose linked-account read fails keeps the session and the intent", async () => {
        vi.mocked(prisma.account.findUnique).mockRejectedValueOnce(new Error("connection reset"));

        const outcome = cancelSsoRecovery(proven());

        const error = await outcome.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SsoRecoveryError);
        expect((error as SsoRecoveryError).failure).toBe("intent_unusable");
        expect(getSsoRecoveryRefusal(error as SsoRecoveryError).revokesSession).toBe(false);
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
        expect(mocks.queueAuditEventBackground).not.toHaveBeenCalledWith(
          expect.objectContaining({
            newObject: expect.objectContaining({ failureReason: "cancelled_by_user" }),
          })
        );
      });

      /**
       * The address is checked before the claim; an email change that commits after that check must not
       * get linked anyway. The transaction re-reads it holding the user row, and refuses on a mismatch.
       */
      test("an address that changed after the guards ran stops the link inside its transaction", async () => {
        lockedUserEmail.value = "changed@example.com";

        const outcome = completeSsoRecovery(proven());

        await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("rejected");
        expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
        expect(txTwoFactorDeleteMany).not.toHaveBeenCalled();
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
        // Traced like the same mismatch caught by the guard.
        expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
          expect.objectContaining({ newObject: expect.objectContaining({ failureReason: "user_mismatch" }) })
        );
        // Rolled back, so the recovery is free again for a retry.
        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
      });

      /**
       * Two recoveries for one user hold different intents, so both pass the guards on an unverified
       * address. The second waits on the row lock while the first verifies it, and must then decide the
       * reclaim from the locked row: stripping again would sweep the sessions the first one kept.
       */
      test("an address verified by a concurrent recovery is not reclaimed a second time", async () => {
        vi.mocked(prisma.user.findUnique).mockResolvedValue({
          ...verifiedUser,
          emailVerified: false,
        } as never);
        lockedEmailVerified.value = true;

        await completeSsoRecovery({ ...proven(), sessionToken: "kept-token" });

        expect(syncSsoIdentityForUser).toHaveBeenCalled();
        expect(txTwoFactorDeleteMany).not.toHaveBeenCalled();
        expect(revokeUserSessionsExcept).not.toHaveBeenCalled();
        expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
      });

      test("a link that rolls back gives its claim back, so the recovery can be retried", async () => {
        vi.mocked(prisma.$transaction).mockRejectedValue(new Error("rolled back"));

        await expect(completeSsoRecovery(proven())).rejects.toThrow("rolled back");
        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
        expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
      });

      test("a cancel holds its claim until the intent is spent, then gives it back", async () => {
        let spend: (consumed: boolean) => void = () => undefined;
        mocks.consumeSsoRecoveryIntent.mockImplementation(
          () => new Promise<boolean>((resolve) => (spend = resolve))
        );

        const cancelled = cancelSsoRecovery(proven());

        // Released any earlier, a Link could take the intent the cancel is spending.
        await vi.waitFor(() => expect(mocks.consumeSsoRecoveryIntent).toHaveBeenCalledWith("test-state"));
        expect(mocks.releaseClaim).not.toHaveBeenCalled();

        spend(true);
        await cancelled;

        expect(mocks.releaseClaim).toHaveBeenCalledTimes(1);
      });
    });

    test("points at the confirmation page for a state", () => {
      expect(getSsoRecoveryConfirmUrl("abc")).toBe("http://localhost:3000/sso-recovery/confirm?state=abc");
    });

    test.each([
      [
        "unproven",
        new SsoRecoveryError("unproven", "http://localhost:3000/secret"),
        "sso_recovery_link_not_opened",
        null,
        false,
      ],
      [
        "intent_unusable",
        new SsoRecoveryError("intent_unusable", "http://localhost:3000/secret"),
        "OAuthAccountNotLinked",
        null,
        false,
      ],
      [
        "rejected with its own callback",
        new SsoRecoveryError("rejected", "http://localhost:3000/secret"),
        "OAuthAccountNotLinked",
        "http://localhost:3000/secret",
        true,
      ],
      ["an unexpected error", new Error("boom"), "OAuthAccountNotLinked", null, true],
    ])("maps %s to its redirect and its session cost", (_label, error, code, callbackUrl, revokesSession) => {
      const refusal = getSsoRecoveryRefusal(error);
      const redirect = new URL(refusal.redirectUrl, "http://localhost:3000");

      expect(`${redirect.origin}${redirect.pathname}`).toBe("http://localhost:3000/auth/login");
      expect(redirect.searchParams.get("error")).toBe(code);
      // `get` decodes, so this is the callback the login page follows, not a substring of the query.
      expect(redirect.searchParams.get("callbackUrl")).toBe(callbackUrl);
      expect(refusal.revokesSession).toBe(revokesSession);
    });
  });
});

import {
  completeWithValidProof,
  legacyCleared,
  txAccountFindUnique,
  txAccountUpdateMany,
  txTwoFactorDeleteMany,
  withApiKeys,
} from "./__mocks__/sso-recovery-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { flushAfter } from "@/integration/after";
import { finalizeSuccessfulSignIn } from "@/modules/auth/lib/sign-in-tracking";
import {
  sendSsoIdentityLinkedEmail,
  sendSsoRecoveryFactorsRemovedEmail,
} from "@/modules/email/lib/account-security-emails";

/** The mails a completed recovery sends: the factors it removed, or the sign-in it added. */
describe("sso-recovery", () => {
  // `vi.clearAllMocks` in the shared setup clears calls, not implementations, so a mailer a test made
  // reject or return false would otherwise still do so in the next one.
  beforeEach(() => {
    vi.mocked(sendSsoRecoveryFactorsRemovedEmail).mockReset();
    vi.mocked(sendSsoIdentityLinkedEmail).mockReset();
  });

  /**
   * ENG-2633. The strip is correct for a squatter and a silent security downgrade for an owner who
   * never verified their address — and on the shipped self-hosted defaults, where verification blocks
   * nothing, the owner is the likelier of the two. Nothing here can tell them apart, so the account
   * holder has to be told what was removed instead.
   */
  describe("notifying the user about removed factors", () => {
    const asUnverifiedUser = () =>
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "de-DE",
        emailVerified: false,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
      } as never);

    const completeRecovery = () =>
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_1",
        sessionToken: "current-session-token",
      });

    test("names what was removed, in the user's own locale", async () => {
      asUnverifiedUser();

      await completeRecovery();

      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith({
        email: "john.doe@example.com",
        locale: "de-DE",
        passwordRemoved: true,
        twoFactorRemoved: true,
        apiKeysRemoved: false,
      });
    });

    /**
     * ENG-2634. An account with neither sign-in factor set can still have minted API keys, and for a
     * legitimate owner those are the removal with a blast radius — integrations stop working — so the
     * keys alone have to be enough to send the mail.
     */
    test("reports deleted API keys on their own, when neither sign-in factor was set", async () => {
      asUnverifiedUser();
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 });
      txAccountUpdateMany.mockResolvedValue({ count: 0 });
      withApiKeys(["apikey_1"]);

      await completeRecovery();

      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith(
        expect.objectContaining({ passwordRemoved: false, twoFactorRemoved: false, apiKeysRemoved: true })
      );
    });

    // Each flag reports what this account actually had, so the mail never claims to have removed a
    // factor the user never enrolled.
    test("reports only the factors that were really there", async () => {
      asUnverifiedUser();
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 }); // no second factor enrolled

      await completeRecovery();

      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith(
        expect.objectContaining({ passwordRemoved: true, twoFactorRemoved: false })
      );
    });

    /**
     * The under-reporting trap. 2FA lives in two stores and the strip clears both, but a user who
     * enrolled before the ENG-1824 bridge landed has only the legacy `User.twoFactorEnabled` latch and no
     * `TwoFactor` row — so counting rows alone would tell exactly that user their second factor was left
     * alone, on the one occasion it was taken away.
     */
    test("reports the second factor for a legacy enrolment with no TwoFactor row", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "en-US",
        emailVerified: false,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
      } as never);
      legacyCleared.twoFactor = 1; // this transaction flipped the legacy latch...
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 }); // ...and there was no row to count

      await completeRecovery();

      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith(
        expect.objectContaining({ twoFactorRemoved: true })
      );
    });

    /**
     * The password half of the same trap. A pre-cutover account keeps its hash in `User.password` and
     * may have no credential `Account` row at all, so counting only those rows would tell that user
     * their password survived — on the one occasion it did not.
     */
    test("reports the password for a legacy hash with no credential account", async () => {
      asUnverifiedUser();
      txAccountUpdateMany.mockResolvedValue({ count: 0 }); // no credential row...
      legacyCleared.password = 1; // ...but a legacy hash was cleared
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 }); // and no second factor was touched

      await completeRecovery();

      // `twoFactorRemoved: false` is the half that only holds once the two legacy writes are told
      // apart — with a shared count it would read `true` off the password's own result.
      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledWith(
        expect.objectContaining({ passwordRemoved: true, twoFactorRemoved: false })
      );
    });

    // `user` is read before the transaction opens, so it can say the 2FA latch is up after the account
    // holder turned 2FA off in another tab. The address is still unverified, so the strip runs, but its
    // filtered write matches nothing, and the owner must not be mailed about a factor they removed
    // themselves. (A second recovery racing the first is a different case: it waits on the user row lock
    // and finds the address verified, so it does not strip at all — "an address verified by a concurrent
    // recovery is not reclaimed a second time" in sso-recovery-confirmation.test.ts.)
    test("a latch already cleared since the pre-transaction read reports nothing", async () => {
      // The stale pre-transaction read still says the latch is up — that is the whole trap. Only the
      // filtered write inside the transaction knows this recovery was not the one that flipped it.
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "de-DE",
        emailVerified: false,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
        twoFactorEnabled: true,
      } as never);
      legacyCleared.twoFactor = 0; // the owner's own 2FA disable committed first
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 });
      txAccountUpdateMany.mockResolvedValue({ count: 0 });

      await completeRecovery();

      // The strip did run: this is the filtered count deciding, not the reclaim being skipped.
      expect(txTwoFactorDeleteMany).toHaveBeenCalled();
      expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
    });

    // `sendEmail` returns false without throwing when SMTP is unconfigured, so the catch never sees it.
    // Silence there means a second factor was removed and nobody was told — the exact failure this
    // notification exists to prevent, so it has to be attributable in the log.
    test("logs when the mail is not delivered rather than failing silently", async () => {
      asUnverifiedUser();
      vi.mocked(sendSsoRecoveryFactorsRemovedEmail).mockResolvedValue(false);

      await expect(completeRecovery()).resolves.toBeDefined();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user_1" }),
        expect.stringContaining("notification email was not sent")
      );
      // An undelivered removal mail is logged, not replaced by the sign-in-added notice.
      await flushAfter();
      expect(sendSsoIdentityLinkedEmail).not.toHaveBeenCalled();
    });

    // An account with neither factor set has lost nothing, so a removal notice would be noise; the sign-in
    // the recovery added is still an account change, announced on its own.
    test("sends no removal notice when there was nothing to remove, only the sign-in-added notice", async () => {
      asUnverifiedUser();
      txTwoFactorDeleteMany.mockResolvedValue({ count: 0 });
      txAccountUpdateMany.mockResolvedValue({ count: 0 });

      await completeRecovery();
      await flushAfter();

      expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
      expect(sendSsoIdentityLinkedEmail).toHaveBeenCalledTimes(1);
    });

    test("says nothing when the account was already verified and nothing was stripped", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "en-US",
        emailVerified: true,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
      } as never);

      await completeRecovery();

      expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
    });

    // The strip has already committed by this point, so a mailer outage must not turn a completed
    // recovery into a failed sign-in — the user would be locked out of an account that has already
    // changed shape.
    test("completes the recovery even when the mail cannot be sent", async () => {
      asUnverifiedUser();
      vi.mocked(sendSsoRecoveryFactorsRemovedEmail).mockRejectedValue(new Error("smtp down"));

      await expect(completeRecovery()).resolves.toBe("http://localhost:3000/environments/env_1");
      expect(finalizeSuccessfulSignIn).toHaveBeenCalled();
      // A failed removal mail is not replaced by the sign-in-added notice either.
      await flushAfter();
      expect(sendSsoIdentityLinkedEmail).not.toHaveBeenCalled();
    });
  });

  // ENG-7420: adding a sign-in method is an account change, announced like a password or 2FA change.
  describe("telling the user a sign-in was added", () => {
    const asVerifiedUser = () =>
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "fr-FR",
        emailVerified: true,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
      } as never);

    const completeRecovery = () =>
      completeWithValidProof({
        stateId: "test-state",
        sessionUserId: "user_1",
        sessionToken: "current-session-token",
      });

    test("names the linked provider, in the user's own locale, when nothing was removed", async () => {
      asVerifiedUser();
      vi.mocked(sendSsoIdentityLinkedEmail).mockResolvedValue(true);

      await completeRecovery();
      // After the response, so a slow mail server can't hold the redirect.
      expect(sendSsoIdentityLinkedEmail).not.toHaveBeenCalled();
      await flushAfter();

      expect(sendSsoIdentityLinkedEmail).toHaveBeenCalledWith({
        email: "john.doe@example.com",
        locale: "fr-FR",
        providerName: "Google",
      });
      expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
    });

    // A replay of a recovery whose intent could not be spent links nothing new: no second notice.
    test("sends no notice when the identity was already linked to this user", async () => {
      asVerifiedUser();
      vi.mocked(sendSsoIdentityLinkedEmail).mockResolvedValue(true);
      txAccountFindUnique.mockResolvedValueOnce({ userId: "user_1" });

      await completeRecovery();
      await flushAfter();

      expect(txAccountFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { provider_providerAccountId: expect.objectContaining({ provider: "google" }) },
        })
      );
      expect(sendSsoIdentityLinkedEmail).not.toHaveBeenCalled();
      expect(sendSsoRecoveryFactorsRemovedEmail).not.toHaveBeenCalled();
    });

    // The factors-removed mail already says a single sign-on sign-in happened; two mails would be noise.
    test("sends only the factors-removed mail when the recovery stripped credentials", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "en-US",
        emailVerified: false,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
      } as never);
      // Delivered, so the one mail the user gets is the one that went out.
      vi.mocked(sendSsoRecoveryFactorsRemovedEmail).mockResolvedValue(true);

      await completeRecovery();
      await flushAfter();

      expect(sendSsoRecoveryFactorsRemovedEmail).toHaveBeenCalledTimes(1);
      expect(sendSsoIdentityLinkedEmail).not.toHaveBeenCalled();
    });

    test("completes the recovery when the notice fails, and logs it", async () => {
      asVerifiedUser();
      vi.mocked(sendSsoIdentityLinkedEmail).mockRejectedValue(new Error("smtp down"));

      await expect(completeRecovery()).resolves.toBe("http://localhost:3000/environments/env_1");
      expect(finalizeSuccessfulSignIn).toHaveBeenCalled();
      await flushAfter();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user_1", provider: "google" }),
        expect.stringContaining("linked a sign-in")
      );
    });

    test("logs a notice the mailer did not deliver", async () => {
      asVerifiedUser();
      vi.mocked(sendSsoIdentityLinkedEmail).mockResolvedValue(false);

      await completeRecovery();
      await flushAfter();

      expect(logger.error).toHaveBeenCalledWith(
        { userId: "user_1", provider: "google" },
        expect.stringContaining("notice was not sent")
      );
    });
  });
});

import { mocks } from "./__mocks__/sso-recovery-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { buildVerificationRequestedPath } from "@/modules/auth/lib/verification-links";
import { sendVerificationEmail } from "@/modules/email";
import { syncSsoIdentityForUser } from "./account-linking";
import { SsoRecoveryError } from "./recovery-outcomes";
import { createSsoRecoveryProof } from "./recovery-proof";
import { completeSsoRecovery, startSsoRecovery } from "./sso-recovery";

/** Only the browser that opened the emailed link can complete the recovery (ENG-7310). */
describe("sso-recovery", () => {
  describe("binding completion to the browser that opened the emailed link (ENG-7310)", () => {
    const expectUnprovenRejection = async (recoveryProof: string | undefined) => {
      const outcome = completeSsoRecovery({
        stateId: "test-state",
        recoveryProof,
        sessionUserId: "user_1",
      });

      await expect(outcome).rejects.toThrow("OAuthAccountNotLinked");
      await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("unproven");
      // Fails before any write, and before the session is even looked at.
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
      expect(mocks.consumeSsoRecoveryIntent).not.toHaveBeenCalled();
      expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sso_recovery_failed",
          userId: "user_1",
          newObject: expect.objectContaining({ failureReason: "missing_recovery_proof" }),
        })
      );
    };

    test("a signed-in account holder's browser cannot complete a recovery it did not open the link for", async () => {
      // The attacker's browser starts recovery with an identity claiming the victim's address, and is
      // handed the completion URL. Everything it needs is what the victim's browser then sends.
      vi.mocked(sendVerificationEmail).mockResolvedValue(true);
      // The completion reads back the intent this start stored, not the shared Google fixture, so the
      // attacker's provider and subject are what reach the proof check.
      const intents = new Map<string, unknown>();
      mocks.createSsoRecoveryIntent.mockImplementation((intent: Record<string, unknown>) => {
        intents.set("attacker-state", { ...intent, createdAt: Date.now() });
        return Promise.resolve("attacker-state");
      });
      mocks.readSsoRecoveryIntent.mockImplementation((stateId: string) =>
        Promise.resolve(intents.get(stateId) ?? null)
      );
      await startSsoRecovery({
        existingUser: {
          id: "user_1",
          email: "john.doe@example.com",
          locale: "en-US",
          emailVerified: true,
          isActive: true,
          identityProvider: "email",
          identityProviderAccountId: null,
          twoFactorEnabled: true,
        },
        provider: "openid",
        account: { type: "oauth", provider: "openid", providerAccountId: "attacker-sub" },
        callbackUrl: "http://localhost:3000/",
      });
      const completionUrl = vi.mocked(buildVerificationRequestedPath).mock.calls[0][0].callbackUrl!;
      const stateId = new URL(completionUrl).searchParams.get("state")!;

      const outcome = completeSsoRecovery({ stateId, sessionUserId: "user_1" });

      await expect(outcome).rejects.toThrow("OAuthAccountNotLinked");
      // `unproven`, not a later guard: the session matches the intent, so on main this linked.
      await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("unproven");
      expect(mocks.readSsoRecoveryIntent).toHaveBeenCalledWith("attacker-state");
      expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "sso_recovery_failed",
          userId: "user_1",
          newObject: expect.objectContaining({ provider: "openid", failureReason: "missing_recovery_proof" }),
        })
      );
      expect(syncSsoIdentityForUser).not.toHaveBeenCalled();
    });

    test("rejects a completion with no proof", async () => {
      await expectUnprovenRejection(undefined);
    });

    test("rejects a proof minted for another recovery", async () => {
      await expectUnprovenRejection(createSsoRecoveryProof("user_1", "another-state"));
    });

    test("rejects a proof minted for another user's link", async () => {
      await expectUnprovenRejection(createSsoRecoveryProof("user_2", "test-state"));
    });

    test("rejects a malformed proof", async () => {
      await expectUnprovenRejection(`${createSsoRecoveryProof("user_1", "test-state")}x`);
    });

    test("checks the proof before the session, so a proofless browser is never told about the session", async () => {
      const outcome = completeSsoRecovery({ stateId: "test-state", sessionUserId: "user_2" });

      await expect(outcome.catch((error: SsoRecoveryError) => error.failure)).resolves.toBe("unproven");
    });

    test("completes once the proof matches the intent's user and state", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "user_1",
        email: "john.doe@example.com",
        locale: "en-US",
        emailVerified: true,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
        twoFactorEnabled: false,
      } as never);

      await expect(
        completeSsoRecovery({
          stateId: "test-state",
          recoveryProof: createSsoRecoveryProof("user_1", "test-state"),
          sessionUserId: "user_1",
        })
      ).resolves.toBe("http://localhost:3000/environments/env_1");
      expect(syncSsoIdentityForUser).toHaveBeenCalled();
    });
  });
});

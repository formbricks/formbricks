import { mocks } from "./__mocks__/sso-recovery-setup";
import { describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { buildVerificationRequestedPath } from "@/modules/auth/lib/verification-links";
import { sendVerificationEmail } from "@/modules/email";
import { startSsoRecovery } from "./sso-recovery";

/** Starting a recovery: the emailed link it sends, and how a failed start is audited and logged. */
describe("sso-recovery", () => {
  test("preserves the recovery purpose when building the verification requested path", async () => {
    vi.mocked(sendVerificationEmail).mockResolvedValue(true);
    // The real builder, so the page the user lands on is the one checked, not the arguments alone.
    const links = await vi.importActual<typeof import("@/modules/auth/lib/verification-links")>(
      "@/modules/auth/lib/verification-links"
    );
    vi.mocked(buildVerificationRequestedPath).mockImplementation(links.buildVerificationRequestedPath);

    const result = await startSsoRecovery({
      existingUser: {
        id: "user_1",
        email: "john.doe@example.com",
        locale: "en-US",
        emailVerified: false,
        isActive: true,
        identityProvider: "email",
        identityProviderAccountId: null,
        twoFactorEnabled: false,
      },
      provider: "google",
      account: {
        type: "oauth",
        provider: "google",
        providerAccountId: "provider-account-1",
      },
      callbackUrl: "http://localhost:3000/environments/env_1",
    });

    expect(sendVerificationEmail).toHaveBeenCalledWith({
      id: "user_1",
      email: "john.doe@example.com",
      locale: "en-US",
      callbackUrl: "http://localhost:3000/api/auth/sso/recovery/complete?state=state-id",
      purpose: "sso_recovery",
      ssoRecoveryStateId: "state-id",
      ssoRecoveryProviderName: "Google",
    });
    expect(buildVerificationRequestedPath).toHaveBeenCalledWith({
      token: "email-token",
      callbackUrl: "http://localhost:3000/api/auth/sso/recovery/complete?state=state-id",
      purpose: "sso_recovery",
    });
    const landing = new URL(result, "http://localhost");
    expect(landing.pathname).toBe("/auth/verification-requested");
    expect(landing.searchParams.get("token")).toBe("email-token");
    expect(landing.searchParams.get("purpose")).toBe("sso_recovery");
    expect(landing.searchParams.get("callbackUrl")).toBe(
      "http://localhost:3000/api/auth/sso/recovery/complete?state=state-id"
    );
  });

  test("records a failed recovery start by its step when the verification email cannot be sent", async () => {
    // The message of a mailer error can carry the recipient or the SMTP response text.
    const mailerError = new Error("550 rejected john.doe@example.com");
    vi.mocked(sendVerificationEmail).mockRejectedValue(mailerError);

    await expect(
      startSsoRecovery({
        existingUser: {
          id: "user_1",
          email: "john.doe@example.com",
          locale: "en-US",
          emailVerified: false,
          isActive: true,
          identityProvider: "email",
          identityProviderAccountId: null,
          twoFactorEnabled: false,
        },
        provider: "google",
        account: {
          type: "oauth",
          provider: "google",
          providerAccountId: "provider-account-1",
        },
        callbackUrl: "https://evil.example/phish",
      })
    ).rejects.toBe(mailerError);

    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        status: "failure",
        userId: "user_1",
        newObject: expect.objectContaining({
          callbackUrl: "http://localhost:3000",
          failureReason: "verification_email_failed",
        }),
      })
    );
    expect(JSON.stringify(mocks.queueAuditEventBackground.mock.calls)).not.toContain("550 rejected");
  });

  // An unconfigured mailer returns false rather than throwing: the user must land on the failure page, not on
  // "check your inbox" for a link that never went out.
  test("fails the start, recorded by its step, when the verification email was not sent", async () => {
    vi.mocked(sendVerificationEmail).mockResolvedValue(false);

    await expect(
      startSsoRecovery({
        existingUser: {
          id: "user_1",
          email: "john.doe@example.com",
          locale: "en-US",
          emailVerified: false,
          isActive: true,
          identityProvider: "email",
          identityProviderAccountId: null,
          twoFactorEnabled: false,
        },
        provider: "google",
        account: { type: "oauth", provider: "google", providerAccountId: "provider-account-1" },
        callbackUrl: "",
      })
    ).rejects.toThrow("The SSO recovery email was not sent");

    expect(buildVerificationRequestedPath).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        newObject: expect.objectContaining({ failureReason: "verification_email_failed" }),
      })
    );
    expect(mocks.queueAuditEventBackground).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "sso_recovery_started" })
    );
  });

  test("records a failed recovery start by its step when the intent cannot be created", async () => {
    mocks.createSsoRecoveryIntent.mockRejectedValueOnce(new Error("redis unavailable"));

    await expect(
      startSsoRecovery({
        existingUser: {
          id: "user_1",
          email: "john.doe@example.com",
          locale: "en-US",
          emailVerified: false,
          isActive: true,
          identityProvider: "email",
          identityProviderAccountId: null,
          twoFactorEnabled: false,
        },
        provider: "google",
        account: { type: "oauth", provider: "google", providerAccountId: "provider-account-1" },
        callbackUrl: "",
      })
    ).rejects.toThrow("redis unavailable");

    expect(sendVerificationEmail).not.toHaveBeenCalled();
    expect(mocks.queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sso_recovery_failed",
        newObject: expect.objectContaining({ failureReason: "intent_creation_failed" }),
      })
    );
  });

  test("logs a failed recovery start by error name and frames, without its message", async () => {
    const failedLogError = vi.fn();
    const withContext = vi.mocked(logger.withContext);
    const original = withContext.getMockImplementation();
    withContext.mockImplementation(((context: { event?: string }) => ({
      error: context.event === "sso_recovery_failed" ? failedLogError : vi.fn(),
      info: vi.fn(),
    })) as never);
    // The message of a mailer error can carry the recipient or SMTP response text. A known frame below the
    // header, so the log is shown to keep the frames while dropping the message.
    const mailerError = new Error("550 rejected john.doe@example.com");
    mailerError.stack = `Error: 550 rejected john.doe@example.com\n    at sendMail (mailer.ts:42:7)`;
    vi.mocked(sendVerificationEmail).mockRejectedValue(mailerError);

    try {
      await expect(
        startSsoRecovery({
          existingUser: {
            id: "user_1",
            email: "john.doe@example.com",
            locale: "en-US",
            emailVerified: false,
            isActive: true,
            identityProvider: "email",
            identityProviderAccountId: null,
            twoFactorEnabled: false,
          },
          provider: "google",
          account: { type: "oauth", provider: "google", providerAccountId: "provider-account-1" },
          callbackUrl: "",
        })
      ).rejects.toThrow("550 rejected");
    } finally {
      withContext.mockImplementation(original!);
    }

    expect(failedLogError).toHaveBeenCalledWith(
      expect.objectContaining({
        errName: "Error",
        errStack: "    at sendMail (mailer.ts:42:7)",
        userId: "user_1",
        provider: "google",
      }),
      "Failed to start SSO recovery"
    );
    expect(JSON.stringify(failedLogError.mock.calls)).not.toContain("john.doe@example.com");
    expect(JSON.stringify(failedLogError.mock.calls)).not.toContain("550 rejected");
  });
});

import { cookieMocks, flushAfter, mockUser, resend, signupIntentMocks } from "./__mocks__/route-setup";
import { describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { auth } from "@/modules/auth/lib/auth";
import { getUserByEmail } from "@/modules/auth/lib/user";
import { applyIPRateLimit, applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { sendVerificationEmail } from "@/modules/email";

describe("POST /api/internal/verification-emails — rate limiting", () => {
  test("spends the client IP's budget, with its config, before looking the address up", async () => {
    await resend();

    expect(applyIPRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.verifyEmail);
    expect(applyIPRateLimit).toHaveBeenCalledBefore(vi.mocked(getUserByEmail));
  });

  test("answers 429, looks nothing up and audits nothing when the IP budget is spent", async () => {
    vi.mocked(applyIPRateLimit).mockRejectedValue(
      new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
    );

    const response = await resend();

    expect(response.status).toBe(429);
    expect((await response.json()).detail).toBe(
      "Maximum number of requests reached. Please try again later."
    );
    expect(getUserByEmail).not.toHaveBeenCalled();
    expect(sendVerificationEmail).not.toHaveBeenCalled();
    expect(queueAuditEvent).not.toHaveBeenCalled();
  });

  // Anyone can ask for an account's verification email, so it is counted per account too: strangers on
  // many IPs must not spend the recipient's whole cap and leave the user's own resend with none (ENG-3823).
  test("counts each resend against the account", async () => {
    await resend();
    await flushAfter();

    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.verifyEmailPerAccount, mockUser.id);
  });

  // The budget runs after the answer, so a limiter failure is logged and skips the send rather than
  // turning into a 500 the caller could use to tell addresses apart.
  test("answers 204 and skips the send when the per-account limiter itself fails", async () => {
    vi.mocked(applyRateLimit).mockRejectedValue(new Error("redis down"));

    expect((await resend()).status).toBe(204);
    await flushAfter();
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  // A spent cap must look like a sent email: only unverified accounts reach it, so an error here would
  // tell anyone which addresses have one (ENG-3823). It carries the same intent-shaped cookie too, or a
  // capped address's resend would answer without one and complete ENG-7094's two-step oracle.
  test("answers 204 once the account's resends are spent, so it reveals nothing", async () => {
    vi.mocked(applyRateLimit).mockRejectedValue(
      new TooManyRequestsError("Maximum number of requests reached")
    );

    expect((await resend()).status).toBe(204);
    await flushAfter();
    expect(signupIntentMocks.createDecoySignupIntentToken).toHaveBeenCalledTimes(1);
    expect(cookieMocks.set).toHaveBeenCalledWith(
      "formbricks.signup_intent",
      "fresh-decoy-token",
      expect.anything()
    );
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  test("spends the IP budget even when the user doesn't exist", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(null);

    expect((await resend()).status).toBe(204);
    expect(applyIPRateLimit).toHaveBeenCalledWith(rateLimitConfigs.auth.verifyEmail);
  });
});

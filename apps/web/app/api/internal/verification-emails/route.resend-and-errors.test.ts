import {
  cookieMocks,
  flushAfter,
  mockUser,
  recoveryIntentMocks,
  resend,
  signupIntentMocks,
  validInput,
} from "./__mocks__/route-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SSO_RECOVERY_LINK_EXPIRED_ERROR_CODE } from "@formbricks/types/errors";
import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { MAX_CALLBACK_URL_LENGTH } from "@/lib/utils/url";
import { auth } from "@/modules/auth/lib/auth";
import { getUserByEmail } from "@/modules/auth/lib/user";
import { applyIPRateLimit, applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { sendVerificationEmail } from "@/modules/email";

const mockVerifiedUser = {
  id: "user123",
  email: "test@example.com",
  emailVerified: true, // boolean post-cutover (ENG-1054); keep fixtures off the legacy Date contract
  name: "Test User",
  locale: "en-US",
  identityProvider: "email",
  isActive: true,
};
const RECOVERY_CALLBACK = "http://localhost:3000/api/auth/sso/recovery/complete?state=test-state";
const liveIntent = (email = mockVerifiedUser.email) => ({
  callbackUrl: "http://localhost:3000",
  email,
  provider: "google",
  providerAccountId: "provider_123",
  userId: mockVerifiedUser.id,
  createdAt: Date.now(),
});

const auditEvents = () => vi.mocked(queueAuditEvent).mock.calls.map(([event]) => event);

describe("POST /api/internal/verification-emails — resend flow", () => {
  test("sends the verification email through Better Auth when the address is not yet verified", async () => {
    const response = await resend();
    await flushAfter();

    expect(response.status).toBe(204);
    expect(getUserByEmail).toHaveBeenCalledWith(validInput.email);
    expect(auth.api.sendVerificationEmail).toHaveBeenCalledWith({
      body: { email: mockUser.email, callbackURL: undefined },
      headers: expect.any(Headers),
    });
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  test("preserves a valid callback URL", async () => {
    await resend({ ...validInput, callbackUrl: "http://localhost:3000/invite?token=invite-token" });
    await flushAfter();

    expect(auth.api.sendVerificationEmail).toHaveBeenCalledWith({
      body: { email: mockUser.email, callbackURL: "http://localhost:3000/invite?token=invite-token" },
      headers: expect.any(Headers),
    });
  });

  test("discards an invalid callback URL", async () => {
    await resend({ ...validInput, callbackUrl: "https://evil.example/phish" });
    await flushAfter();

    expect(auth.api.sendVerificationEmail).toHaveBeenCalledWith({
      body: { email: mockUser.email, callbackURL: undefined },
      headers: expect.any(Headers),
    });
  });

  test("answers 204 without sending when the address is already verified", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);

    expect((await resend()).status).toBe(204);
    expect(sendVerificationEmail).not.toHaveBeenCalled();
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
    // Nothing was sent, so strangers cannot use this to spend the account's resends (ENG-3823).
    expect(applyRateLimit).not.toHaveBeenCalled();
  });

  test("resends an SSO recovery email for a verified user", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);
    recoveryIntentMocks.readSsoRecoveryIntent.mockResolvedValue(liveIntent());
    recoveryIntentMocks.getSsoRecoveryPairedTtlSeconds.mockReturnValue(777);

    const response = await resend({ ...validInput, callbackUrl: RECOVERY_CALLBACK });
    await flushAfter();

    // The link and the intent have to get ONE lifetime, or the survivor of the two ends recovery on its
    // own: a longer-lived link signs the user in and then reports failure. `777` is not a TTL either call
    // site could arrive at by itself, so it fails if either computes its own instead of taking the pair.
    expect(recoveryIntentMocks.getSsoRecoveryPairedTtlSeconds).toHaveBeenCalledWith({
      ...liveIntent(),
      createdAt: expect.any(Number),
    });
    expect(recoveryIntentMocks.refreshSsoRecoveryIntent).toHaveBeenCalledWith("test-state", 777);
    expect(sendVerificationEmail).toHaveBeenCalledWith({
      id: mockVerifiedUser.id,
      email: mockVerifiedUser.email,
      locale: "en-US",
      callbackUrl: RECOVERY_CALLBACK,
      purpose: "sso_recovery",
      linkTtlSeconds: 777,
      // The resent link is bound to the same recovery as the first (ENG-7310).
      ssoRecoveryStateId: "test-state",
      // The mail names the provider the recovery would link (ENG-7420).
      ssoRecoveryProviderName: "Google",
    });
    expect(response.status).toBe(204);
  });

  /**
   * Next resolves `…/complete/` and `/api//auth/…/complete` to the completion route, so a stricter
   * comparison here made the resend no-op while this still answered success and the UI toasted it.
   */
  test.each([
    ["a trailing slash", "http://localhost:3000/api/auth/sso/recovery/complete/?state=test-state"],
    ["an interior repeat", "http://localhost:3000/api//auth/sso/recovery/complete?state=test-state"],
  ])("treats a recovery callback with %s as recovery", async (_label, callbackUrl) => {
    vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);
    recoveryIntentMocks.readSsoRecoveryIntent.mockResolvedValue(liveIntent());

    await resend({ ...validInput, callbackUrl });
    await flushAfter();

    expect(sendVerificationEmail).toHaveBeenCalledWith(expect.objectContaining({ purpose: "sso_recovery" }));
    expect(recoveryIntentMocks.refreshSsoRecoveryIntent).toHaveBeenCalled();
  });

  /**
   * The state id is recovery-shaped but nothing is stored under it. The server cannot tell an expired
   * intent from a consumed one or an invented one — `readSsoRecoveryIntent` returns `null` for all three
   * — so they get one answer, and it is the honest one for the case that actually happens.
   */
  test("reports an expired recovery link rather than a success with no mail sent", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);

    const response = await resend({
      ...validInput,
      callbackUrl: "http://localhost:3000/api/auth/sso/recovery/complete?state=forged-state",
    });

    expect(response.status).toBe(422);
    expect((await response.json()).details).toEqual({ reason: SSO_RECOVERY_LINK_EXPIRED_ERROR_CODE });
    expect(sendVerificationEmail).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual([expect.objectContaining({ status: "failure" })]);
  });

  test("falls back to a normal verification email when the recovery intent belongs to another address", async () => {
    recoveryIntentMocks.readSsoRecoveryIntent.mockResolvedValue({ ...liveIntent("other@example.com") });

    const response = await resend({ ...validInput, callbackUrl: RECOVERY_CALLBACK });
    await flushAfter();

    expect(auth.api.sendVerificationEmail).toHaveBeenCalledWith({
      body: { email: mockUser.email, callbackURL: RECOVERY_CALLBACK },
      headers: expect.any(Headers),
    });
    expect(response.status).toBe(204);
  });

  // ENG-7092: unknown, verified, unverified and budget-spent all answer the same, so the page is not a
  // lookup. The decoy cookie keeps the answer shaped like a resend too (ENG-7094).
  test("answers an unknown address exactly like a resend, with a decoy cookie", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(null);

    const response = await resend();
    await flushAfter();

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(signupIntentMocks.createDecoySignupIntentToken).toHaveBeenCalledTimes(1);
    expect(cookieMocks.set).toHaveBeenCalledWith(
      "formbricks.signup_intent",
      "fresh-decoy-token",
      expect.anything()
    );
    expect(sendVerificationEmail).not.toHaveBeenCalled();
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
  });

  // ENG-2562: a resent link gets a fresh hour while the intent cookie's clock started at sign-up, so the
  // route re-pairs a cookie the browser already holds for THIS user — never one it does not. ENG-7094:
  // every other answer carries a fresh decoy instead, so a `Set-Cookie`'s presence cannot tell an
  // address that just got an account from one that already had it.
  describe("Sign-up intent cookie shaping on resend (ENG-2562, ENG-7094)", () => {
    beforeEach(() => {
      cookieMocks.get.mockReturnValue({ value: "existing-intent-cookie" });
    });

    test("re-issues the cookie, with the same attributes, when the browser holds a valid one for this user", async () => {
      signupIntentMocks.classifySignupIntent.mockReturnValue("valid");

      await resend();

      expect(signupIntentMocks.classifySignupIntent).toHaveBeenCalledWith(
        "existing-intent-cookie",
        mockUser.id
      );
      expect(signupIntentMocks.createSignupIntentToken).toHaveBeenCalledWith(mockUser.id);
      expect(cookieMocks.set).toHaveBeenCalledWith("formbricks.signup_intent", "fresh-intent-token", {
        httpOnly: true,
        secure: false,
        path: "/",
        sameSite: "lax",
        maxAge: 3600,
      });
    });

    // ENG-7094: a decoy (or no usable cookie) is replaced with a fresh decoy, never with the absence
    // of a `Set-Cookie`: whether one came back must not tell the two sign-up paths apart.
    test.each([["absent"], ["invalid"], ["other_user"]])(
      "answers with a decoy when the browser's proof classifies as %s",
      async (classification) => {
        signupIntentMocks.classifySignupIntent.mockReturnValue(classification);

        await resend();

        expect(signupIntentMocks.createSignupIntentToken).not.toHaveBeenCalled();
        expect(signupIntentMocks.createDecoySignupIntentToken).toHaveBeenCalledTimes(1);
        expect(cookieMocks.set).toHaveBeenCalledWith("formbricks.signup_intent", "fresh-decoy-token", {
          httpOnly: true,
          secure: false,
          path: "/",
          sameSite: "lax",
          maxAge: 3600,
        });
      }
    );

    test("answers with a decoy when the user is already verified (no email sent)", async () => {
      vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);

      await resend();

      expect(signupIntentMocks.createDecoySignupIntentToken).toHaveBeenCalledTimes(1);
      expect(cookieMocks.set).toHaveBeenCalledWith(
        "formbricks.signup_intent",
        "fresh-decoy-token",
        expect.anything()
      );
    });
  });
});

describe("POST /api/internal/verification-emails — audit record", () => {
  test("records the send against the account it went to", async () => {
    await resend();
    await flushAfter();

    expect(auditEvents()).toEqual([
      expect.objectContaining({
        action: "verificationEmailSent",
        targetType: "user",
        targetId: mockUser.id,
        status: "success",
      }),
    ]);
  });

  test("records nothing when the address is already verified and nothing was sent", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(mockVerifiedUser as never);

    await resend();

    expect(auditEvents()).toEqual([]);
  });

  test("records nothing for an unknown address", async () => {
    vi.mocked(getUserByEmail).mockResolvedValue(null);

    await resend();

    expect(auditEvents()).toEqual([]);
  });
});

describe("POST /api/internal/verification-emails — errors and input", () => {
  test("lets a lookup failure through as a 500", async () => {
    vi.mocked(getUserByEmail).mockRejectedValue(new Error("Database error"));

    expect((await resend()).status).toBe(500);
    expect(applyIPRateLimit).toHaveBeenCalled();
  });

  test("answers 204 when the send fails after the response", async () => {
    vi.mocked(auth.api.sendVerificationEmail).mockRejectedValue(new Error("Email service error"));

    expect((await resend()).status).toBe(204);
    await flushAfter();
    expect(getUserByEmail).toHaveBeenCalled();
  });

  test.each([
    ["an empty email", { email: "" }],
    ["a malformed email", { email: "invalid-email" }],
    ["an unknown field", { ...validInput, userId: "someone" }],
    [
      `a callback URL over ${MAX_CALLBACK_URL_LENGTH} characters`,
      { ...validInput, callbackUrl: "x".repeat(MAX_CALLBACK_URL_LENGTH + 1) },
    ],
  ])("answers 400 for %s, before spending any budget", async (_label, body) => {
    expect((await resend(body)).status).toBe(400);
    expect(applyIPRateLimit).not.toHaveBeenCalled();
    expect(getUserByEmail).not.toHaveBeenCalled();
  });

  test(`refuses a body over ${PRE_LOGIN_BODY_LIMIT_BYTES} bytes with 413`, async () => {
    const body = JSON.stringify({ ...validInput, callbackUrl: "x".repeat(PRE_LOGIN_BODY_LIMIT_BYTES) });

    expect((await resend(body)).status).toBe(413);
  });

  test("refuses a cross-site request (CSRF), though there is no session to ride", async () => {
    expect((await resend(validInput, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(applyIPRateLimit).not.toHaveBeenCalled();
  });
});

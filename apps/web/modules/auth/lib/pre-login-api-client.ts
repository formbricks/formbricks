import type { TUserLocale } from "@formbricks/types/user";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

/**
 * Client fetchers for the pre-login pages: sign-up, and the pages reached from an email link. Each throws
 * a `V3ApiError` on a refusal. Same-origin `fetch`es from the app, which the routes' cross-origin check
 * requires.
 */

/** What the sign-up form sends. */
export type TSignupRequest = {
  name: string;
  email: string;
  password: string;
  userLocale?: TUserLocale;
  inviteToken?: string;
  turnstileToken?: string;
  subscribeToSecurityUpdates?: boolean;
  subscribeToProductUpdates?: boolean;
};

/**
 * Create a credential account. The answer is the same whether or not the address already had one, and
 * carries `emailToken`, the display token the "check your inbox" screen reads the address from. No
 * timeout: it checks the password against a breach corpus and sends the verification email.
 */
export const createSignup = (body: TSignupRequest) =>
  sendApiRequest<{ success: true; emailToken: string }>("/api/internal/signups", {
    method: "POST",
    body,
    timeoutMs: null,
  });

/**
 * Exchange the setup token of an instance without an administrator for the cookie that lets this browser
 * create one, by email or SSO.
 */
export const verifySetupToken = (token: string) =>
  sendApiRequest<void>("/api/internal/setup-token-verifications", { method: "POST", body: { token } });

/**
 * Ask for a password reset link. Answers the same for every address; the link (or an SSO sign-in hint) is
 * sent after the answer, so there is nothing slow to wait for.
 */
export const requestPasswordReset = (email: string) =>
  sendApiRequest<void>("/api/internal/password-reset-requests", { method: "POST", body: { email } });

/**
 * Send a new verification email, or an SSO recovery one when `callbackUrl` is a live recovery for this
 * address. No timeout: it sends the email before answering.
 */
export const resendVerificationEmail = (body: { email: string; callbackUrl?: string }) =>
  sendApiRequest<void>("/api/internal/verification-emails", { method: "POST", body, timeoutMs: null });

/**
 * Set a new password with the token from a reset email. Resolves to `{ otherSessionsSignedOut: false }`
 * when the password changed but other devices couldn't all be signed out; otherwise to nothing (a 204).
 */
export const completePasswordReset = (body: { token: string; password: string }) =>
  sendApiRequest<{ otherSessionsSignedOut: false } | undefined>("/api/internal/password-resets", {
    method: "POST",
    body,
  });

/** Confirm a new email address with the token from its confirmation email. */
export const verifyEmailChange = (token: string) =>
  sendApiRequest<void>("/api/internal/email-change-verifications", { method: "POST", body: { token } });

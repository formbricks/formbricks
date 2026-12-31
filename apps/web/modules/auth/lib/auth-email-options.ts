import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { TUserLocale } from "@formbricks/types/user";
import {
  EMAIL_AUTH_ENABLED,
  EMAIL_VERIFICATION_DISABLED,
  PASSWORD_RESET_TOKEN_LIFETIME_MINUTES,
} from "@/lib/constants";
import { hashSecret, verifySecret } from "@/lib/crypto";
import { afterResponse } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { EMAIL_VERIFICATION_TTL_SECONDS } from "./auth-cookies";
import { runAfterEmailVerificationHooks } from "./better-auth-email-verification";
import { isPasswordSignInRequest } from "./better-auth-request-context";
import { isInSignupRequest } from "./signup-request-context";

/** Resolve a user's locale for transactional emails (Better Auth's callback user omits it). */
export const getUserLocale = async (userId: string): Promise<TUserLocale> => {
  const dbUser = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return (dbUser?.locale ?? "en-US") as TUserLocale;
};

/**
 * Send one Better Auth verification link. Throws on failure — a throw or a falsy mailer return — after
 * logging it; see the `sendVerificationEmail` callback below for why both count and who catches.
 */
const deliverVerificationEmail = async (user: { id: string; email: string }, url: string): Promise<void> => {
  const { sendVerificationLinkEmail } = await import("@/modules/email");
  try {
    const sent = await sendVerificationLinkEmail({
      email: user.email,
      locale: await getUserLocale(user.id),
      verifyLink: url,
    });
    if (!sent) {
      throw new Error("Verification email was not sent (mailer reported no delivery)");
    }
  } catch (error) {
    // A capped verification email (ENG-3823) must look the same as a sent one: the resend paths
    // rethrow, so an error here only for unverified accounts would tell anyone which addresses have
    // one. The limit is logged where it refused.
    if (error instanceof TooManyRequestsError) {
      return;
    }
    // Domain only — never the address, the token, or the verify URL (all three are sensitive and
    // the URL grants account access). The error goes in by name and stack frames, not its message: a
    // message can carry user data (a Prisma or render error, or a mailer that stops wrapping SMTP
    // errors). `sendEmail` logs an SMTP failure itself, with its code; after the sign-up response this
    // line is the only other record of a failed send.
    logger.error(
      { ...loggableError(error), userId: user.id, emailDomain: user.email.split("@")[1] },
      "Failed to send verification email"
    );
    throw error;
  }
};

/** Better Auth `emailAndPassword`: credential sign-in, the password hash, and the reset-link email. */
export const emailAndPasswordOptions = {
  // EMAIL_AUTH_DISABLED=1 has to switch the credential endpoints off here, not just hide the form on
  // the login/signup pages (its only other use). Hardcoding `true` left
  // POST /api/auth/sign-in/email live on an instance the operator had configured as SSO-only, so any
  // account that still carried a password could sign in around the IdP — and around whatever the IdP
  // enforces, such as MFA, conditional access, or deprovisioning.
  enabled: EMAIL_AUTH_ENABLED,
  // Matches ZUserCurrentPassword (min 8 / max 128; ZUserPassword adds the 72-byte bcrypt limit); the upper+digit composition rule stays enforced
  // by ZUserPassword at the app layer (deferred policy modernization → design doc §10.6).
  minPasswordLength: 8,
  maxPasswordLength: 128,
  requireEmailVerification: !EMAIL_VERIFICATION_DISABLED, // match current behavior (same gating flag)
  autoSignIn: false, // match current (no auto-login before verification); also enumeration-safe
  resetPasswordTokenExpiresIn: PASSWORD_RESET_TOKEN_LIFETIME_MINUTES * 60, // seconds
  revokeSessionsOnPasswordReset: true, // BA default is false; today we delete all sessions on reset (§10.1)
  // Keep existing bcrypt (cost 12) so current hashes verify without forcing a reset (design doc D4).
  password: {
    hash: (password) => hashSecret(password),
    verify: ({ password, hash }) => verifySecret(password, hash),
  },
  // Reuse Formbricks' mailer. Dynamic import keeps the heavy email/nodemailer graph out of auth.ts's
  // app-wide static import chain (only loaded when a reset is actually sent).
  sendResetPassword: async ({ user, url }) => {
    const { sendPasswordResetLinkEmail } = await import("@/modules/email");
    // Same falsy-return trap as sendVerificationEmail below (ENG-2091): `sendEmail` returns false
    // without throwing when SMTP isn't configured, and Better Auth ignores the return value — so a
    // reset that never went out would leave no trace at all. Throwing makes it attributable. Note
    // Better Auth's `runInBackgroundOrAwait` catches and logs it rather than rethrowing, so the
    // forgot-password flow (`processPasswordResetRequest`, which runs after the response) sees no
    // error either way; the caller's answer cannot depend on it.
    const sent = await sendPasswordResetLinkEmail({
      email: user.email,
      locale: await getUserLocale(user.id),
      verifyLink: url,
      linkValidityInMinutes: PASSWORD_RESET_TOKEN_LIFETIME_MINUTES,
    });
    if (!sent) {
      throw new Error("Password reset email was not sent (mailer reported no delivery)");
    }
  },
  // No `onPasswordReset`: the follow-ups (grant revocation, notification, audit) run from the account
  // after-commit hook in `databaseHooks` below, which also runs when Better Auth's session-cache cleanup
  // fails after the commit and the endpoint never reaches the callback. See password-reset-follow-ups.ts.
} satisfies NonNullable<BetterAuthOptions["emailAndPassword"]>;

/** Better Auth `emailVerification`: when verification links go out, and how a failed send is reported. */
export const emailVerificationOptions = {
  // BA sends the verification email on signup (used by the sign-up route's flow). When
  // EMAIL_VERIFICATION_DISABLED the user still receives it but isn't blocked from signing in —
  // requireEmailVerification (above) gates that.
  sendOnSignUp: true,
  // Resend a fresh verification link when an unverified user tries to sign in with the right password
  // (the original sign-up link may have expired). Without this flag BA would throw EMAIL_NOT_VERIFIED
  // without sending anything, leaving no recovery path (ENG-1054). Since ENG-2099 that answer is
  // rewritten to the wrong-password one (`maskUnverifiedSignInAfterHandler`), so this email is the
  // only place the user learns they still have to verify.
  sendOnSignIn: true,
  // OFF since ENG-2562, and the reason is worth keeping: this used to be `true` "because clicking the
  // signed link proves email ownership". It does — but it does not prove the clicker chose the
  // account's PASSWORD, and conflating the two is account pre-hijacking. An attacker registers an
  // address that has no account yet with a password they pick, Formbricks mails the victim a
  // verification link, and the victim's click signs the victim into the attacker's account.
  //
  // The ENG-1746 UX it existed for (land in the app, not on /auth/login) is preserved for the case it
  // was actually meant to serve — the same browser that signed up — by
  // `verificationAutoSignInAfterHandler` in the `hooks.after` chain, which mints the session only
  // against a sign-up intent cookie. Leaving this `false` is what makes that fail-closed.
  autoSignInAfterVerification: false,
  // Shared with the sign-up intent cookie: the cookie has to outlive the link it is paired with, or a
  // legitimate same-browser sign-up silently loses its session. See auth-cookies.ts.
  expiresIn: EMAIL_VERIFICATION_TTL_SECONDS,
  // ENG-2091: a failed send must never present as a successful one. Two ways it can hide:
  //  1. a THROW — on the sign-up path Better Auth calls this through `runInBackgroundOrAwait`, whose
  //     catch only logs, so sign-up still resolves 200. (The resend endpoint awaits it directly and
  //     does propagate, which is why rethrowing below is what makes THAT path truthful.)
  //  2. a FALSY RETURN — `sendEmail` returns false without throwing when SMTP isn't configured, and
  //     Better Auth ignores the return value entirely. Silent on every path.
  // So: treat both as failures and make them attributable — log with the user id, and rethrow so the
  // path that DOES propagate (resend) fails loudly instead of claiming success.
  // Deliberately NOT surfaced in the sign-up response: that response must not vary by what happened to
  // one address, or it becomes an account-existence oracle (ENG-2099). The verification-requested
  // screen derives its "nothing was sent" state from IS_SMTP_CONFIGURED instead.
  //
  // ENG-7094: inside the sign-up route the send runs after the response. Better Auth only sends for
  // an address it just created, so waiting on SMTP there made a free address answer measurably slower
  // than a registered one. The sign-up path never surfaced a send failure anyway (see 1. above), and
  // `deliverVerificationEmail` logs its own, so nothing is lost by not awaiting it.
  //
  // ENG-2099: the same holds for the resend on a password sign-in. Better Auth sends only when the
  // password matched an unverified account, so awaiting SMTP there made that answer slower than the
  // identical wrong-password one. Better Auth also calls it through `runInBackgroundOrAwait`, so a
  // failed send never reached that response either.
  sendVerificationEmail: async ({ user, url }) => {
    if (isInSignupRequest() || isPasswordSignInRequest()) {
      afterResponse(() => deliverVerificationEmail(user, url).catch(() => undefined));
      return;
    }
    await deliverVerificationEmail(user, url);
  },
  // Composed: records the ENG-2562 "this request just verified someone" marker for the auto-sign-in
  // after-hook, then re-homes the "token" provider's Brevo-on-first-verification side effect. See
  // better-auth-email-verification.ts for why the marker goes first.
  afterEmailVerification: runAfterEmailVerificationHooks,
} satisfies NonNullable<BetterAuthOptions["emailVerification"]>;

import "server-only";
import { oauthProvider } from "@better-auth/oauth-provider";
import { createId } from "@paralleldrive/cuid2";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, jwt, twoFactor } from "better-auth/plugins";
import { after } from "next/server";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { TUserLocale } from "@formbricks/types/user";
import {
  AUTH_SECRET,
  AUTH_TRUSTED_ORIGINS,
  DEFAULT_LOCALE,
  EMAIL_AUTH_ENABLED,
  EMAIL_VERIFICATION_DISABLED,
  PASSWORD_RESET_DISABLED,
  PASSWORD_RESET_TOKEN_LIFETIME_MINUTES,
  RATE_LIMITING_DISABLED,
  SESSION_MAX_AGE,
} from "@/lib/constants";
import { hashSecret, verifySecret } from "@/lib/crypto";
import { BETTER_AUTH_IP_ADDRESS_CONFIG } from "@/lib/utils/client-ip";
import { loggableError } from "@/lib/utils/loggable-error";
import {
  accountDeletionAfterUserDelete,
  accountDeletionConfig,
  requireDeletionConfirmationBeforeHandler,
} from "@/modules/account/lib/better-auth-account-deletion";
import { ssoDatabaseHooks, ssoLicenseGateBeforeHandler } from "@/modules/ee/sso/lib/better-auth-hooks";
import { ssoGenericOAuthConfig, ssoSocialProviders } from "@/modules/ee/sso/lib/better-auth-providers";
import { ssoRecoverySignInPlugin } from "@/modules/ee/sso/lib/better-auth-recovery-signin";
import { runAfterAuthHooks } from "./after-auth-hooks";
import { EMAIL_VERIFICATION_TTL_SECONDS, USE_SECURE_COOKIES } from "./auth-cookies";
import { runAfterEmailVerificationHooks } from "./better-auth-email-verification";
import { hibpBreachCheckBeforeHandler } from "./better-auth-hibp";
import { lastActivePlugin, recordActivityOnSessionUpdate } from "./better-auth-last-active";
import {
  auditPasswordReset,
  auditSignOutOnSessionDelete,
  betterAuthLogger,
  signInAuditPlugin,
} from "./better-auth-observability";
import { passwordByteLimitBeforeHandler } from "./better-auth-password-bytes";
import { requirePasswordResetEnabledBeforeHandler } from "./better-auth-password-reset-gate";
import { PASSWORD_SIGN_IN_PATH } from "./better-auth-paths";
import { isPasswordSignInRequest } from "./better-auth-request-context";
import { gateSessionCreate } from "./better-auth-session-create-gate";
import { signInBudgetBeforeHandler } from "./better-auth-sign-in-budget";
import { trustDeviceBeforeHandler } from "./better-auth-trust-device-gate";
import { healCredentialAccountIssuerBeforeHandler } from "./credential-issuer-heal";
import { restrictDashboardViewerConsentBeforeHandler } from "./dashboard-viewer-oauth-consent";
import { requireValidMcpGrantOnConsentBeforeHandler } from "./mcp-grant-consent";
import { revokeOAuthConsentBeforeHandler, revokeOAuthGrantsAfterPasswordReset } from "./mcp-grant-revocation";
import { getMcpOauthProviderOptions } from "./mcp-oauth-provider-options";
import { snapshotConsentBeforeApprovalHandler } from "./oauth-consent-change";
import { recordOAuthConsentWrites } from "./oauth-consent-writes";
import { oauthGrantReadsSessionStoreBeforeHandler } from "./oauth-grant-session-store";
import { boundOAuthRecordsBeforeHandler } from "./oauth-record-bounds";
import { refuseCodeIssuedBeforeRevocationBeforeHandler } from "./oauth-revocation-marker";
import { getAuthBaseUrl, getAuthIssuerUrl, getMcpResourceUrl } from "./oauth-urls";
import {
  createPasswordResetFollowUpHook,
  rememberPasswordResetUserBeforeHandler,
} from "./password-reset-follow-ups";
import { createTemplateKeyedRateLimitStorage } from "./rate-limit-template-key";
import { redisSecondaryStorage } from "./secondary-storage";
import { signupPolicyBeforeHandler } from "./signup-policy";
import { isInSignupRequest } from "./signup-request-context";

const DAY_IN_SECONDS = 60 * 60 * 24;

/**
 * The path each Better Auth endpoint DECLARES (better-call stamps every endpoint function with it), so
 * `/reset-password/:token` and not a request's concrete path. Read by the rate limiter's template keys
 * (ENG-7399) and the Sentry path label.
 *
 * Call it only once `auth` exists: the limiter calls it on its first request, which can only be an HTTP one
 * (Better Auth runs the limiter in its router, never for in-process `auth.api` calls). The explicit return
 * type keeps TypeScript from inferring `auth`'s type from its own options, which read this. `endpoint?.path`:
 * a nullish registry entry must not throw and take down every auth request.
 */
export const getDeclaredAuthPaths = (): unknown[] =>
  Object.values(auth.api).map((endpoint) => endpoint?.path);

/**
 * Lifetime of the signed OAuth `state` cookie, matched to the state it binds to this browser (ENG-3314).
 *
 * Better Auth 1.7 gives an SSO sign-in 10 minutes at the identity provider — the verification record and
 * the `expiresAt` it enforces on callback — but hardcodes the cookie at 5 (`maxAge: 300` in
 * `better-auth/dist/state.mjs`). A user who spent 5–10 minutes on 2FA, consent or an account chooser came
 * back to a valid state and no cookie, and was rejected with `state_security_mismatch`. Equal rather than
 * longer: past 10 minutes the state is gone anyway, and the cookie only proves which browser started it.
 *
 * Applied through `advanced.cookies.state`, which Better Auth spreads over its own default. Drop it once
 * upstream derives the cookie from the state expiry (better-auth/better-auth#11170);
 * `oauth-state-cookie.integration.test.ts` fails if a version bump moves either lifetime apart.
 */
const OAUTH_STATE_COOKIE_MAX_AGE_SECONDS = 10 * 60;

// `USE_SECURE_COOKIES` and `EMAIL_VERIFICATION_TTL_SECONDS` live in auth-cookies.ts — the sign-up
// intent cookie (ENG-2562) needs both, and it is reached FROM this module, so keeping them here and
// exporting them would close an import cycle. Their derivation is documented there.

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
    // the URL grants account access).
    // `err`, not `error`: pino serializes an Error's message and stack only under `err`, and after
    // the sign-up response this line is the only record of a failed send.
    logger.error(
      { err: error, userId: user.id, emailDomain: user.email.split("@")[1] },
      "Failed to send verification email"
    );
    throw error;
  }
};

/**
 * What follows a committed password reset: the security notification (parity with the retired
 * completePasswordReset), the audit event, and revoking the OAuth grants Better Auth leaves (ENG-7364;
 * Better Auth itself revokes the sessions, `revokeSessionsOnPasswordReset`). All best-effort — never fail
 * the completed reset. The revocation starts first and overlaps the notification and audit; it is still
 * awaited because a dropped promise would leave 30-day refresh tokens alive in a serverless runtime, and
 * its transaction carries its own timeout. Runs from the account after-commit hook, exactly once per reset.
 */
const passwordResetFollowUps = createPasswordResetFollowUpHook(async (userId) => {
  const revocation = revokeOAuthGrantsAfterPasswordReset(userId);
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, locale: true },
    });
    if (user) {
      const { sendPasswordResetNotifyEmail } = await import("@/modules/email");
      await sendPasswordResetNotifyEmail({
        email: user.email,
        locale: (user.locale ?? DEFAULT_LOCALE) as TUserLocale,
      });
    }
  } catch (error) {
    logger.error({ err: loggableError(error), userId }, "Failed to send password-reset notification email");
  }
  await auditPasswordReset(userId);
  await revocation;
});

/**
 * Better Auth server instance (ENG-1054 — NextAuth → Better Auth migration).
 *
 * CUTOVER (the ENG-1054 flip): Better Auth owns sessions. Its HTTP handler is mounted at
 * /api/auth/[...all] (wrapped in `runWithSsoRequestContext`), the NextAuth [...nextauth] route is
 * removed, and the session DAL (`session.ts`) reads Better Auth only — no dual-read, so the flip is
 * a one-time forced re-login.
 *
 * Field mappings target the EXISTING Prisma columns (packages/database/schema/main.prisma), verified
 * against better-auth@1.6.18 `getAuthTables` (design doc §11). With Redis `secondaryStorage`
 * configured, BA skips the DB session/verification tables unless told otherwise — so
 * `session.storeSessionInDatabase` is set (the forward-auth proxies need DB sessions); verification
 * stays Redis-only (ephemeral; no Verification Prisma model needed).
 *
 * Known deferral (not blocking): the 2FA-challenge failure audit (`/two-factor/verify-*`) — the user
 * identity lives in the two-factor cookie, not the request body, so it is tracked separately. The
 * credential sign-in + sole-owner-deletion failure audits and the signedIn-success / lastLoginAt /
 * analytics / Sentry / logger wiring are all live in better-auth-observability.ts.
 */
export const auth = betterAuth({
  appName: "Formbricks",
  // Resolved in lib/constants.ts, which documents the BETTER_AUTH_* / NEXTAUTH_* alias. Passing it
  // explicitly is what keeps BA's cookie signing on the same secret the forward-auth proxy verifies with
  // (session-cookie.ts) and lib/jwt.ts signs app JWTs with; a divergence between any two of them is an
  // outage. Note a falsy value here does NOT stop BA falling through to its own hardcoded default
  // secret — `assertAuthRuntimeConfiguration` in lib/env.ts is what prevents that, by refusing to boot.
  secret: AUTH_SECRET,
  baseURL: getAuthBaseUrl(),
  // `/update-user` is served over HTTP for nobody (ENG-3189). Better Auth mounts it beside our own
  // profile surface, and every field it can reach is one Formbricks does not let a client write there:
  //
  //  - `name` is the identity provider's for an SSO user — re-read on every sign-in
  //    (`overrideUserInfo`) and locked in `PATCH /api/internal/users/me` — yet a raw POST landed the write anyway,
  //    unaudited, until the next sign-in silently reverted it.
  //  - `image` has no `User` column at all, so the write reached Prisma and threw an unhandled 500 —
  //    the same hazard `ssoProfileSyncUpdateBefore` and `user.create.before` strip on the SSO paths.
  //  - `email` the endpoint refuses itself, and our two `additionalFields` are `input: false`.
  //
  // So there is nothing left for it to legitimately do, and a 404 at the router is a smaller, more
  // complete answer than a `hooks.before` gate: profile writes go through `PATCH /api/internal/users/me`, which
  // owns the SSO name lock, the verified email-change flow, rate limiting, and the audit entry. The
  // path is HTTP-only — `auth.api.updateUser` stays available to server code (`api/index.mjs` applies
  // `disabledPaths` in the router alone), which is what the SSO hooks and the service layer use.
  //
  // `/request-password-reset` (ENG-3639) for the same reason. It answered after the user lookup, token
  // write and SMTP send, so its response time told password accounts from everything else, and it
  // skipped the forgot-password flow's per-account mail limit (ENG-3640). Nothing calls it over HTTP:
  // the forgot-password route and the profile's password-reset route both use `auth.api.requestPasswordReset`
  // in-process.
  //
  // `/sign-up/email` (ENG-3988) too. Every check a credential sign-up has to pass lives in
  // the sign-up route (`POST /api/internal/signups`): Turnstile on Cloud, the invite and domain policy, `ZUserEmail`/`ZUserPassword`,
  // the app-level IP limit, org provisioning and the audit entry. A raw POST skipped all of them and
  // still created the account. The form, `/setup` included, calls `auth.api.signUpEmail` in-process, so
  // closing the route leaves the action as the only way in. `signupPolicyBeforeHandler` and the
  // `user.create.before` backstop stay as defence in depth for any other in-process caller.
  //
  // `/send-verification-email` (ENG-3823). Anyone could call it for any address, limited only per IP, and
  // spend that address's verification-email cap so the user's own resend went nowhere. Nothing calls it
  // over HTTP: `POST /api/internal/verification-emails` uses `auth.api.sendVerificationEmail` in-process and limits
  // each account, and the resend on sign-in runs inside `/sign-in/email`.
  //
  // The account-security routes (ENG-7268). Each has a stricter in-app counterpart that calls
  // `auth.api.*` in-process, and a raw POST with a stolen or borrowed session cookie skipped it:
  //
  //  - `/two-factor/disable` removed 2FA with the password alone, where `disableTwoFactorAuthAction`
  //    also asks for a TOTP or backup code; `/two-factor/generate-backup-codes` minted fresh codes the
  //    same way. `/two-factor/enable`, `/get-totp-uri`, `/send-otp` and `/verify-otp` likewise have no
  //    caller (the login form needs only `/two-factor/verify-totp` and `/verify-backup-code`, which stay).
  //  - `/verify-password` answered valid or invalid at Better Auth's default ~100 per 10 s, around the
  //    5-per-hour limit on account deletion that exists so a stolen session cannot brute-force the password.
  //  - `/change-password` skipped the HIBP check and `ZUserPassword` (ENG-4042); `/change-email` skipped
  //    the verified email-change flow.
  //  - `/link-social` and `/unlink-account` fight `accountLinking.enabled: false` and the verify-before-
  //    link recovery flow.
  //  - `/oauth2/create-client`, `/update-client`, `/delete-client`, `/client/rotate-secret` (ENG-3253) and
  //    `/client/rotate-keys` (added in 1.7.10; upstream refuses it unless `allowClientKeyRotation` is set,
  //    which we leave off, and it answers 404 here regardless) are the session-authenticated client CRUD.
  //    No screen calls them, and they skip the redirect allowlist that guards `/oauth2/register` (ENG-3086, ENG-3471): any account could mint a client
  //    for its own `https` redirect URI, or repoint one with `update-client`, then phish a consent.
  //    Closed by path rather than with `clientPrivileges`, because the plugin also asserts that hook
  //    on `/oauth2/register` whenever a session cookie rides along, which would break MCP
  //    self-registration from a signed-in browser. `/admin/oauth2/*` is `SERVER_ONLY` upstream, so it
  //    is never routable. Registration stays `/oauth2/register` only.
  //
  // Whatever Better Auth adds next is not open by default: `native-endpoints.integration.test.ts`
  // fails on any declared route that is neither listed here nor on its explicit allow-list (ADR 0017).
  disabledPaths: [
    "/token",
    "/update-user",
    "/request-password-reset",
    "/sign-up/email",
    "/send-verification-email",
    "/verify-password",
    "/change-password",
    "/change-email",
    "/two-factor/enable",
    "/two-factor/disable",
    "/two-factor/generate-backup-codes",
    "/two-factor/get-totp-uri",
    "/two-factor/send-otp",
    "/two-factor/verify-otp",
    "/link-social",
    "/unlink-account",
    "/oauth2/create-client",
    "/oauth2/update-client",
    "/oauth2/delete-client",
    "/oauth2/client/rotate-secret",
    "/oauth2/client/rotate-keys",
  ],
  trustedOrigins: AUTH_TRUSTED_ORIGINS,
  telemetry: { enabled: false },

  // Consent writes are recorded per request, so the consent hooks can tell their own write from another
  // request's (`oauth-consent-writes.ts`).
  database: recordOAuthConsentWrites(prismaAdapter(prisma, { provider: "postgresql" })),

  // Sessions, verification records, and rate-limit counters in Redis (existing infra), shared
  // across instances. Sessions also persist to the DB via session.storeSessionInDatabase below.
  secondaryStorage: redisSecondaryStorage,

  // SSO providers (Google/GitHub social + Azure/OIDC/SAML genericOAuth) live in
  // modules/ee/sso/lib/better-auth-providers.ts. The account-linking / verify-before-link flow is
  // the security-sensitive Phase 5 work, re-expressed via hooks separately (pending review, D7).
  socialProviders: ssoSocialProviders,

  emailAndPassword: {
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
  },

  emailVerification: {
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
        after(() => deliverVerificationEmail(user, url).catch(() => undefined));
        return;
      }
      await deliverVerificationEmail(user, url);
    },
    // Composed: records the ENG-2562 "this request just verified someone" marker for the auto-sign-in
    // after-hook, then re-homes the "token" provider's Brevo-on-first-verification side effect. See
    // better-auth-email-verification.ts for why the marker goes first.
    afterEmailVerification: runAfterEmailVerificationHooks,
  },

  // Hash verification/reset token identifiers at rest (BA default is plaintext) — matches the
  // SHA-256-at-rest behavior of the current PasswordResetToken flow (design doc §10.1).
  verification: {
    storeIdentifier: { default: "hashed" },
  },

  session: {
    expiresIn: SESSION_MAX_AGE, // keep the current 1-day session TTL (parity with the legacy SESSION_MAX_AGE)
    updateAge: DAY_IN_SECONDS,
    freshAge: DAY_IN_SECONDS, // require recent auth for sensitive ops; never 0
    // REQUIRED with secondaryStorage — otherwise no `session` DB rows, which the forward-auth
    // proxies (getProxySession) depend on (design doc §11).
    storeSessionInDatabase: true,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
    // Map BA's logical fields onto the existing Prisma columns.
    fields: {
      token: "sessionToken",
      expiresAt: "expires",
    },
  },

  account: {
    // No automatic linking — Formbricks keeps its hardened verify-before-link (SSO recovery) flow,
    // re-expressed via hooks in Phase 5 (design doc D7). BA's defaults are more permissive.
    accountLinking: {
      enabled: false,
      allowDifferentEmails: false,
    },
    // Map BA's logical fields onto the existing Prisma columns; new columns (password,
    // accessTokenExpiresAt, refreshTokenExpiresAt, scope, userId, createdAt, updatedAt) keep BA's names.
    fields: {
      providerId: "provider",
      accountId: "providerAccountId",
      accessToken: "access_token",
      refreshToken: "refresh_token",
      idToken: "id_token",
    },
    // Better Auth 1.7.3 dropped `issuer` from its account model; 1.7.0 keys accounts on it. Declared so
    // the `account.create.before` hook in better-auth-hooks.ts can keep writing it for a 1.7.0 rollback.
    additionalFields: {
      issuer: { type: "string", required: false, input: false, returned: false },
    },
  },

  // Existing Prisma columns that Better Auth doesn't know about; declared so the `user.create.before`
  // hooks can write them. The declaration is not optional paperwork: the adapter's `transformInput`
  // copies only fields present in the schema, so an undeclared key is dropped from the insert without
  // a word. `input: false` keeps them server-set only (never settable via the client API).
  user: {
    additionalFields: {
      identityProvider: { type: "string", required: false, input: false },
      identityProviderAccountId: { type: "string", required: false, input: false },
      // ENG-2247: the fresh-instance bootstrap marker, a one-variant enum column (Better Auth has no
      // enum field type, and the adapter hands the string straight to Prisma, which validates it).
      // `returned: false` because it is an internal serialization marker rather than profile data —
      // nothing outside the sign-up path reads it, so it has no business in a user response body.
      isBootstrapAdmin: { type: "string", required: false, input: false, returned: false },
    },
    // Account deletion (design doc §14): native Better Auth deleteUser with Formbricks' pre/post
    // cleanup (sole-owner-org guard + org/invite removal, then Brevo + audit). Confirmation friction
    // is asymmetric and wired at the edges in Phase 6 — password for credential users, email-link for
    // SSO — so `sendDeleteAccountVerification` is intentionally NOT set here (it would email everyone).
    deleteUser: accountDeletionConfig,
  },

  // SSO sign-up flow — email-verification, identity denormalization, and JIT provisioning
  // (gate + writes) re-expressed as Better Auth database hooks (design doc §13). Verify-before-link
  // recovery is the remaining Phase 5c work. The session hook is the isActive gate (reject
  // deactivated users before a session is created — parity with authOptions, covers every sign-in
  // path), and records every session renewal as the user's last activity (`User.lastActiveAt`, the data
  // retention members clock). A completed sign-in is recorded by plugins below, not here: a session
  // created here may still be withdrawn by the two-factor plugin (ENG-3271) — the `signedIn` audit by
  // `signInAuditPlugin`, the activity by `lastActivePlugin`. The same create gate refuses a password
  // sign-in for an account that must use SSO (ENG-2590).
  databaseHooks: {
    ...ssoDatabaseHooks,
    user: {
      ...ssoDatabaseHooks.user,
      // Account deletion's post-commit cleanup (Brevo, audit, email), here rather than in
      // `deleteUser.afterDelete` so it also runs when the session-cache cleanup fails after the commit.
      // Scoped to the /delete-user routes inside the hook. See better-auth-account-deletion.ts.
      delete: { after: accountDeletionAfterUserDelete },
    },
    account: {
      ...ssoDatabaseHooks.account,
      create: {
        ...ssoDatabaseHooks.account?.create,
        after: async (account, context) => {
          await ssoDatabaseHooks.account?.create?.after?.(account, context);
          await passwordResetFollowUps(account, context);
        },
      },
      update: { after: passwordResetFollowUps },
    },
    session: {
      create: {
        before: gateSessionCreate,
      },
      update: {
        after: recordActivityOnSessionUpdate,
      },
      // The `userSignedOut` audit, for `/sign-out` only (see the hook for the other deletions it skips).
      delete: {
        after: auditSignOutOnSessionDelete,
      },
    },
  },

  // Request hooks (parity with handleSsoCallback). Each slot is a single middleware, so related
  // concerns are composed as plain handlers (calling a wrapped middleware would re-run the per-request
  // context setup). `before`: re-check the SSO/SAML license on every SSO callback (covers existing-user
  // sign-ins that skip user.create), then require an explicit confirmation factor on POST /delete-user
  // (closes Better Auth's freshAge password bypass). `after`: turn an SSO "account not linked"
  // collision into the verify-before-link recovery flow, then emit the failed-login audit (parity with
  // NextAuth's `logAuthAttempt`). Recovery runs first; if it redirects (throws), the request is an SSO
  // recovery rather than a credential failure, so skipping the audit is correct.
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // ENG-6885, ENG-7396: bound what a caller can make Better Auth park in Redis (the OAuth state record
      // an anonymous sign-in writes, the authorization-code record authorize writes) before anything else
      // runs. See oauth-record-bounds.ts.
      boundOAuthRecordsBeforeHandler(ctx);
      // SEC-18: refuse a password sign-in once the account's wrong-password budget is spent. Right after the
      // record bounds, so a locked account costs no further work. See better-auth-sign-in-budget.ts.
      await signInBudgetBeforeHandler(ctx);
      await ssoLicenseGateBeforeHandler(ctx);
      await requireDeletionConfirmationBeforeHandler(ctx);
      // ENG-2105: reject password-reset requests at the native Better Auth layer when the operator
      // has disabled password resets (PASSWORD_RESET_DISABLED=1). See better-auth-password-reset-gate.ts.
      await requirePasswordResetEnabledBeforeHandler(ctx, PASSWORD_RESET_DISABLED);
      // ENG-2293: enforce the closed-sign-up policy on Better Auth's native /sign-up/email, which used
      // to be served beside the sign-up route and bypassed it entirely. The HTTP route is now closed
      // (`disabledPaths`, ENG-3988), so this guards in-process callers other than the action. Runs
      // BEFORE the endpoint because a rejection from the create hook would be swallowed into Better
      // Auth's synthetic duplicate-email 200, a fake success. See signup-policy.ts.
      // Ordered ahead of the breach check so a sign-up on a closed instance costs no outbound HIBP call.
      // Path-disjoint from the reset gate above, so their relative order is not load-bearing.
      await signupPolicyBeforeHandler(ctx);
      // bcrypt ignores everything past byte 72: refuse such a password on the native password-set path
      // (`/reset-password`) the way `ZUserPassword` does in the action. See better-auth-password-bytes.ts.
      passwordByteLimitBeforeHandler(ctx);
      // Ahead of the breach check: it is cheaper, and a rejected password then costs no outbound HIBP call.
      // ENG-1587: reject known-breached passwords on set (signup / reset) BEFORE the endpoint runs, so
      // the reset token isn't consumed on a rejection. Fails open when api.pwnedpasswords.com is
      // unreachable and honors PASSWORD_HIBP_CHECK_DISABLED. See better-auth-hibp.ts.
      await hibpBreachCheckBeforeHandler(ctx);
      // Remember whose password a /reset-password request resets, for the follow-ups the account write
      // triggers after the commit (its hook sees only a row count). After every reset gate above, so a
      // refused reset costs no lookup. See password-reset-follow-ups.ts.
      await rememberPasswordResetUserBeforeHandler(ctx);
      // ENG-3258: repair a NULL-issuer credential row before sign-in / reset-request looks it up. Last,
      // so only a request every gate above let through can write. See credential-issuer-heal.ts.
      await healCredentialAccountIssuerBeforeHandler(ctx);
      // SEC-17 / ENG-3990: "trust this device" is off for real: refuse `trustDevice` on the 2FA verify
      // paths and drop an already-issued `trust_device` cookie at sign-in. Path-disjoint from everything
      // below (verify / sign-in vs consent). See better-auth-trust-device-gate.ts.
      const trustDevice = trustDeviceBeforeHandler(ctx);
      if (trustDevice) return trustDevice;
      // GHSA-fvxx-76fc-893x: authorize, consent and continue read the session store, not the 5-minute cookie
      // cache, so a revoked session mints no authorization code. Ahead of the consent hooks below, which read
      // the session themselves. See oauth-grant-session-store.ts.
      await oauthGrantReadsSessionStoreBeforeHandler(ctx);
      // ENG-7150: an approval carrying the consent screen's grant must carry a valid one, refused before
      // the provider writes the consent. See mcp-grant-consent.ts.
      requireValidMcpGrantOnConsentBeforeHandler(ctx);
      // ENG-7152: an Allow's consent rows as they are before the provider writes it, so an approval whose
      // grant can't be saved puts them back and changes nothing. Ahead of the viewer trim, which returns
      // early. See oauth-consent-change.ts.
      await snapshotConsentBeforeApprovalHandler(ctx);
      // ADR-0025 / ENG-6889: a Dashboard viewer grants at most dashboards:read, whatever was requested.
      // Path-disjoint from the revocation below (consent and update-consent vs delete-consent).
      const viewerConsent = await restrictDashboardViewerConsentBeforeHandler(ctx);
      if (viewerConsent) return viewerConsent;
      // A sign-in code issued before a revocation of its user and client is refused at the exchange, which
      // would otherwise issue tokens again, and a new grant to a `skipConsent` client. See
      // oauth-revocation-marker.ts.
      await refuseCodeIssuedBeforeRevocationBeforeHandler(ctx);
      // ENG-2499: revoking an app deletes its consent AND revokes its tokens, in one transaction. Returns
      // a response only for /oauth2/delete-consent, short-circuiting the upstream delete, which would
      // leave the tokens live. See mcp-grant-revocation.ts.
      return await revokeOAuthConsentBeforeHandler(ctx);
    }),
    after: createAuthMiddleware(runAfterAuthHooks),
  },

  rateLimit: {
    // Enable explicitly rather than relying on Better Auth's NODE_ENV==="production" default, so the
    // brute-force limits also apply in staging / self-host. Respects the operator's RATE_LIMITING_DISABLED
    // (the same app-level toggle the legacy limiter used); the integration harness sets it to skip limits.
    enabled: !RATE_LIMITING_DISABLED,
    // Redis-backed so counters are shared across instances (the in-memory default is per-instance
    // and resets on deploy — unsuitable for multi-instance prod). Better Auth's own `secondary-storage`
    // counting, keyed per endpoint template instead of per raw path (ENG-7399): otherwise every distinct
    // junk path or reset token is a fresh counter, so the limit never trips and each request parks a key
    // the size of its URL.
    customStorage: createTemplateKeyedRateLimitStorage({
      declaredPaths: getDeclaredAuthPaths,
      increment: redisSecondaryStorage.increment,
    }),
    customRules: {
      [PASSWORD_SIGN_IN_PATH]: { window: 60, max: 5 },
      "/reset-password": { window: 60, max: 5 },
      // ENG-2562: verifying must stay generous. (Sending, the amplification vector, is closed over HTTP by
      // `disabledPaths`; its only way in is `POST /api/internal/verification-emails`, limited per IP and account.)
      // It is a top-level GET clicked out of a mail client — frequently behind a corporate NAT shared by
      // many users, and often prefetched by a mail-security scanner before the human clicks. It also
      // already requires a signed, expiring token, so a tight per-IP cap buys very little and risks
      // locking a legitimate user out of verifying at all. This is a flood guard, not an authorization
      // control.
      "/verify-email": { window: 60, max: 30 },
      "/oauth2/register": { window: 60, max: 5 },
      "/oauth2/token": { window: 60, max: 20 },
      "/oauth2/introspect": { window: 60, max: 60 },
      "/oauth2/revoke": { window: 60, max: 30 },
      "/two-factor/*": { window: 60, max: 5 },
      "/sso-recovery/*": { window: 60, max: 5 }, // brute-force defense on the recovery magic-link sign-in
      // Account deletion: re-auths the password (credential) / consumes the email token (SSO). Restore
      // the legacy 5/hour so a stolen session can't brute-force the password against delete-user (BA's
      // default global limit, ~100/10s, is only a flood guard). The callback gets a modest defensive cap.
      "/delete-user": { window: 3600, max: 5 },
      "/delete-user/callback": { window: 60, max: 5 },
    },
  },

  advanced: {
    useSecureCookies: USE_SECURE_COOKIES, // "__Secure-" prefix on HTTPS; relaxed on http (local/dev)
    cookiePrefix: "formbricks",
    // Formbricks ids are cuid2 (Prisma `@default(cuid())` + the `ZId = z.cuid2()` validators in the
    // service layer). Better Auth's default id format is NOT cuid2, so without this every Formbricks
    // service that validates a user id via ZId (e.g. updateUser, called from the SSO provisioning
    // write path) would reject BA-created users at cutover — caught by the SSO-provisioning test.
    database: {
      generateId: () => createId(),
      // Prisma owns the schema (`main.prisma` + migrations), not Better Auth. Since 1.7.3 every auth request
      // awaits a schema check against the model Better Auth derives from its plugins. That model declares
      // `user.image`, a column we dropped (the SSO create hook strips the provider image), so with the check
      // on, every request and every `getSession` would throw `SchemaMismatchError`. What it would enforce is
      // pinned by `better-auth-schema-contract.test.ts`, which diffs the models Better Auth owns against
      // `main.prisma`.
      validateSchema: false,
    },
    defaultCookieAttributes: { sameSite: "lax", httpOnly: true, secure: USE_SECURE_COOKIES, path: "/" },
    // The OAuth state cookie would otherwise expire 5 minutes before the state it guards (ENG-3314).
    cookies: { state: { attributes: { maxAge: OAUTH_STATE_COOKIE_MAX_AGE_SECONDS } } },
    // Proxy has already selected the configured trusted hop. Do not re-parse forwarding chains or add
    // Better Auth trustedProxies here; the private single-value header is the canonical identity.
    ipAddress: BETTER_AUTH_IP_ADDRESS_CONFIG,
  },

  // Route Better Auth's logs to @formbricks/logger and capture errors to Sentry (Phase 7 parity).
  logger: betterAuthLogger,

  plugins: [
    jwt({
      disableSettingJwtHeader: true,
      jwt: {
        issuer: getAuthIssuerUrl(),
        audience: getMcpResourceUrl(),
      },
    }),
    // twoFactor() MUST come before every plugin whose after hook acts on the session a request set:
    // Better Auth runs plugin after hooks in list order (the root `hooks.after` runs before all of them,
    // so it gets no such guarantee), and for a user with 2FA a correct password alone sets a session
    // that twoFactor()'s after hook then withdraws until the second factor arrives. Ahead of it,
    // oauthProvider() resumed a pending MCP authorization with that session and minted an authorization
    // code for a password alone (ENG-3933).
    // TOTP + backup codes, matched to the current otplib setup (6 digits / 30s) and 10 encrypted
    // backup codes. Trusted-device is off and enforced server-side (`hooks.before`, SEC-17): Better Auth
    // has no option to disable it, so 2FA is required every login — strict parity. Cutover work (Phase 7): migrate secrets/backup codes out of
    // User.twoFactorSecret|backupCodes into the twoFactor table, and move the login-time TOTP/
    // backup challenge out of the credentials authorize into Better Auth's flow.
    twoFactor({
      issuer: "Formbricks",
      skipVerificationOnEnable: false, // require a valid TOTP before 2FA is enabled
      totpOptions: { digits: 6, period: 30 },
      backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
    }),
    // Options extracted to mcp-oauth-provider-options.ts so the DCR/authorize scope semantics are
    // integration-testable against a throwaway Better Auth instance.
    oauthProvider(getMcpOauthProviderOptions()),
    // SSO via generic OAuth (Azure/OIDC + the BoxyHQ SAML bridge); empty config when no license or
    // providers are configured. The account-linking/provisioning hooks are a separate reviewed pass.
    genericOAuth({ config: ssoGenericOAuthConfig }),
    // SSO-recovery magic-link sign-in — the BA replacement for the "token" provider's sso_recovery
    // path (recovery-scoped, not a general magic-link). See better-auth-recovery-signin.ts.
    ssoRecoverySignInPlugin,
    // The `signedIn` audit and `lastLoginAt`, from the session a sign-in really ends with. MUST come
    // after twoFactor(), whose after hook withdraws the session a password alone created while 2FA is
    // pending (ENG-3271).
    signInAuditPlugin,
    // Records a completed sign-in as the user's last activity (the members retention clock). After
    // twoFactor(), for the same reason.
    lastActivePlugin,
    // nextCookies MUST remain the last plugin so server-action sign-in/out can set cookies.
    nextCookies(),
  ],
});

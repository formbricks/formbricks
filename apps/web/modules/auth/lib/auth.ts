import "server-only";
import { oauthProvider } from "@better-auth/oauth-provider";
import { createId } from "@paralleldrive/cuid2";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, jwt, twoFactor } from "better-auth/plugins";
import { prisma } from "@formbricks/database";
import { AUTH_SECRET, AUTH_TRUSTED_ORIGINS, SESSION_MAX_AGE } from "@/lib/constants";
import { BETTER_AUTH_IP_ADDRESS_CONFIG } from "@/lib/utils/client-ip";
import { accountDeletionConfig } from "@/modules/account/lib/better-auth-account-deletion";
import { ssoGenericOAuthConfig, ssoSocialProviders } from "@/modules/ee/sso/lib/better-auth-providers";
import { ssoRecoverySignInPlugin } from "@/modules/ee/sso/lib/better-auth-recovery-signin";
import { USE_SECURE_COOKIES } from "./auth-cookies";
import { authDatabaseHooks } from "./auth-database-hooks";
import { AUTH_DISABLED_PATHS } from "./auth-disabled-paths";
import { emailAndPasswordOptions, emailVerificationOptions } from "./auth-email-options";
import { createAuthRateLimitOptions } from "./auth-rate-limit";
import { authAfterHook, authBeforeHook } from "./auth-request-hooks";
import { lastActivePlugin } from "./better-auth-last-active";
import { betterAuthLogger, signInAuditPlugin } from "./better-auth-observability";
import { getMcpOauthProviderOptions } from "./mcp-oauth-provider-options";
import { recordOAuthConsentWrites } from "./oauth-consent-writes";
import { getAuthBaseUrl, getAuthIssuerUrl, getMcpResourceUrl } from "./oauth-urls";
import { redisSecondaryStorage } from "./secondary-storage";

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
  // Routes served over HTTP for nobody, each with its reason: see auth-disabled-paths.ts. Whatever Better
  // Auth adds next is not open by default (`native-endpoints.integration.test.ts`, ADR 0017).
  disabledPaths: AUTH_DISABLED_PATHS,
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

  // Credential sign-in, the password hash and the reset-link email; see auth-email-options.ts.
  emailAndPassword: emailAndPasswordOptions,

  // When verification links go out, and how a failed send is reported; see auth-email-options.ts.
  emailVerification: emailVerificationOptions,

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

  // SSO provisioning, account deletion and password-reset follow-ups, the session gates; see
  // auth-database-hooks.ts.
  databaseHooks: authDatabaseHooks,

  // Request hooks, in the order they run; see auth-request-hooks.ts.
  hooks: {
    before: authBeforeHook,
    after: authAfterHook,
  },

  // Brute-force limits, counted in Redis per endpoint template; see auth-rate-limit.ts.
  rateLimit: createAuthRateLimitOptions(getDeclaredAuthPaths),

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

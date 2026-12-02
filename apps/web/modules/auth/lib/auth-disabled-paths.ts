/**
 * The Better Auth routes served over HTTP for nobody: auth.ts passes this as `disabledPaths`. Better Auth
 * applies it in its router only, so `auth.api.*` stays available to server code. Why each one is closed:
 */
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
//  - `/two-factor/disable` removed 2FA with the password alone, where the in-app removal route
//    (`POST /api/internal/users/me/two-factor/removal`) also asks for a TOTP or backup code;
//    `/two-factor/generate-backup-codes` minted fresh codes the same way. `/two-factor/enable`,
//    `/get-totp-uri`, `/send-otp` and `/verify-otp` likewise have no caller (the login form needs only
//    `/two-factor/verify-totp` and `/verify-backup-code`, which stay).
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
export const AUTH_DISABLED_PATHS: string[] = [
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
];

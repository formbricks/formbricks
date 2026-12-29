import "server-only";
import { createAuthMiddleware } from "better-auth/api";
import { requireDeletionConfirmationBeforeHandler } from "@/modules/account/lib/better-auth-account-deletion";
import {
  type AuthHookContext,
  ssoLicenseGateBeforeHandler,
  ssoSetupProofBeforeHandler,
} from "@/modules/ee/sso/lib/better-auth-hooks";
import { runAfterAuthHooks } from "./after-auth-hooks";
import { hibpBreachCheckBeforeHandler } from "./better-auth-hibp";
import { passwordByteLimitBeforeHandler } from "./better-auth-password-bytes";
import { requirePasswordResetEnabledBeforeHandler } from "./better-auth-password-reset-gate";
import { signInBudgetBeforeHandler } from "./better-auth-sign-in-budget";
import { trustDeviceBeforeHandler } from "./better-auth-trust-device-gate";
import { twoFactorBeforeHandler } from "./better-auth-two-factor";
import { healCredentialAccountIssuerBeforeHandler } from "./credential-issuer-heal";
import { restrictDashboardViewerConsentBeforeHandler } from "./dashboard-viewer-oauth-consent";
import { requireValidMcpGrantOnConsentBeforeHandler } from "./mcp-grant-consent";
import { revokeOAuthConsentBeforeHandler } from "./mcp-grant-revocation";
import { snapshotConsentBeforeApprovalHandler } from "./oauth-consent-change";
import { oauthGrantReadsSessionStoreBeforeHandler } from "./oauth-grant-session-store";
import { boundOAuthRecordsBeforeHandler } from "./oauth-record-bounds";
import { refuseCodeIssuedBeforeRevocationBeforeHandler } from "./oauth-revocation-marker";
import { rememberPasswordResetUserBeforeHandler } from "./password-reset-follow-ups";
import { signupPolicyBeforeHandler } from "./signup-policy";

// Request hooks (parity with handleSsoCallback). Each slot is a single middleware, so related
// concerns are composed as plain handlers (calling a wrapped middleware would re-run the per-request
// context setup). `before`: re-check the SSO/SAML license on every SSO callback (covers existing-user
// sign-ins that skip user.create), then require an explicit confirmation factor on POST /delete-user
// (closes Better Auth's freshAge password bypass). `after`: turn an SSO "account not linked"
// collision into the verify-before-link recovery flow, then emit the failed-login audit (parity with
// NextAuth's `logAuthAttempt`). Recovery runs first; if it redirects (throws), the request is an SSO
// recovery rather than a credential failure, so skipping the audit is correct.
export const runBeforeAuthHooks = async (ctx: AuthHookContext) => {
  // ENG-6885, ENG-7396: bound what a caller can make Better Auth park in Redis (the OAuth state record
  // an anonymous sign-in writes, the authorization-code record authorize writes) before anything else
  // runs. See oauth-record-bounds.ts.
  boundOAuthRecordsBeforeHandler(ctx);
  // SEC-18: refuse a password sign-in once the account's wrong-password budget is spent. Right after the
  // record bounds, so a locked account costs no further work. See better-auth-sign-in-budget.ts.
  await signInBudgetBeforeHandler(ctx);
  await ssoLicenseGateBeforeHandler(ctx);
  // ENG-7531: bind an SSO sign-in to the setup proof of the browser starting it. See setup-authorization.ts.
  await ssoSetupProofBeforeHandler(ctx);
  await requireDeletionConfirmationBeforeHandler(ctx);
  // ENG-2105: reject password-reset requests at the native Better Auth layer when the operator
  // has disabled password resets (PASSWORD_RESET_DISABLED=1). See better-auth-password-reset-gate.ts.
  requirePasswordResetEnabledBeforeHandler(ctx);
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
  // ENG-1825, ENG-7599: on the 2FA verify paths, the refusal of HTTP checks that carry a session, then
  // the code checks, after the trust-device gate. Nothing below matches those paths. See
  // better-auth-two-factor.ts.
  const verifyPatch = await twoFactorBeforeHandler(ctx);
  if (verifyPatch) return verifyPatch;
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
};

export const authBeforeHook = createAuthMiddleware(runBeforeAuthHooks);

export const authAfterHook = createAuthMiddleware(runAfterAuthHooks);

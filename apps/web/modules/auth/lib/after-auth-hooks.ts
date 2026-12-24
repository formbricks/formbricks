import "server-only";
import {
  type AuthHookContext,
  spentInviteRedirectAfterHandler,
  ssoRecoveryAfterHandler,
  ssoSignupRejectRedirectAfterHandler,
} from "@/modules/ee/sso/lib/better-auth-hooks";
import { auditFailedAuthAfter } from "./better-auth-observability";
import { settleSignInBudgetAfterHandler } from "./better-auth-sign-in-budget";
import { repairStuckTwoFactorAfterHandler } from "./better-auth-two-factor-sign-in-repair";
import { auditTwoFactorFailureAfterHandler } from "./better-auth-two-factor-verify";
import { maskUnverifiedSignInAfterHandler } from "./better-auth-unverified-sign-in";
import { verificationAutoSignInAfterHandler } from "./better-auth-verification-autosignin";
import { revokeTokensBeyondConsentAfterHandler } from "./oauth-grant-revocation";
import { requireOAuthConsentOnRefreshAfterHandler } from "./oauth-refresh-check";

/**
 * Composed Better Auth `hooks.after` chain. Ordering rationale: `auditFailedAuthAfter` runs before
 * `ssoSignupRejectRedirectAfterHandler` because the latter throws `ctx.redirect(...)` on a
 * rejected SSO sign-up (blocked domain or missing setup token), which short-circuits anything composed after it. Today
 * `auditFailedAuthAfter` only records `/sign-in/email` failures, so a `/callback` SSO rejection no-ops
 * it regardless of order — keeping it first is deliberate future-proofing: if the failed-auth audit is
 * ever extended to SSO callback paths, it must still fire before the redirect throws.
 * `ssoRecoveryAfterHandler` runs first (its account-not-linked redirect also throws, and is mutually
 * exclusive with those rejections). `maskUnverifiedSignInAfterHandler` comes last: it replaces the
 * response, and the audit and the sign-in budget before it must see the real
 * `EMAIL_NOT_VERIFIED` code (ENG-2099). Extracted from auth.ts so the order is unit-testable.
 */
export const runAfterAuthHooks = async (ctx: AuthHookContext): Promise<Response | undefined> => {
  await ssoRecoveryAfterHandler(ctx);
  await auditFailedAuthAfter(ctx);
  // SEC-18: give back the sign-in budget unit unless the credentials failed (ENG-2099: unverified counts).
  await settleSignInBudgetAfterHandler(ctx);
  // ENG-7599: audit a failed second factor at sign-in (`twoFactorAttempted` / failure with a reason).
  // Only touches `/two-factor/verify-*`, so it is path-disjoint from everything else here.
  await auditTwoFactorFailureAfterHandler(ctx);
  // ENG-7727: settle a password sign-in's 2FA flag before the twoFactor plugin's after hook (root hooks run
  // first) decides on the challenge: a turn-on committed since Better Auth read the user gets its
  // challenge, and an account left with 2FA on over a pending setup is turned back off. Only touches
  // `/sign-in/email`, after the password passed, and never ends the request.
  await repairStuckTwoFactorAfterHandler(ctx);
  // ENG-2562: mint the post-verification session only for the browser that signed up. Only touches
  // `/verify-email`, so it is order-independent with respect to the SSO redirects above — placed last
  // because it is the only handler here that adds a session rather than inspecting one.
  await verificationAutoSignInAfterHandler(ctx);
  // ENG-2499 / ENG-3529: a refresh whose consent was revoked, or narrowed below the token's scopes, is
  // refused and the tokens beyond the consent revoked; narrowing a consent revokes them right away. Only
  // touch `/oauth2/token`, `/oauth2/consent` and `/oauth2/update-consent`, so they are order-independent
  // with respect to the SSO redirects below.
  await requireOAuthConsentOnRefreshAfterHandler(ctx);
  await revokeTokensBeyondConsentAfterHandler(ctx);
  await ssoSignupRejectRedirectAfterHandler(ctx);
  // ENG-8359: exclusive with the rejection above, since only a provisioned sign-up spends an invite.
  spentInviteRedirectAfterHandler(ctx);
  // ENG-2099: a correct password on an unverified account answers like every other failed sign-in. Only
  // touches `/sign-in/email`, so it is path-disjoint from the SSO redirects above; last because the response
  // it returns replaces the request's.
  return maskUnverifiedSignInAfterHandler(ctx);
};

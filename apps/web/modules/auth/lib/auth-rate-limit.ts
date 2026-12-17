import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { RATE_LIMITING_DISABLED } from "@/lib/constants";
import { PASSWORD_SIGN_IN_PATH } from "./better-auth-paths";
import { createTemplateKeyedRateLimitStorage } from "./rate-limit-template-key";
import { redisSecondaryStorage } from "./secondary-storage";

/**
 * Better Auth `rateLimit`. `declaredPaths` is `getDeclaredAuthPaths` from auth.ts, passed in rather than
 * imported, which would close an import cycle.
 */
export const createAuthRateLimitOptions = (declaredPaths: () => unknown[]) =>
  ({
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
      declaredPaths,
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
  }) satisfies NonNullable<BetterAuthOptions["rateLimit"]>;

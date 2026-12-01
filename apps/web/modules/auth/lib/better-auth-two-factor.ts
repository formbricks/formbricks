import "server-only";
import { twoFactor } from "better-auth/plugins";
import { generateBackupCodes } from "./backup-codes";
import { twoFactorVerifyBeforeHandler } from "./better-auth-two-factor-verify";
import { TOTP_OPTIONS } from "./totp-step";
import { refuseHttpSetupConfirmationBeforeHandler } from "./two-factor-setup-confirmation-gate";

/**
 * Better Auth's `twoFactor()` plugin: TOTP plus encrypted backup codes. Trusted-device is off and enforced
 * server-side (`trustDeviceBeforeHandler`, SEC-17): Better Auth has no option to disable it, so 2FA is
 * required at every sign-in. Its place in the `plugins` list is load-bearing; auth.ts says why.
 */
export const twoFactorPlugin = twoFactor({
  issuer: "Formbricks",
  skipVerificationOnEnable: false, // require a valid TOTP before 2FA is enabled
  // Shared with the reuse check's step finder (totp-step.ts), which must match Better Auth's verify.
  totpOptions: { ...TOTP_OPTIONS },
  // New codes are 16 lowercase hex characters (`backup-codes.ts`); old 10-character ones keep working.
  backupCodeOptions: { customBackupCodesGenerate: generateBackupCodes, storeBackupCodes: "encrypted" },
});

/**
 * Root `hooks.before` for the second-factor verify routes, in this order:
 *
 *  1. ENG-1825: over HTTP, `/two-factor/verify-totp` must not confirm a pending setup; only the in-app
 *     confirmation route may, so the licence check, audit, email and sign-out of other sessions run. First,
 *     so a refused request claims no TOTP step. See two-factor-setup-confirmation-gate.ts.
 *  2. ENG-7599 / ADR 0062: refuse an authenticator code that was already accepted (the code rewrite is
 *     load-bearing), refuse an unreadable setup with a coded error, clean a typed backup code up, and copy
 *     a setup that only lives in the old User columns (insert-only). See better-auth-two-factor-verify.ts.
 *
 * Runs after `trustDeviceBeforeHandler`, which refuses `trustDevice` on the same paths. Returns a body
 * patch only on the verify paths, and `undefined` everywhere else.
 */
export const twoFactorBeforeHandler = async (
  ctx: Parameters<typeof twoFactorVerifyBeforeHandler>[0]
): ReturnType<typeof twoFactorVerifyBeforeHandler> => {
  await refuseHttpSetupConfirmationBeforeHandler(ctx);
  return await twoFactorVerifyBeforeHandler(ctx);
};

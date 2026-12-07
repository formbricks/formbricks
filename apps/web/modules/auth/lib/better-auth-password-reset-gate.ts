import { APIError } from "better-auth/api";
import { PASSWORD_RESET_DISABLED_ERROR_CODE } from "@formbricks/types/errors";
import { PASSWORD_RESET_DISABLED } from "@/lib/constants";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";

/** Better Auth's native password-reset endpoints: requesting a reset link, and setting the new password. */
const PASSWORD_RESET_PATHS = new Set(["/request-password-reset", "/reset-password"]);

/**
 * Before-hook gate that rejects password-reset requests when the operator has disabled password resets
 * via PASSWORD_RESET_DISABLED=1. This closes the bypass where the native Better Auth HTTP endpoints
 * (/api/auth/request-password-reset and /api/auth/reset-password) were reachable even though the
 * app's own entry points (`POST /api/internal/password-reset-requests`, `POST /api/internal/password-resets`) correctly blocked.
 *
 * Shaped like the other policy gates in the before hook (ENG-2402): it reads the operator switch itself
 * and carries a stable `code` a client localizes against; the message is display copy.
 *
 * ENG-2105.
 */
export const requirePasswordResetEnabledBeforeHandler = async (ctx: AuthHookContext): Promise<void> => {
  if (!PASSWORD_RESET_DISABLED || !PASSWORD_RESET_PATHS.has(ctx.path)) return;

  throw new APIError("FORBIDDEN", {
    message: "Password reset is disabled",
    code: PASSWORD_RESET_DISABLED_ERROR_CODE,
  });
};

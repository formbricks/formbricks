import "server-only";
import { logger } from "@formbricks/logger";
import type { TRequestContext } from "@/app/api/internal/lib/types";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemForbidden, problemUnauthorized } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import {
  type TTwoFactorAccount,
  getTwoFactorAccount,
  hasPendingTwoFactorSetup,
} from "@/lib/user/two-factor-account";
import { getIsTwoFactorAuthEnabled } from "@/modules/ee/license-check/lib/utils";
import { settleFailedConfirmation } from "./two-factor-row";

/** Where a user's 2FA stands, as the audit log records it. */
type TTwoFactorState = "disabled" | "setup" | "enabled";

const stateOf = (user: TTwoFactorAccount): TTwoFactorState => {
  if (user.twoFactorEnabled) return "enabled";
  return hasPendingTwoFactorSetup(user) ? "setup" : "disabled";
};

/**
 * The signed-in user's 2FA standing, read fresh. Everything here acts on the caller's own account, so the
 * session is the authorization. Run under the operation lock, so 2FA on with no confirmed setup (a pending row,
 * or none left by an SSO recovery) can't be a confirmation in flight: it is one that failed partway and couldn't
 * be undone then, which sign-in refuses. It is undone here (`settleFailedConfirmation`), and the request goes on
 * from 2FA off; a setup from before 6.3 is never undone, so 2FA stays on. This needs a session:
 * when the confirmation failed after Better Auth had already replaced the caller's, and the undo failed too,
 * nothing here can reach that account.
 */
export const requireTwoFactorUser = async ({
  authentication,
  requestId,
  instance,
}: TRequestContext): Promise<Response | TTwoFactorAccount> => {
  const actor = getV3AuthorizationActor(authentication);
  if (actor?.type !== "user") return problemUnauthorized(requestId, "Session required", instance);
  const user = await getTwoFactorAccount(actor.id);
  if (!user) return problemUnauthorized(requestId, "Session required", instance);
  // A verified row is a setup in use. With none, the undo reads the old columns under the user's lock and
  // leaves a setup from before 6.3 on.
  if (!user.twoFactorEnabled || user.twoFactor?.verified) return user;
  if ((await settleFailedConfirmation(user.id)) !== "undone") return user;
  logger.warn({ userId: user.id }, "Two-factor was on with no confirmed setup; turned back off");
  return { ...user, twoFactorEnabled: false };
};

/** Fill in who the audit entry is about and where they started, before anything can fail. */
export const startAudit = (auditLog: TV3AuditLog | undefined, user: TTwoFactorAccount): void => {
  if (!auditLog) return;
  auditLog.targetId = user.id;
  auditLog.oldObject = { twoFactorAuth: stateOf(user) };
};

/**
 * Refuses an account 2FA isn't for: one without a password has no password sign-in for a second factor
 * to protect (`TTwoFactorAccount.hasPassword`, the same read the 2FA setting renders from). Starting and
 * confirming a setup also need the licence; turning 2FA off doesn't, so a lapsed licence never traps it on.
 */
export const refuseIneligible = async (
  user: TTwoFactorAccount,
  { requestId, instance }: TRequestContext,
  { licence }: { licence: boolean }
): Promise<Response | null> => {
  if (!user.hasPassword) {
    return problemForbidden(
      requestId,
      "Two-factor authentication is not available for single sign-on accounts.",
      instance
    );
  }
  if (licence && !(await getIsTwoFactorAuthEnabled())) {
    return problemForbidden(
      requestId,
      "Two-factor authentication is not available on this instance.",
      instance
    );
  }
  return null;
};

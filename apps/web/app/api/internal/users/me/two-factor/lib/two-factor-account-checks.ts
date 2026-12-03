import "server-only";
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

/** Where a user's 2FA stands, as the audit log records it. */
type TTwoFactorState = "disabled" | "setup" | "enabled";

const stateOf = (user: TTwoFactorAccount): TTwoFactorState => {
  if (user.twoFactorEnabled) return "enabled";
  return hasPendingTwoFactorSetup(user) ? "setup" : "disabled";
};

/**
 * The signed-in user's 2FA standing, read fresh. Everything here acts on the caller's own account, so the
 * session is the authorization.
 */
export const requireTwoFactorUser = async ({
  authentication,
  requestId,
  instance,
}: TRequestContext): Promise<Response | TTwoFactorAccount> => {
  const actor = getV3AuthorizationActor(authentication);
  if (actor?.type !== "user") return problemUnauthorized(requestId, "Session required", instance);
  const user = await getTwoFactorAccount(actor.id);
  return user ?? problemUnauthorized(requestId, "Session required", instance);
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

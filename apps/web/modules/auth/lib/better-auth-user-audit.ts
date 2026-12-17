import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { logger } from "@formbricks/logger";
import { AUDIT_LOG_ENABLED } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import {
  UNKNOWN_AUDIT_REQUEST_METADATA,
  getAuditRequestMetadata,
} from "@/modules/ee/audit-logs/lib/request-metadata";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";
import { logSignOut } from "./utils";

type SessionDatabaseHooks = NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>;
type SessionDeleteAfter = NonNullable<NonNullable<SessionDatabaseHooks["delete"]>["after"]>;

/**
 * `databaseHooks.session.delete.after`: record the `userSignedOut` audit event when a sign-out ends a
 * session. Server-side, so the actor is the deleted session's own `userId` and the IP and user agent are
 * the sign-out request's, never anything the client reports.
 *
 * Only for `/sign-out`. Better Auth deletes sessions on other paths too, none of them a sign-out: the
 * two-factor plugin withdraws the password step's session until the second factor is verified, SSO
 * recovery revokes sessions by token, `revokeSessionsOnPasswordReset` sweeps them on a reset, and
 * delete-user removes them all. A sign-out without a session deletes nothing, so Better Auth calls no
 * hook and nothing is recorded.
 *
 * Never throws: recording must not fail a sign-out that otherwise succeeded.
 */
export const auditSignOutOnSessionDelete: SessionDeleteAfter = async (session, ctx) => {
  if (ctx?.path !== "/sign-out") return;
  const userId = (session as { userId?: unknown }).userId;
  if (typeof userId !== "string") return;

  try {
    const requestMetadata = AUDIT_LOG_ENABLED
      ? await getAuditRequestMetadata(ctx.headers)
      : UNKNOWN_AUDIT_REQUEST_METADATA;
    await logSignOut(userId, requestMetadata);
  } catch (error) {
    logger
      .withContext({ source: "better-auth" })
      .error(loggableError(error), "Failed to queue userSignedOut audit event");
  }
};

/**
 * ENG-2562: a verification completed but no session was granted.
 *
 * `reason` is the point of the record, not a detail. This fires on the ordinary cross-device click and on
 * a mail-scanner prefetch (`absent`) as readily as on a genuine pre-hijack (`other_user`), so the event
 * alone means "nobody was signed in", NOT "an attack happened". Only `other_user` — a valid intent cookie
 * naming a different account — is inherently suspicious; `invalid` is worth a look; `grant_failed` is our
 * own fault rather than the caller's.
 *
 * Uses the `updated` + marker idiom of `auditPasswordReset` below rather than a new `ZAuditAction`
 * value: it is the established shape for auth-internal events, and it keeps a shared enum out of a fix
 * that has to land on two release branches as well as main. Audit logging is enterprise-gated, so the
 * caller also logs — a self-hoster must still see this.
 */
export const auditVerificationSessionWithheld = async (userId: string, reason: string): Promise<void> => {
  try {
    await queueAuditEventBackground({
      action: "updated",
      targetType: "user",
      userId,
      targetId: userId,
      organizationId: UNKNOWN_DATA,
      status: "success",
      userType: "user",
      newObject: { verificationSessionWithheldMarker: true, reason },
    });
  } catch (error) {
    logger
      .withContext({ source: "better-auth" })
      .error(loggableError(error), "Failed to queue withheld-verification-session audit event");
  }
};

/**
 * Audit a completed password reset — parity with the retired `completePasswordReset` action audit
 * (`updated`/`user`). Run by the password-reset follow-ups (password-reset-follow-ups.ts, wired in
 * auth.ts), once per committed reset. The prior audit's old/new snapshots only
 * captured `{id,email,locale,emailVerified}` — none of which change on a reset — so the meaningful
 * signal is just "this user's password was reset", recorded via the marker.
 */
export const auditPasswordReset = async (userId: string): Promise<void> => {
  try {
    await queueAuditEventBackground({
      action: "updated",
      targetType: "user",
      userId,
      targetId: userId,
      organizationId: UNKNOWN_DATA,
      status: "success",
      userType: "user",
      newObject: { passwordResetMarker: true },
    });
  } catch (error) {
    logger
      .withContext({ source: "better-auth" })
      .error(loggableError(error), "Failed to queue password-reset audit event");
  }
};

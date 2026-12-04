import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { getSessionTokensByIds, getSessionsByUserId } from "@/modules/auth/lib/auth-session-repository";

/**
 * Revoke every session a user holds except one, across BOTH session stores.
 *
 * Sessions live in two places (see `auth.ts`): Postgres, because `session.storeSessionInDatabase` is
 * required for the forward-auth proxies, and Redis via `secondaryStorage`. `findSession` consults Redis
 * first, so a bare `prisma.session.deleteMany()` is NOT a revocation. The app's own DAL (`getSession` in
 * session.ts) checks the row and rejects the session, but Better Auth's endpoints (`/api/auth/*`, the
 * OAuth provider) keep resolving the Redis copy until its TTL. Better Auth's
 * `internalAdapter.deleteSessions` clears both: `secondaryStorage.delete(token)` per token, then the rows.
 *
 * Enumeration comes from Postgres (`getSessionsByUserId`) rather than `internalAdapter.listSessions`,
 * which under `secondaryStorage` reads only the `active-sessions-<userId>` index and returns an empty
 * list if that key was evicted — silently revoking nothing.
 *
 * Known residual, shared with `revokeSessionsOnPasswordReset`: `cookieCache` serves a still-valid
 * `session_data` cookie from its signature alone, so a revoked session's holder keeps a cached session
 * for up to `cookieCache.maxAge` (5 min in auth.ts) without ever hitting either store. Stateless by
 * design upstream (ENG-2591). `getSession` closes that window for the app's own surface by checking the
 * row on every request (ENG-3418), so the residual is Better Auth's endpoints only.
 *
 * Do not read that as "5 minutes of exposure": the window is bounded but what can be done inside it is
 * not. A grant does not expire with the session, and the provider's authorize, consent and continue routes
 * used to mint one from a still-cached session. Those three now read the session store instead
 * (`oauth-grant-session-store.ts`, GHSA-fvxx-76fc-893x). The ENG-2557 strip still revokes OAuth grants in
 * its transaction rather than relying on the sweep alone, for a grant minted before the revocation.
 *
 * One upstream wrinkle: `deleteSessions` prunes the per-token keys and the rows but does not rewrite the
 * `active-sessions-<userId>` index, so `auth.api.listSessions` keeps listing revoked sessions until their
 * TTL. No security consequence — `getSession` needs the per-token key, which is gone — but an "active
 * sessions" view lies immediately after a revocation.
 *
 * `auth` is imported dynamically on purpose: `auth.ts` → `better-auth-hooks.ts` → `sso-recovery.ts`, so a
 * static import here would close an import cycle for this module's callers. Same reason `auth.ts` reaches
 * for `await import("@/modules/email")`.
 *
 * @returns the number of sessions revoked.
 */
export const revokeUserSessionsExcept = async ({
  userId,
  keepSessionToken,
}: {
  userId: string;
  keepSessionToken?: string;
}): Promise<number> => {
  const sessions = (await getSessionsByUserId(userId)).filter(
    (session) => session.token !== keepSessionToken
  );
  try {
    return await deleteUserSessionTokens(
      userId,
      sessions.map((session) => session.token)
    );
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      unrevokedSessionIds.set(
        error,
        sessions.map((session) => session.id)
      );
    }
    throw error;
  }
};

/**
 * The sessions `revokeUserSessionsExcept` read but couldn't revoke, by row id (which can't be used to sign
 * in), keyed by the error it rethrew. The error itself stays the store's, so every caller logs what failed,
 * and a logger serialising it never writes the ids.
 */
const unrevokedSessionIds = new WeakMap<object, string[]>();

/**
 * The sessions a failed `revokeUserSessionsExcept` read and left, so a caller can retry exactly that set.
 * `null` when the error didn't come from that revocation, as when reading the sessions failed.
 */
export const getUnrevokedSessionIds = (error: unknown): string[] | null =>
  (typeof error === "object" && error !== null && unrevokedSessionIds.get(error)) || null;

/** SHA-256 of a session token, for naming a session where the token itself must not be stored. */
export const hashSessionToken = (sessionToken: string): string =>
  createHash("sha256").update(sessionToken).digest("hex");

/**
 * Revokes the sessions a two-factor change recorded (`sessionIds`), never the one whose token hashes to
 * `keepSessionTokenHash`. A session created since, such as a sign-in that met the new setting, isn't in the
 * set, so it is kept without comparing clocks. With no recorded set (`null`: the change couldn't read its
 * sessions), every session but the kept one goes, so a session from before the change can't survive; a
 * sign-in made since then signs in again. Idempotent: a second run finds nothing left to revoke.
 *
 * @returns the number of sessions revoked.
 */
export const revokeRecordedUserSessions = async ({
  userId,
  sessionIds,
  keepSessionTokenHash,
}: {
  userId: string;
  sessionIds: string[] | null;
  keepSessionTokenHash: string | null;
}): Promise<number> => {
  const tokens = (
    sessionIds === null
      ? (await getSessionsByUserId(userId)).map(({ token }) => token)
      : await getSessionTokensByIds(userId, sessionIds)
  ).filter((token) => keepSessionTokenHash === null || hashSessionToken(token) !== keepSessionTokenHash);
  return await deleteUserSessionTokens(userId, tokens);
};

const deleteUserSessionTokens = async (userId: string, tokens: string[]): Promise<number> => {
  if (tokens.length === 0) {
    return 0;
  }

  const { auth } = await import("@/modules/auth/lib/auth");
  const ctx = await auth.$context;
  await ctx.internalAdapter.deleteSessions(tokens);

  logger.info({ userId, revoked: tokens.length }, "Revoked user sessions");

  return tokens.length;
};

/**
 * Retry Better Auth's session-cache cleanup for a user after it failed post-commit (a reset or a deletion
 * whose Redis step threw): drop the user's cached sessions and write the revoked-before marker that makes
 * Better Auth's own routes refuse them. The rows are already gone. Best-effort: `false` when the store is
 * still failing, and the cached sessions then live until their TTL.
 */
export const retrySessionCacheCleanup = async (userId: string): Promise<boolean> => {
  try {
    const { auth } = await import("@/modules/auth/lib/auth");
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUserSessions(userId);
    return true;
  } catch (error) {
    logger.error({ userId, err: loggableError(error) }, "Session cache cleanup retry failed");
    return false;
  }
};

/**
 * Revoke one session by its (unsigned) token, across both stores. Same rationale as above — a raw
 * Prisma delete leaves the Redis copy resolvable by `getSession` until its TTL — for callers that hold a
 * token rather than a user id, like the SSO-recovery failure path killing the session its cookie names.
 */
export const revokeSessionByToken = async (sessionToken: string): Promise<void> => {
  // Restores the guard the retired `deleteSessionBySessionToken` carried. Not reachable from the one
  // caller today — the recovery-completion route returns early on a missing cookie — but this is an
  // exported helper in an auth module, and a blank token would reach `secondaryStorage.delete("")` plus a
  // `deleteMany` on `token IN ('')`: a no-op that reports a successful revocation, which is the worst
  // failure mode this function has. `.trim()` before `.min(1)` is deliberately stricter than the original
  // `min(1)`, since a whitespace-only token is exactly as meaningless as an empty one and session tokens
  // are opaque values that never contain whitespace.
  validateInputs([sessionToken, z.string().trim().min(1)]);

  const { auth } = await import("@/modules/auth/lib/auth");
  const ctx = await auth.$context;
  await ctx.internalAdapter.deleteSessions([sessionToken]);
};

import "server-only";
import type { User } from "better-auth";
import { AsyncLocalStorage } from "node:async_hooks";

/** The Better Auth route that resets a password with an emailed token. */
export const PASSWORD_RESET_PATH = "/reset-password";

/** The Better Auth routes that delete the signed-in user: the password-confirmed POST and the emailed link. */
export const ACCOUNT_DELETION_PATHS: ReadonlySet<string> = new Set(["/delete-user", "/delete-user/callback"]);

/**
 * A password reset or account deletion whose database write has run, and whose user it was. Our Prisma
 * adapter runs without transactions, so "committed" here means the write happened; nothing rolls it back.
 */
export interface TCommittedAuthChange {
  kind: "password-reset" | "account-deletion";
  userId: string;
}

interface TPostCommitState {
  committed?: TCommittedAuthChange;
  deletionCandidate?: User;
}

const store = new AsyncLocalStorage<TPostCommitState>();

/**
 * Record, from an after-commit database hook, that this request's reset or deletion committed. A no-op
 * outside {@link trackPostCommit} (a direct `auth.api` call, a test).
 */
export const recordPostCommit = (change: TCommittedAuthChange): void => {
  const current = store.getStore();
  if (current) current.committed = change;
};

/**
 * Record, from the deletion's `beforeDelete`, the user this request is about to delete, once every guard has
 * passed. If Better Auth then deletes the row but fails before queueing its after-delete hook, the caller can
 * still tell the deletion happened and finish it (see `settleAccountDeletionWithoutHook`). A no-op outside
 * {@link trackPostCommit}.
 */
export const recordDeletionCandidate = (user: User): void => {
  const current = store.getStore();
  if (current) current.deletionCandidate = user;
};

/**
 * Run a Better Auth call and report whether it committed a reset or a deletion, whatever it returned or
 * threw afterwards.
 *
 * Since Better Auth 1.7.28 the session-cache cleanup that follows the commit throws when Redis fails
 * (better-auth#12806, #12858), so the request fails although the password changed or the user is gone.
 * The callers use this to answer with what actually happened instead of a bare 500.
 */
export const trackPostCommit = async <T>(
  run: () => Promise<T>
): Promise<
  ({ ok: true; value: T } & TPostCommitState) | ({ ok: false; error: unknown } & TPostCommitState)
> => {
  const state: TPostCommitState = {};
  return store.run(state, async () => {
    try {
      const value = await run();
      return { ok: true as const, value, ...state };
    } catch (error) {
      return { ok: false as const, error, ...state };
    }
  });
};

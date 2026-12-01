import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/** A password reset or account deletion whose database write has committed, and whose user it was. */
export interface TCommittedAuthChange {
  kind: "password-reset" | "account-deletion";
  userId: string;
}

const store = new AsyncLocalStorage<{ committed?: TCommittedAuthChange }>();

/**
 * Record, from an after-commit database hook, that this request's reset or deletion committed. A no-op
 * outside {@link trackPostCommit} (a direct `auth.api` call, a test).
 */
export const recordPostCommit = (change: TCommittedAuthChange): void => {
  const current = store.getStore();
  if (current) current.committed = change;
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
  | { ok: true; value: T; committed?: TCommittedAuthChange }
  | { ok: false; error: unknown; committed?: TCommittedAuthChange }
> => {
  const state: { committed?: TCommittedAuthChange } = {};
  return store.run(state, async () => {
    try {
      const value = await run();
      return { ok: true as const, value, committed: state.committed };
    } catch (error) {
      return { ok: false as const, error, committed: state.committed };
    }
  });
};

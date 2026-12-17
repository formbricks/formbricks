import "server-only";
import { AuthorizationError } from "@formbricks/types/errors";
import { getRequestDecisionMemo, recordAuthorizationCheckIssued } from "./context";
import type {
  TAuthorizationAction,
  TAuthorizationActor,
  TAuthorizationResource,
  TAuthorizationResourceForAction,
} from "./contract";
import { authorizationCoordinator } from "./coordinator";
import type { AuthorizationEvaluator } from "./evaluator";

/**
 * The single, engine-independent authorization interface for Formbricks (Phase 0
 * of the Authorization & Access Refinement project).
 *
 * `can` returns a boolean decision; `assertCan` throws an `AuthorizationError`
 * on denial. Both evaluate today's authorization rules and change nothing about
 * who can access what — they only funnel scattered checks through one boundary.
 * SpiceDB is the sole evaluator. Product call sites stay independent of its SDK
 * and receive only Formbricks-owned decisions and typed operational failures.
 */

const evaluator: AuthorizationEvaluator = authorizationCoordinator;

/** Every field of the actor and the resource, so two checks share a key only when they are the same check. */
const getDecisionKey = (
  actor: TAuthorizationActor,
  action: TAuthorizationAction,
  resource: TAuthorizationResource
): string =>
  JSON.stringify([
    actor.type,
    actor.id,
    action,
    Object.entries(resource).sort(([left], [right]) => left.localeCompare(right)),
  ]);

/**
 * Whether `actor` may perform `action` on `resource`.
 *
 * Counted here, once, ahead of the evaluator call — the ENG-1739 per-request instrumentation. This
 * is the one place every `can()` and `assertCan()` call passes through regardless of caller, so it
 * is the only place a count taken here is guaranteed not to miss or double-count a decision.
 *
 * The count increments *before* the evaluator answers, so a thrown error from the evaluator still
 * counts as one issued decision — the metric tracks "checks issued", not "checks completed". Both
 * are useful; this one answers "how many authorization decisions did this page attempt" and is the
 * number that catches an N+1 regression regardless of whether any individual check fails.
 */
export const can = <TAction extends TAuthorizationAction>(
  actor: TAuthorizationActor,
  action: TAction,
  resource: TAuthorizationResourceForAction<NoInfer<TAction>>
): Promise<boolean> => {
  recordAuthorizationCheckIssued();

  const memo = getRequestDecisionMemo();
  if (!memo) return evaluator.can(actor, action, resource);

  const key = getDecisionKey(actor, action, resource);
  const memoized = memo.get(key);
  if (memoized) return memoized;

  const decision = evaluator.can(actor, action, resource);
  memo.set(key, decision);
  // An operational failure is not a decision: forget it, so the next check asks the evaluator again.
  decision.catch(() => {
    if (memo.get(key) === decision) memo.delete(key);
  });
  return decision;
};

/** Assert that `actor` may perform `action` on `resource`, throwing `AuthorizationError` otherwise. */
export const assertCan = async <TAction extends TAuthorizationAction>(
  actor: TAuthorizationActor,
  action: TAction,
  resource: TAuthorizationResourceForAction<NoInfer<TAction>>
): Promise<void> => {
  const allowed = await can(actor, action, resource);
  if (!allowed) {
    throw new AuthorizationError("Not authorized");
  }
};

export type {
  TAuthorizationAction,
  TAuthorizationActor,
  TAuthorizationResource,
  TAuthorizationResourceForAction,
  TAuthorizationResourceType,
} from "./contract";

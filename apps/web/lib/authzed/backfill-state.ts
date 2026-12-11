import "server-only";
import {
  type TAuthzedParentEdge,
  type TAuthzedPermissionMismatch,
  type TAuthzedSourceRef,
} from "./backfill-diff";
import {
  type TAuthzedBackfillApply,
  type TAuthzedBackfillFailure,
  type TAuthzedBackfillResult,
  type TAuthzedBackfillSource,
} from "./backfill-types";
import type { TAuthzedClient } from "./client";
import { AuthzedError } from "./errors";
import type { TAuthzedProjectionResult } from "./projection";

/** Entries reported individually before the list is capped and only counters remain accurate. */
const MAX_REPORTED_ENTRIES = 100;

const toErrorCode = (error: unknown): Readonly<{ attempts: number; code: string; retryable: boolean }> =>
  error instanceof AuthzedError
    ? { attempts: error.attempts, code: error.code, retryable: error.retryable }
    : { attempts: 1, code: "authzed_internal", retryable: false };

/**
 * One run's mutable tallies and capped report lists.
 *
 * Held in an explicit object rather than in closure variables so every unit of work can be a
 * module-level function. The orchestrator used to close over a dozen `let`s, which made it a single
 * function too large to reason about — and every defect found while reviewing this tool was in that
 * function.
 */
type TRunState = {
  completedAtSnapshot: string | null;
  failed: number;
  readonly failures: TAuthzedBackfillFailure[];
  ignored: number;
  invalid: number;
  lastOrganizationId: string | null;
  lastSurveyId: string | null;
  mismatchedParentCount: number;
  readonly mismatchedParents: TAuthzedParentEdge[];
  mismatchedPermissionCount: number;
  readonly mismatchedPermissions: TAuthzedPermissionMismatch[];
  missingCount: number;
  orphaned: number;
  readonly orphans: TAuthzedSourceRef[];
  pruned: number;
  reconciled: number;
  scanned: number;
  skipped: number;
  truncated: boolean;
  readonly unmanaged: Array<Readonly<{ objectId: string; objectType: string; relation: string }>>;
  unmanagedCount: number;
};

export const createRunState = (): TRunState => ({
  completedAtSnapshot: null,
  failed: 0,
  failures: [],
  ignored: 0,
  invalid: 0,
  lastOrganizationId: null,
  lastSurveyId: null,
  mismatchedParentCount: 0,
  mismatchedParents: [],
  mismatchedPermissionCount: 0,
  mismatchedPermissions: [],
  missingCount: 0,
  orphaned: 0,
  orphans: [],
  pruned: 0,
  reconciled: 0,
  scanned: 0,
  skipped: 0,
  truncated: false,
  unmanaged: [],
  unmanagedCount: 0,
});

/** A unit of work's whole world: the run's tallies plus the configuration every unit shares. */
export type TRunContext = Readonly<{
  apply: TAuthzedBackfillApply;
  client: Pick<TAuthzedClient, "readRelationships">;
  isPruning: boolean;
  maxPrune: number;
  mode: "apply" | "dry_run";
  /**
   * Whether a per-organization observation owns the orphan tallies.
   *
   * False only for a full scope, where the streamed sweep sees strictly more — counting on both paths
   * would report every stale relationship twice, and the default invocation is exactly that
   * combination (dry run, full scope).
   */
  ownsOrphanAccounting: boolean;
  sourceReads: TAuthzedBackfillSource;
  state: TRunState;
}>;

/** Append while honouring the reporting cap, so a run against a broken instance cannot emit a huge line. */
export const pushCapped = <T>(list: T[], items: ReadonlyArray<T>): void => {
  list.push(...items.slice(0, Math.max(0, MAX_REPORTED_ENTRIES - list.length)));
};

export const recordFailure = (state: TRunState, organizationId: string, error: unknown): void => {
  state.failed++;
  pushCapped(state.failures, [{ organizationId, ...toErrorCode(error) }]);
};

export const recordProjectionFailure = (
  state: TRunState,
  organizationId: string,
  result: TAuthzedProjectionResult
): void => {
  state.failed++;
  pushCapped(state.failures, [
    result.status === "failed"
      ? { attempts: result.attempts, code: result.code, organizationId, retryable: result.retryable }
      : // `disabled` reaching here means AuthZed was switched off mid-run; nothing was attempted.
        { attempts: 0, code: "authzed_disabled", organizationId, retryable: false },
  ]);
};

export const recordMismatchedParents = (state: TRunState, edges: ReadonlyArray<TAuthzedParentEdge>): void => {
  state.mismatchedParentCount += edges.length;
  pushCapped(state.mismatchedParents, edges);
};

export const recordMismatchedPermissions = (
  state: TRunState,
  mismatches: ReadonlyArray<TAuthzedPermissionMismatch>
): void => {
  state.mismatchedPermissionCount += mismatches.length;
  pushCapped(state.mismatchedPermissions, mismatches);
};

/**
 * Fold one organization's tallies into the run's.
 *
 * The snapshot and the survey cursor are run-level and never set by a unit, so they are left alone.
 */
export const mergeUnitState = (run: TRunState, unit: TRunState): void => {
  run.failed += unit.failed;
  run.ignored += unit.ignored;
  run.invalid += unit.invalid;
  run.mismatchedParentCount += unit.mismatchedParentCount;
  run.mismatchedPermissionCount += unit.mismatchedPermissionCount;
  run.missingCount += unit.missingCount;
  run.orphaned += unit.orphaned;
  run.pruned += unit.pruned;
  run.reconciled += unit.reconciled;
  run.scanned += unit.scanned;
  run.skipped += unit.skipped;
  run.unmanagedCount += unit.unmanagedCount;
  run.truncated ||= unit.truncated;
  run.lastOrganizationId = unit.lastOrganizationId ?? run.lastOrganizationId;
  pushCapped(run.failures, unit.failures);
  pushCapped(run.mismatchedParents, unit.mismatchedParents);
  pushCapped(run.mismatchedPermissions, unit.mismatchedPermissions);
  pushCapped(run.orphans, unit.orphans);
  pushCapped(run.unmanaged, unit.unmanaged);
};

/**
 * What a unit is permitted to prune.
 *
 * `overBudget` is carried separately rather than inferred from an empty `refs`, because "nothing to
 * prune" and "too much to prune safely" must lead to different decisions and an empty list cannot tell
 * them apart. The workspace scope depends on the difference: naming a workspace whose row is gone
 * deletes *every* relationship on it, so that target has to be withheld when the budget was exceeded.
 */
export type TPruneDecision = Readonly<{
  overBudget: boolean;
  refs: ReadonlyArray<TAuthzedSourceRef>;
}>;

/**
 * A failure outranks drift, and only a run that found nothing outstanding is `reconciled`.
 *
 * Every category of *unrepaired* state counts, not just the ones this tool can fix. `missing` and
 * `mismatchedParents` matter as much as `orphaned` — without them a dry run over an empty SpiceDB would
 * report "reconciled", the exact state this tool exists to fix — and so do `invalid` and `unmanaged`,
 * which are deliberately left alone. A cross-organization source row or an unrecognized relationship is
 * still authorization state nothing accounts for, and a clean exit here is what gates shadow evaluation
 * and enforcement, so it must not be reachable while any of them remain.
 */
export const toRunStatus = (state: TRunState): TAuthzedBackfillResult["status"] => {
  if (state.failed > 0) {
    return "failed";
  }

  const hasDrift =
    state.orphaned > state.pruned ||
    state.missingCount > 0 ||
    state.mismatchedParentCount > 0 ||
    state.mismatchedPermissionCount > 0 ||
    state.invalid > 0 ||
    state.unmanagedCount > 0 ||
    state.truncated;

  return hasDrift ? "drifted" : "reconciled";
};

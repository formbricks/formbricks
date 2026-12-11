import "server-only";
import { type TAuthzedSourceRef } from "./backfill-diff";
import { tallySweepPage } from "./backfill-observation";
import { type TRunContext, recordProjectionFailure } from "./backfill-state";
import { reconcileTargets, toRepairTargets } from "./backfill-targets";
import { forEachRelationshipPage } from "./relationship-reads";

/**
 * Sweep every managed resource type to find resources PostgreSQL no longer holds at all.
 *
 * Two phases, and the order is the safety property. The whole sweep is observed and counted first;
 * only then, and only if the confirmed total fits the budget, is anything deleted. Enforcing the cap
 * while streaming would delete every page that fit and halt on the one that did not — so a run aimed
 * at the wrong database would revoke a cap's worth of live access instead of revoking none, which
 * inverts what the cap is for.
 *
 * Streamed rather than drained: a resource type has no upper bound in a real deployment, so
 * accumulating one would hold the whole store in memory and trip the per-unit observation bound,
 * turning the only mode that can remove stale relationships into one that fails permanently on exactly
 * the deployments that need it. Only the prunable refs are accumulated, and the budget bounds those.
 */
export const sweepGlobalOrphans = async (
  ctx: TRunContext,
  resourceTypes: ReadonlyArray<string>
): Promise<void> => {
  const { state } = ctx;
  // Bounded by the budget: past it nothing will be pruned anyway, so there is no reason to hold more.
  const prunable: TAuthzedSourceRef[] = [];
  const seenOrphanRefs = new Set<string>();
  let sweepOrphans = 0;

  for (const resourceType of resourceTypes) {
    await forEachRelationshipPage(ctx.client, { resourceType }, async (relationships) => {
      const fresh = await tallySweepPage(ctx, seenOrphanRefs, relationships);
      sweepOrphans += fresh.length;
      // Bounded by the prune budget, *not* by the reporting cap: `pushCapped` would silently stop at
      // 100 and under-prune a run that is entirely within its budget.
      prunable.push(...fresh.slice(0, Math.max(0, ctx.maxPrune - prunable.length)));
    });
  }

  if (!ctx.isPruning || sweepOrphans === 0) {
    return;
  }

  if (sweepOrphans > ctx.maxPrune) {
    // Nothing has been deleted yet, and nothing will be.
    state.skipped++;

    return;
  }

  const failure = await reconcileTargets(ctx.apply, toRepairTargets(prunable));
  if (failure) {
    // Attributed to no organization: a fully orphaned resource has none left to attribute it to.
    recordProjectionFailure(state, "", failure);

    return;
  }

  state.pruned += prunable.length;
};

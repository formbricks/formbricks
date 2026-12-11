import "server-only";
import { getOrganizationScopedResourceTypes } from "./backfill-diff";
import { enumerateOrganizations, processOrganization } from "./backfill-organizations";
import { sweepGlobalOrphans } from "./backfill-orphans";
import {
  findMismatchedParentEdges,
  findMissingSourceRefs,
  organizationExists,
  readKnowledgeGraphApiKeySource,
  readKnowledgeGraphMcpGrantIdPage,
  readKnowledgeGraphMcpSource,
  readOrganizationIdPage,
  readOrganizationSource,
  readSurveyIdPage,
  readSurveySource,
  readWorkspaceSource,
} from "./backfill-source";
import { type TRunContext, createRunState, recordFailure, toRunStatus } from "./backfill-state";
import { runSurveyScope } from "./backfill-surveys";
import {
  type TAuthzedBackfillDependencies,
  type TAuthzedBackfillRequest,
  type TAuthzedBackfillResult,
  type TAuthzedBackfillScope,
  type TAuthzedBackfillSource,
} from "./backfill-types";
import { processWorkspace } from "./backfill-workspaces";
import { AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN } from "./constants";
import { AUTHZED_ERROR_CODES, AuthzedError } from "./errors";

export const defaultBackfillSource: TAuthzedBackfillSource = {
  readKnowledgeGraphMcpGrantIdPage,
  readKnowledgeGraphMcpSource,
  readKnowledgeGraphApiKeySource,
  findMismatchedParentEdges,
  findMissingSourceRefs,
  organizationExists,
  readOrganizationIdPage,
  readOrganizationSource,
  readSurveyIdPage,
  readSurveySource,
  readWorkspaceSource,
};

const runScope = async (ctx: TRunContext, scope: TAuthzedBackfillScope): Promise<void> => {
  if (scope.kind === "survey") {
    await runSurveyScope(ctx, scope.afterSurveyId);

    return;
  }

  if (scope.kind === "workspace") {
    await processWorkspace(ctx, scope.workspaceId);

    return;
  }

  if (scope.kind === "organization") {
    if (!(await ctx.sourceReads.organizationExists(scope.organizationId))) {
      throw new AuthzedError({
        attempts: 0,
        code: AUTHZED_ERROR_CODES.NOT_FOUND,
        operation: "backfill_scope",
        retryable: false,
      });
    }
    await processOrganization(ctx, scope.organizationId);

    return;
  }

  // The sweep runs even if enumeration broke off part way: it is independent of organization paging,
  // and it is the only thing that can find a resource no organization can reach.
  await enumerateOrganizations(ctx, scope.afterOrganizationId);
  try {
    await sweepGlobalOrphans(ctx, getOrganizationScopedResourceTypes());
  } catch (error) {
    ctx.state.truncated = true;
    recordFailure(ctx.state, "", error);
  }
};

/**
 * A revision read after all work, so it post-dates every write this run made and can serve as an
 * `at_least_as_fresh` floor. Any managed type answers: the revision is a property of the datastore,
 * not of the filter.
 */
const captureClosingSnapshot = async (ctx: TRunContext): Promise<string | null> => {
  try {
    const closing = await ctx.client.readRelationships({
      filter: { resourceType: "organization" },
      limit: 1,
    });

    return closing.snapshot?.token ?? null;
  } catch {
    // A freshness floor that might pre-date the writes is worse than none at all.
    return null;
  }
};

export const runAuthzedBackfill = async (
  request: TAuthzedBackfillRequest,
  dependencies: TAuthzedBackfillDependencies
): Promise<TAuthzedBackfillResult> => {
  const { apply, client, source: sourceReads = defaultBackfillSource } = dependencies;
  const state = createRunState();
  const ctx: TRunContext = {
    apply,
    client,
    isPruning: request.prune && request.mode === "apply",
    // Defence in depth: the parser already bounds this, but `runAuthzedBackfill` is exported and a
    // caller passing 0 would make an over-cap unit invisible in `status`.
    maxPrune: Math.max(1, Math.min(request.maxPrune, AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN)),
    mode: request.mode,
    // The two streaming scopes count orphans in their sweep; the narrow ones own them per unit.
    ownsOrphanAccounting: request.scope.kind !== "all" && request.scope.kind !== "survey",
    sourceReads,
    state,
  };

  await runScope(ctx, request.scope);

  if (request.mode === "apply" && state.failed === 0) {
    state.completedAtSnapshot = await captureClosingSnapshot(ctx);
  }

  return {
    completedAtSnapshot: state.completedAtSnapshot,
    counters: {
      failed: state.failed,
      ignored: state.ignored,
      invalid: state.invalid,
      mismatchedParents: state.mismatchedParentCount,
      mismatchedPermissions: state.mismatchedPermissionCount,
      missing: state.missingCount,
      orphaned: state.orphaned,
      pruned: state.pruned,
      reconciled: state.reconciled,
      scanned: state.scanned,
      skipped: state.skipped,
      unmanaged: state.unmanagedCount,
    },
    failures: state.failures,
    lastOrganizationId: state.lastOrganizationId,
    lastSurveyId: state.lastSurveyId,
    mismatchedParents: state.mismatchedParents,
    mismatchedPermissions: state.mismatchedPermissions,
    mode: request.mode,
    orphanScope: request.scope.kind === "all" || request.scope.kind === "survey" ? "all" : "known_resources",
    orphans: state.orphans,
    scope: request.scope.kind,
    status: toRunStatus(state),
    truncated: state.truncated,
    unmanaged: state.unmanaged,
  };
};

export {
  type TAuthzedBackfillApply,
  type TAuthzedBackfillScope,
  type TAuthzedBackfillRequest,
  type TAuthzedBackfillSource,
  type TAuthzedBackfillDependencies,
  type TAuthzedBackfillCounters,
  type TAuthzedBackfillFailure,
  type TAuthzedBackfillResult,
} from "./backfill-types";

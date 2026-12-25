import "server-only";
import {
  type TAuthzedSourceRef,
  findMismatchedPermissionRelations,
  findUnprojectedSourceRefs,
  sourceRefKey,
  summarizeObservation,
} from "./backfill-diff";
import {
  dashboardObservationFilters,
  observeResources,
  recordObservationSummary,
  recordScopedOrphans,
  workspaceTeamObservationFilters,
} from "./backfill-observation";
import { type TAuthzedWorkspaceSource } from "./backfill-source";
import { toWorkspaceSourceRefs } from "./backfill-source-refs";
import {
  type TPruneDecision,
  type TRunContext,
  recordFailure,
  recordMismatchedPermissions,
  recordProjectionFailure,
} from "./backfill-state";
import {
  NO_TARGETS,
  mergeTargets,
  reconcileTargets,
  toMcpGrantIds,
  toRepairTargets,
} from "./backfill-targets";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import { readAllRelationships } from "./relationship-reads";

const observeWorkspace = async (
  ctx: TRunContext,
  workspaceId: string,
  source: TAuthzedWorkspaceSource
): Promise<TPruneDecision> => {
  const observations = await Promise.all([
    readAllRelationships(ctx.client, { resourceId: workspaceId, resourceType: "workspace" }),
    ...[
      ...new Set(source.feedbackDirectoryAssignments.map(({ feedbackDirectoryId }) => feedbackDirectoryId)),
    ].map((feedbackDirectoryId) =>
      readAllRelationships(ctx.client, {
        resourceId: feedbackDirectoryId,
        resourceType: "feedback_directory",
      })
    ),
    ...source.feedbackDirectoryAssignments.map(
      ({ feedbackDirectoryId, workspaceId: assignmentWorkspaceId }) =>
        readAllRelationships(ctx.client, {
          resourceId: getFeedbackDirectoryAssignmentObjectId(feedbackDirectoryId, assignmentWorkspaceId),
          resourceType: "feedback_directory_assignment",
        })
    ),
  ]);
  // A workspace can hold thousands of surveys, so these go through the bounded windows instead, and
  // so do its dashboards, their pages and its teams' `workspace_team` objects.
  const windowed = await observeResources(ctx.client, [
    ...source.surveyIds.map((surveyId) => ({ resourceId: surveyId, resourceType: "survey" })),
    ...dashboardObservationFilters(source),
    ...workspaceTeamObservationFilters(source),
  ]);
  const summary = summarizeObservation([
    ...observations.flatMap(({ relationships }) => relationships),
    ...windowed.relationships,
  ]);
  await recordObservationSummary(ctx, summary);

  if (ctx.mode === "dry_run") {
    // Dry run only. An applying run converges this direction by writing, so counting it beforehand would
    // leave a successful repair reporting `drifted` and exiting 2 on the strength of a pre-write reading.
    ctx.state.missingCount += findUnprojectedSourceRefs(
      toWorkspaceSourceRefs(source, workspaceId),
      summary.sourceRefs
    ).length;
    recordMismatchedPermissions(
      ctx.state,
      findMismatchedPermissionRelations(source.expectedRelationships, summary.managedRelationships)
    );
  }

  return recordScopedOrphans(ctx, summary);
};

/**
 * Drop prune targets whose deletion would reach outside the named workspace.
 *
 * A grant ref implies its principal — `normalizeTargets` in both reconcilers adds the team or API key a
 * grant names — and when that principal has no PostgreSQL row the reconciler deletes subject-wide: every
 * workspace relationship for that team, or every organization *and* workspace relationship for that key.
 * One in-budget orphan on this workspace would therefore delete relationships in other tenants, none of
 * them counted against `pruned` or weighed against the cap.
 *
 * That fan-out is correct convergence — those relationships genuinely should go — but it is the
 * organization or full sweep's unit of work, not this one's. Here the ref stays counted in `orphaned` and
 * is withheld, so the run finishes `drifted` and tells the operator a wider scope is needed.
 */
const withinWorkspaceScope = async (
  ctx: TRunContext,
  refs: ReadonlyArray<TAuthzedSourceRef>
): Promise<ReadonlyArray<TAuthzedSourceRef>> => {
  const principalFor = (ref: TAuthzedSourceRef): TAuthzedSourceRef | null => {
    if (ref.kind === "workspaceTeamGrant") {
      return { kind: "team", teamId: ref.teamId };
    }
    if (ref.kind === "apiKeyWorkspaceGrant") {
      return { apiKeyId: ref.apiKeyId, kind: "apiKey" };
    }

    return null;
  };

  const principals = refs.map(principalFor).filter((ref): ref is TAuthzedSourceRef => ref !== null);
  if (principals.length === 0) {
    return refs;
  }

  const missing = new Set(
    (await ctx.sourceReads.findMissingSourceRefs(principals)).map((ref) => sourceRefKey(ref))
  );

  return refs.filter((ref) => {
    const principal = principalFor(ref);

    return principal === null || !missing.has(sourceRefKey(principal));
  });
};

/**
 * Reconcile one workspace's grants.
 *
 * The narrowest unit available, and unlike an organization it does not have to exist: a workspace whose
 * row is gone is the case most worth repairing, and its relationships are reachable from the ID the
 * caller supplied.
 *
 * Narrow, but not hermetic. The API keys holding grants on this workspace are reconciled in full, which
 * covers every *other* workspace those keys hold too — a key is reconciled as a unit, and splitting it
 * would mean writing a second, narrower implementation of the same convergence. Everything that reaches
 * that way is convergent: it writes what PostgreSQL says.
 *
 * Deletion is held to the stated scope separately, by `withinWorkspaceScope`. Without it a grant whose
 * principal had been deleted would make the reconciler delete subject-wide, reaching other tenants on the
 * strength of one orphan here — see that function for why those cases are deferred instead.
 */
export const processWorkspace = async (ctx: TRunContext, workspaceId: string): Promise<void> => {
  const { state } = ctx;
  state.scanned++;

  let source: TAuthzedWorkspaceSource;
  try {
    source = await ctx.sourceReads.readWorkspaceSource(workspaceId);
  } catch (error) {
    // No organization to attribute this to: the read that would have told us which one failed.
    recordFailure(state, "", error);

    return;
  }

  // Attributed to the owning tenant where PostgreSQL knows one. The empty string is also the sweep's
  // marker for an orphan with no organization left, so a workspace that still has a row must not
  // report it.
  const failureOrganizationId = source.organizationId ?? "";

  state.invalid +=
    source.invalidWorkspaceTeamGrants.length +
    source.invalidApiKeyWorkspaceGrants.length +
    source.invalidFeedbackDirectoryAssignments.length;

  // Declared without a value, like `source` above: the `catch` returns, so an initializer here would be
  // dead — and a dead initializer on a prune decision is worse than noise, since it reads as a safe
  // default that nothing actually falls back to.
  let decision: TPruneDecision;
  try {
    const observed = await observeWorkspace(ctx, workspaceId, source);
    decision = { ...observed, refs: await withinWorkspaceScope(ctx, observed.refs) };
  } catch (error) {
    state.truncated = true;
    recordFailure(state, failureOrganizationId, error);

    return;
  }

  if (ctx.mode === "dry_run") {
    return;
  }

  const failure = await reconcileTargets(
    ctx.apply,
    mergeTargets(
      {
        ...NO_TARGETS,
        apiKeyIds: [],
        apiKeyWorkspaceGrants: source.apiKeyWorkspaceGrants,
        brandKitIds: [],
        dashboardIds: source.dashboardIds,
        dashboardPageIds: source.dashboardPageIds,
        feedbackDirectoryAssignmentObjectIds: [],
        feedbackDirectoryAssignments: source.feedbackDirectoryAssignments,
        feedbackDirectoryIds: [],
        mcpGrantIds: toMcpGrantIds(source.mcpGrantSelections),
        memberships: [],
        surveyIds: source.surveyIds,
        teamIds: [],
        teamMemberships: [],
        // Naming the workspace projects its parent edge when the row exists, and removes *every*
        // relationship on it when the row does not — team grants and API-key grants included. That
        // second case is a prune by the definition on `TAuthzedBackfillRequest`: reconciling a record
        // observed only in SpiceDB. So it needs the same permission, budget and accounting as any other
        // prune, rather than happening as a side effect of naming a stale ID with `--apply`.
        //
        // `overBudget` is load-bearing here, not decoration: without it an over-cap unit would report
        // `skipped: 1, pruned: 0` and still perform the widest deletion available on that workspace,
        // which inverts what the cap is for.
        workspaceIds: source.workspaceExists || (ctx.isPruning && !decision.overBudget) ? [workspaceId] : [],
        workspaceTeamGrants: source.workspaceTeamGrants,
      },
      toRepairTargets(decision.refs)
    )
  );

  if (failure) {
    recordProjectionFailure(state, failureOrganizationId, failure);

    return;
  }

  state.pruned += decision.refs.length;
  state.reconciled++;
};

import "server-only";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import {
  type TAuthzedSourceRef,
  findMismatchedPermissionRelations,
  findUnprojectedSourceRefs,
  summarizeObservation,
} from "./backfill-diff";
import { auditKnowledgeGraphCredentials } from "./backfill-graph-credentials";
import { auditKnowledgeGraphMcpCredentials, visitKnowledgeGraphMcpGrantPages } from "./backfill-graph-mcp";
import {
  observeOrganizationResources,
  recordObservationSummary,
  recordScopedOrphans,
  tallySweepPage,
} from "./backfill-observation";
import { type TAuthzedOrganizationSource } from "./backfill-source";
import { toSourceRefs } from "./backfill-source-refs";
import {
  type TPruneDecision,
  type TRunContext,
  createRunState,
  mergeUnitState,
  recordFailure,
  recordMismatchedPermissions,
  recordProjectionFailure,
} from "./backfill-state";
import { mergeTargets, reconcileTargets, toMcpGrantIds, toRepairTargets } from "./backfill-targets";
import type { TAuthzedRelationship } from "./client";
import {
  AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY,
  AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
} from "./constants";
import type { TAuthzedProjectionResult } from "./projection";
import { runChunked } from "./projection-chunks";

/**
 * Observe one organization's own resources and record what that implies.
 *
 * Returns the refs to hand a reconciler as repair targets. Throws if the observation could not be
 * completed, which the caller must treat as "this unit could not be observed" rather than as
 * "nothing stale here".
 */
const observeOrganization = async (
  ctx: TRunContext,
  organizationId: string,
  source: TAuthzedOrganizationSource
): Promise<TPruneDecision> => {
  const { state } = ctx;
  const observation = await observeOrganizationResources(ctx.client, organizationId, source);
  const summary = summarizeObservation(observation.relationships);

  if (ctx.mode === "dry_run") {
    // The direction an applying run converges by writing, and the only one a report can speak to.
    state.missingCount += findUnprojectedSourceRefs(toSourceRefs(source), summary.sourceRefs).length;
    recordMismatchedPermissions(
      state,
      findMismatchedPermissionRelations(source.expectedRelationships, summary.managedRelationships)
    );
  }

  const initialOrphans = state.orphaned;
  const parentDecision = ctx.ownsOrphanAccounting
    ? (await recordObservationSummary(ctx, summary), await recordScopedOrphans(ctx, summary))
    : { overBudget: false, refs: [] };
  const credentialRefs: TAuthzedSourceRef[] = [];
  const seen = new Set<string>();
  let credentialOrphans = 0;
  const onMissing = (refs: ReadonlyArray<TAuthzedSourceRef>) => {
    state.missingCount += refs.length;
  };
  const onObserved = async (rows: ReadonlyArray<TAuthzedRelationship>) => {
    if (!ctx.ownsOrphanAccounting) return;
    const fresh = await tallySweepPage(ctx, seen, rows);
    credentialOrphans += fresh.length;
    if (credentialOrphans <= ctx.maxPrune) credentialRefs.push(...fresh);
  };
  await auditKnowledgeGraphCredentials({
    client: ctx.client,
    source,
    readSource: ctx.sourceReads.readKnowledgeGraphApiKeySource,
    auditMissing: ctx.mode === "dry_run",
    auditReceivingGraphs: ctx.ownsOrphanAccounting,
    onMissing,
    onObserved,
  });
  await auditKnowledgeGraphMcpCredentials({
    client: ctx.client,
    source,
    organizationId,
    readPage: ctx.sourceReads.readKnowledgeGraphMcpGrantIdPage,
    readSource: ctx.sourceReads.readKnowledgeGraphMcpSource,
    auditMissing: ctx.mode === "dry_run",
    onMissing,
    onObserved,
  });
  if (parentDecision.overBudget || state.orphaned - initialOrphans > ctx.maxPrune) {
    if (!parentDecision.overBudget) state.skipped++;
    return { overBudget: true, refs: [] };
  }
  return { overBudget: false, refs: [...parentDecision.refs, ...(ctx.isPruning ? credentialRefs : [])] };
};

export const processOrganization = async (ctx: TRunContext, organizationId: string): Promise<void> => {
  const { state } = ctx;
  state.scanned++;
  state.lastOrganizationId = organizationId;

  let source: TAuthzedOrganizationSource;
  try {
    source = await ctx.sourceReads.readOrganizationSource(organizationId);
  } catch (error) {
    recordFailure(state, organizationId, error);

    return;
  }

  state.invalid +=
    source.invalidWorkspaceTeamGrants.length +
    source.invalidApiKeyWorkspaceGrants.length +
    source.invalidFeedbackDirectoryAssignments.length;

  // Observed for two reasons with different owners: a narrow scope owns everything it finds, while a
  // full scope observes only to compute the direction the sweep cannot — records PostgreSQL holds that
  // SpiceDB is missing. An applying full scope skips it entirely, since its writes converge that
  // direction anyway and a read per resource to report what is about to be fixed is waste.
  let repairRefs: ReadonlyArray<TAuthzedSourceRef> = [];
  if (ctx.ownsOrphanAccounting || ctx.mode === "dry_run") {
    try {
      repairRefs = (await observeOrganization(ctx, organizationId, source)).refs;
    } catch (error) {
      // An abandoned observation must never be reported as a complete one: fewer relationships seen
      // means fewer orphans found, and a caller could otherwise read that as "nothing stale here".
      state.truncated = true;
      recordFailure(state, organizationId, error);

      return;
    }
  }

  if (ctx.mode === "dry_run") {
    return;
  }

  const failure = await reconcileTargets(
    ctx.apply,
    mergeTargets(
      {
        knowledgeGraphApiKeyIds: source.apiKeyIds,
        knowledgeGraphApiKeyPruneRefs: [],
        knowledgeGraphMcpPruneRefs: [],
        knowledgeGraphIds: source.knowledgeGraphIds,
        knowledgeGraphPruneIds: [],
        knowledgeGraphOrganizationPruneIds: [],
        knowledgeGraphOrganizationIds: source.knowledgeGraphOrganizationIds,
        apiKeyIds: source.apiKeyIds,
        apiKeyWorkspaceGrants: source.apiKeyWorkspaceGrants,
        brandKitIds: source.brandKitIds,
        dashboardIds: source.dashboardIds,
        dashboardPageIds: source.dashboardPageIds,
        feedbackDirectoryAssignmentObjectIds: [],
        feedbackDirectoryAssignments: source.feedbackDirectoryAssignments,
        feedbackDirectoryIds: source.feedbackDirectoryIds,
        mcpGrantIds: toMcpGrantIds(source.mcpGrantSelections),
        memberships: source.memberships,
        surveyIds: [],
        teamIds: source.teamIds,
        teamMemberships: source.teamMemberships,
        workspaceIds: source.workspaceIds,
        workspaceTeamGrants: source.workspaceTeamGrants,
      },
      toRepairTargets(repairRefs)
    )
  );

  if (failure) {
    recordProjectionFailure(state, organizationId, failure);

    return;
  }

  const mcpResult: { failure: TAuthzedProjectionResult | null } = { failure: null };
  try {
    await visitKnowledgeGraphMcpGrantPages(
      organizationId,
      ctx.sourceReads.readKnowledgeGraphMcpGrantIdPage,
      async (grantIds) => {
        mcpResult.failure = await runChunked(
          (targets: Readonly<{ grantIds: ReadonlyArray<string> }>) =>
            ctx.apply.reconcileKnowledgeGraphMcpGrants({ ...targets, sourceOrganizationId: organizationId }),
          { grantIds }
        );
        return mcpResult.failure === null || mcpResult.failure.status === "projected";
      }
    );
  } catch (error) {
    recordFailure(state, organizationId, error);
    return;
  }
  if (mcpResult.failure && mcpResult.failure.status !== "projected") {
    recordProjectionFailure(state, organizationId, mcpResult.failure);
    return;
  }

  // Counted here rather than at detection time so a failed reconcile cannot report relationships as
  // pruned that are still present.
  state.pruned += repairRefs.length;
  state.reconciled++;
};

/**
 * Process one page of organizations a bounded number at a time, then record them in ID order.
 *
 * Each organization tallies into its own state rather than the run's, so the capped report lists come
 * out in the same order however the calls interleave — otherwise which hundred failures a broken run
 * reports would depend on which round trips happened to finish first.
 */
const processOrganizationPage = async (
  ctx: TRunContext,
  organizationIds: ReadonlyArray<string>
): Promise<void> => {
  const units = await mapWithConcurrency(
    organizationIds,
    AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY,
    async (organizationId) => {
      const unit = createRunState();
      try {
        await processOrganization({ ...ctx, state: unit }, organizationId);
      } catch (error) {
        // `processOrganization` reports its own failures, so this only meets the unexpected — an injected
        // apply capability that rejects instead of returning `{ status: "failed" }`, say. Recorded rather
        // than rethrown: a rejection would abandon the page while its other workers kept writing, and the
        // run would end with no report and no resume cursor.
        recordFailure(unit, organizationId, error);
      }

      return unit;
    }
  );

  for (const unit of units) {
    mergeUnitState(ctx.state, unit);
  }
};

/** Walk every organization by keyset page. */
export const enumerateOrganizations = async (
  ctx: TRunContext,
  afterOrganizationId?: string
): Promise<void> => {
  let cursor = afterOrganizationId;

  for (;;) {
    let organizationIds: ReadonlyArray<string>;
    try {
      organizationIds = await ctx.sourceReads.readOrganizationIdPage({
        afterOrganizationId: cursor,
        limit: AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
      });
    } catch (error) {
      // Caught rather than propagated so the report survives. Letting this escape would replace the
      // whole result with a bare failure line, discarding `lastOrganizationId` — the only thing an
      // operator can resume a long sweep from.
      ctx.state.truncated = true;
      recordFailure(ctx.state, "", error);

      return;
    }

    if (organizationIds.length === 0) {
      return;
    }

    // Pages stay strictly sequential, because `lastOrganizationId` is the resume cursor: it may only
    // advance past an organization once that organization has finished. Merging a page only after every
    // unit on it is done keeps that true even though the units within it run concurrently.
    await processOrganizationPage(ctx, organizationIds);
    cursor = organizationIds.at(-1);
  }
};

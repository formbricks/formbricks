import "server-only";
import {
  type TAuthzedObservationSummary,
  type TAuthzedSourceRef,
  sourceRefKey,
  summarizeObservation,
} from "./backfill-diff";
import { type TAuthzedOrganizationSource } from "./backfill-source";
import { type TPruneDecision, type TRunContext, pushCapped, recordMismatchedParents } from "./backfill-state";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES, AUTHZED_MAX_TRACKED_ORPHAN_REFS } from "./constants";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import { readAllRelationships } from "./relationship-reads";
import { WORKSPACE_TEAM_OBJECT_TYPE, getWorkspaceTeamObjectId } from "./workspace-team-object";

/**
 * Read every relationship on each named resource.
 *
 * Bounded windows rather than one read at a time: an organization with many workspaces would
 * otherwise cost that many sequential round trips. The bound is the same one that caps parallel
 * relationship deletes, so this cannot outrun the connection budget the rest of the module assumes.
 *
 * Each filter resolves its own revision, which is fine: an observation is only ever used to name the
 * source record a relationship implies, and the reconciler re-reads PostgreSQL before acting on it.
 * Nothing here compares two resources against each other.
 */
export const observeResources = async (
  client: Pick<TAuthzedClient, "readRelationships">,
  filters: ReadonlyArray<Readonly<{ resourceId: string; resourceType: string }>>
): Promise<Readonly<{ relationships: ReadonlyArray<TAuthzedRelationship>; snapshot: string | null }>> => {
  const relationships: TAuthzedRelationship[] = [];
  let snapshot: string | null = null;

  for (let start = 0; start < filters.length; start += AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES) {
    const observations = await Promise.all(
      filters
        .slice(start, start + AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES)
        .map((filter) => readAllRelationships(client, filter))
    );

    for (const observation of observations) {
      relationships.push(...observation.relationships);
      snapshot = observation.snapshot?.token ?? snapshot;
    }
  }

  return { relationships, snapshot };
};

/** Read filters for the `workspace_team` objects of a source's grants (ADR-0117). */
export const workspaceTeamObservationFilters = (
  source: Pick<TAuthzedOrganizationSource, "workspaceTeamGrants">
): ReadonlyArray<Readonly<{ resourceId: string; resourceType: string }>> =>
  source.workspaceTeamGrants.map((grant) => ({
    resourceId: getWorkspaceTeamObjectId(grant),
    resourceType: WORKSPACE_TEAM_OBJECT_TYPE,
  }));

/** Read filters for a source's dashboards and pages (ADR-0060). */
export const dashboardObservationFilters = (
  source: Pick<TAuthzedOrganizationSource, "dashboardIds" | "dashboardPageIds">
): ReadonlyArray<Readonly<{ resourceId: string; resourceType: string }>> => [
  ...source.dashboardIds.map((dashboardId) => ({ resourceId: dashboardId, resourceType: "dashboard" })),
  ...source.dashboardPageIds.map((pageId) => ({ resourceId: pageId, resourceType: "dashboard_page" })),
];

/**
 * Observe the relationships on one organization's own resources.
 *
 * Bounded to resources PostgreSQL still knows about, because SpiceDB relationship filters have no
 * notion of "belongs to organization X" and Formbricks object IDs carry no organization prefix. A
 * resource whose row is already gone is therefore unreachable from its organization, which is why
 * single-organization repair reports `orphanScope: "known_resources"` and only a full sweep can claim
 * completeness.
 */
export const observeOrganizationResources = async (
  client: Pick<TAuthzedClient, "readRelationships">,
  organizationId: string,
  source: TAuthzedOrganizationSource
): Promise<Readonly<{ relationships: ReadonlyArray<TAuthzedRelationship>; snapshot: string | null }>> => {
  const filters = [
    ...source.knowledgeGraphIds.map((id) => ({
      resourceId: id,
      resourceType: "knowledge_graph",
      relation: "organization",
    })),
    ...source.knowledgeGraphOrganizationIds.map((id) => ({
      resourceId: id,
      resourceType: "knowledge_graph_organization",
      relation: "organization",
    })),
    { resourceId: organizationId, resourceType: "organization" },
    ...source.teamIds.map((teamId) => ({ resourceId: teamId, resourceType: "team" })),
    ...source.workspaceIds.map((workspaceId) => ({ resourceId: workspaceId, resourceType: "workspace" })),
    ...workspaceTeamObservationFilters(source),
    ...source.apiKeyIds.map((apiKeyId) => ({ resourceId: apiKeyId, resourceType: "api_key" })),
    ...source.feedbackDirectoryIds.map((feedbackDirectoryId) => ({
      resourceId: feedbackDirectoryId,
      resourceType: "feedback_directory",
    })),
    ...source.feedbackDirectoryAssignments.map(({ feedbackDirectoryId, workspaceId }) => ({
      resourceId: getFeedbackDirectoryAssignmentObjectId(feedbackDirectoryId, workspaceId),
      resourceType: "feedback_directory_assignment",
    })),
    ...dashboardObservationFilters(source),
    ...source.brandKitIds.map((brandKitId) => ({ resourceId: brandKitId, resourceType: "brand_kit" })),
  ];

  return observeResources(client, filters);
};

/**
 * Record the classification tallies an observation implies, and verify the organizations its resources
 * claim to belong to.
 *
 * Shared by all three observation paths — the two narrow scopes and each page of the sweep — because
 * this half is identical regardless of how the relationships were reached.
 */
export const recordObservationSummary = async (
  ctx: TRunContext,
  summary: TAuthzedObservationSummary
): Promise<void> => {
  ctx.state.ignored += summary.ignored;
  ctx.state.unmanagedCount += summary.unmanaged.length;
  pushCapped(ctx.state.unmanaged, summary.unmanaged);
  recordMismatchedParents(ctx.state, await ctx.sourceReads.findMismatchedParentEdges(summary.parentEdges));
};

/**
 * Record the orphans a narrow-scope observation found, and decide which of them may be pruned.
 *
 * A count over the budget prunes *nothing* for that unit: a large orphan count is a symptom — wrong
 * endpoint, wrong database, a restore in progress — not a big cleanup job, so the run degrades into a
 * loud report instead of a partly-destroyed graph.
 *
 * The sweep deliberately does not use this. It streams, so it has to deduplicate across pages before it
 * can count, and it decides the budget against the whole sweep rather than against one unit.
 */
export const recordScopedOrphans = async (
  ctx: TRunContext,
  summary: TAuthzedObservationSummary
): Promise<TPruneDecision> => {
  const missingRefs = await ctx.sourceReads.findMissingSourceRefs(summary.sourceRefs);
  ctx.state.orphaned += missingRefs.length;
  pushCapped(ctx.state.orphans, missingRefs);

  if (missingRefs.length > ctx.maxPrune) {
    ctx.state.skipped++;

    return { overBudget: true, refs: [] };
  }

  return { overBudget: false, refs: ctx.isPruning ? missingRefs : [] };
};

/**
 * Tally one page of the sweep, returning the orphans on it that no earlier page already reported.
 *
 * Deduplicated run-wide because each page is classified on its own, so one record can be implied by
 * relationships on two pages — across resource types (an API key is named by both
 * `api_key#organization` and `organization#api_key_reader`) and within one, since alternate relations
 * on the same resource come back grouped by relation rather than adjacently.
 */
export const tallySweepPage = async (
  ctx: TRunContext,
  seenOrphanRefs: Set<string>,
  relationships: ReadonlyArray<TAuthzedRelationship>
): Promise<ReadonlyArray<TAuthzedSourceRef>> => {
  const { state } = ctx;
  const summary = summarizeObservation(relationships);
  await recordObservationSummary(ctx, summary);

  const fresh: TAuthzedSourceRef[] = [];
  for (const ref of await ctx.sourceReads.findMissingSourceRefs(summary.sourceRefs)) {
    const key = sourceRefKey(ref);
    if (seenOrphanRefs.has(key)) {
      continue;
    }
    if (seenOrphanRefs.size >= AUTHZED_MAX_TRACKED_ORPHAN_REFS) {
      // Past the bound the count may double-count. Say so rather than let the total read as exact.
      state.truncated = true;
    } else {
      seenOrphanRefs.add(key);
    }

    fresh.push(ref);
  }

  state.orphaned += fresh.length;
  pushCapped(state.orphans, fresh);

  return fresh;
};

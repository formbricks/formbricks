import "server-only";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import type { TApiKeyProjectionTargets } from "./api-key";
import {
  SURVEY_SCOPED_RESOURCE_TYPES,
  type TAuthzedObservationSummary,
  type TAuthzedParentEdge,
  type TAuthzedPermissionMismatch,
  type TAuthzedSourceRef,
  findMismatchedPermissionRelations,
  findUnprojectedSourceRefs,
  getOrganizationScopedResourceTypes,
  sourceRefKey,
  summarizeObservation,
} from "./backfill-diff";
import { auditKnowledgeGraphCredentials } from "./backfill-graph-credentials";
import { auditKnowledgeGraphMcpCredentials, visitKnowledgeGraphMcpGrantPages } from "./backfill-graph-mcp";
import {
  type TAuthzedApiKeyWorkspaceTarget,
  type TAuthzedFeedbackDirectoryAssignmentTarget,
  type TAuthzedMcpGrantSelectionTarget,
  type TAuthzedMembershipTarget,
  type TAuthzedOrganizationSource,
  type TAuthzedSurveySource,
  type TAuthzedTeamMembershipTarget,
  type TAuthzedWorkspaceSource,
  type TAuthzedWorkspaceTeamTarget,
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
import type { TBrandKitProjectionTargets } from "./brand-kit";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import {
  AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY,
  AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
  AUTHZED_BACKFILL_SURVEY_PAGE_SIZE,
  AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES,
  AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN,
  AUTHZED_MAX_TRACKED_ORPHAN_REFS,
} from "./constants";
import type { TDashboardProjectionTargets } from "./dashboard";
import { AUTHZED_ERROR_CODES, AuthzedError } from "./errors";
import type { TFeedbackDirectoryProjectionTargets } from "./feedback-directory";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import type { TKnowledgeGraphProjectionTargets } from "./knowledge-graph";
import type { TKnowledgeGraphApiKeyRepairTargets } from "./knowledge-graph-api-key";
import type { TKnowledgeGraphCredentialRef } from "./knowledge-graph-credential-ref";
import type { TKnowledgeGraphMcpRepairTargets } from "./knowledge-graph-mcp";
import type { TKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";
import type { TKnowledgeGraphMcpIdPageReader } from "./knowledge-graph-mcp-source";
import type { TMcpGrantProjectionTargets } from "./mcp-grant";
import type { TOrganizationMembershipProjectionTargets } from "./organization-membership";
import type { TAuthzedProjectionResult } from "./projection";
import { runChunked } from "./projection-chunks";
import { forEachRelationshipPage, readAllRelationships } from "./relationship-reads";
import type { TTeamWorkspaceProjectionTargets } from "./team-workspace";

/**
 * Relationship backfill and repair, organized around the organization as the unit of work.
 *
 * **Command-line use only** — see the note on `./backfill-source`. This module performs no
 * authorization check, because it runs as an operator against the whole database.
 *
 * The organization is the unit of work because every authorization-relevant model reaches
 * `Organization` in one hop or two, so an organization's target set is closed and can be reconciled
 * without consulting any other. It also means backfill and single-organization repair are the same
 * code path with a different unit list, and that a partial run leaves complete graphs for the
 * organizations it finished rather than a fragment of every tenant's graph.
 *
 * Closed units are also what let a full sweep process several at once: no two organizations share a
 * resource, so their writes cannot collide. Each records into its own tallies, merged in ID order once
 * its page is done, so concurrency changes how long a run takes and not what it reports.
 *
 * This module cannot write. It reaches mutations only through an injected capability object, and it
 * imports neither `getAuthzedClient` nor any reconciler — so a dry run is inert by construction rather
 * than by remembering to check a flag.
 */

/** Mutation capability. Supplied by the CLI; a dry run supplies no-ops. */
export type TAuthzedBackfillApply = Readonly<{
  pruneKnowledgeGraphIdentities: (
    targets: TKnowledgeGraphProjectionTargets
  ) => Promise<TAuthzedProjectionResult>;
  reconcileKnowledgeGraphApiKeys: (
    targets: TKnowledgeGraphApiKeyRepairTargets
  ) => Promise<TAuthzedProjectionResult>;
  reconcileKnowledgeGraphMcpGrants: (
    targets: TKnowledgeGraphMcpRepairTargets
  ) => Promise<TAuthzedProjectionResult>;
  reconcileKnowledgeGraphs: (targets: TKnowledgeGraphProjectionTargets) => Promise<TAuthzedProjectionResult>;
  deleteFeedbackDirectoryAssignmentResources: (
    assignmentIds: ReadonlyArray<string>
  ) => Promise<TAuthzedProjectionResult>;
  reconcileApiKeys: (targets: TApiKeyProjectionTargets) => Promise<TAuthzedProjectionResult>;
  reconcileBrandKits: (targets: TBrandKitProjectionTargets) => Promise<TAuthzedProjectionResult>;
  reconcileDashboards: (targets: TDashboardProjectionTargets) => Promise<TAuthzedProjectionResult>;
  reconcileMemberships: (
    targets: TOrganizationMembershipProjectionTargets
  ) => Promise<TAuthzedProjectionResult>;
  reconcileFeedbackDirectories: (
    targets: TFeedbackDirectoryProjectionTargets
  ) => Promise<TAuthzedProjectionResult>;
  reconcileMcpGrants: (targets: TMcpGrantProjectionTargets) => Promise<TAuthzedProjectionResult>;
  reconcileSurveys: (surveyIds: ReadonlyArray<string>) => Promise<TAuthzedProjectionResult>;
  reconcileTeamWorkspace: (targets: TTeamWorkspaceProjectionTargets) => Promise<TAuthzedProjectionResult>;
}>;

/**
 * `survey` (ENG-3282) is its own scope rather than part of `all`: surveys outnumber grants by orders of
 * magnitude, and `all` is what the six-hourly audit runs, so folding them in would make that audit
 * proportional to the number of surveys.
 */
export type TAuthzedBackfillScope =
  | Readonly<{ afterOrganizationId?: string; kind: "all" }>
  | Readonly<{ kind: "organization"; organizationId: string }>
  | Readonly<{ afterSurveyId?: string; kind: "survey" }>
  | Readonly<{ kind: "workspace"; workspaceId: string }>;

export type TAuthzedBackfillRequest = Readonly<{
  maxPrune: number;
  mode: "apply" | "dry_run";
  /**
   * Whether relationships with no source record may be removed.
   *
   * Note that "no prune" does not mean "no deletes": converging a membership inherently deletes the
   * roles it does not hold. What pruning adds is permission to reconcile records observed *only* in
   * SpiceDB — the ones PostgreSQL has no row for at all.
   */
  prune: boolean;
  scope: TAuthzedBackfillScope;
}>;

/**
 * PostgreSQL reads the orchestrator needs.
 *
 * Injected rather than imported so the orchestrator can be driven against a real SpiceDB without a
 * database — which is how the compose smoke test exercises the observation, classification, and prune
 * paths end to end. Note these are reads only; the mutation capability stays separate, so injecting
 * them does not weaken the dry-run guarantee.
 */
export type TAuthzedBackfillSource = Readonly<{
  readKnowledgeGraphMcpGrantIdPage: TKnowledgeGraphMcpIdPageReader;
  readKnowledgeGraphMcpSource: (grantId: string) => Promise<ReadonlyArray<TAuthzedRelationship>>;
  readKnowledgeGraphApiKeySource: (apiKeyId: string) => Promise<ReadonlyArray<TAuthzedRelationship>>;
  findMismatchedParentEdges: (
    edges: ReadonlyArray<TAuthzedParentEdge>
  ) => Promise<ReadonlyArray<TAuthzedParentEdge>>;
  findMissingSourceRefs: (
    refs: ReadonlyArray<TAuthzedSourceRef>
  ) => Promise<ReadonlyArray<TAuthzedSourceRef>>;
  organizationExists: (organizationId: string) => Promise<boolean>;
  readOrganizationIdPage: (
    page: Readonly<{ afterOrganizationId?: string; limit?: number }>
  ) => Promise<ReadonlyArray<string>>;
  readOrganizationSource: (organizationId: string) => Promise<TAuthzedOrganizationSource>;
  readSurveyIdPage: (
    page: Readonly<{ afterSurveyId?: string; limit?: number }>
  ) => Promise<ReadonlyArray<string>>;
  readSurveySource: (surveyIds: ReadonlyArray<string>) => Promise<TAuthzedSurveySource>;
  readWorkspaceSource: (workspaceId: string) => Promise<TAuthzedWorkspaceSource>;
}>;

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

export type TAuthzedBackfillDependencies = Readonly<{
  apply: TAuthzedBackfillApply;
  /** Read-only slice of the facade. Deliberately not the whole client. */
  client: Pick<TAuthzedClient, "readRelationships">;
  source?: TAuthzedBackfillSource;
}>;

export type TAuthzedBackfillCounters = Readonly<{
  failed: number;
  /**
   * Relationships on a deliberately unprojected resource type — `response`.
   *
   * Expected to be 0, and structurally so: every read this tool issues filters to a managed type, so
   * there is no path by which an unprojected type is observed. The classification behind it is kept
   * anyway, because it is what guarantees that widening a filter later cannot make a survey relationship
   * look like an orphan and prune it. A non-zero value means a filter was widened without revisiting
   * that, which is worth seeing rather than silently absorbing.
   */
  ignored: number;
  invalid: number;
  /** Resources attached to an organization PostgreSQL says does not own them. Never pruned. */
  mismatchedParents: number;
  /** Existing source records whose exact projected role or grant relation differs from PostgreSQL. */
  mismatchedPermissions: number;
  /** Source records PostgreSQL holds that SpiceDB has no relationship for. */
  missing: number;
  orphaned: number;
  pruned: number;
  reconciled: number;
  scanned: number;
  skipped: number;
  /**
   * Relationships outside the vocabulary, counted rather than merely listed.
   *
   * The `unmanaged` list is capped for output size, so the count is what the status can be computed from.
   */
  unmanaged: number;
}>;

export type TAuthzedBackfillFailure = Readonly<{
  /**
   * How many attempts stood behind this failure.
   *
   * Carried because the commands run at `LOG_LEVEL=fatal` to keep stdout a single JSON line, so this
   * object is the operator's only diagnostic. Without it, "failed once" and "exhausted the retry
   * budget" — a blip versus an outage — are indistinguishable in the report.
   */
  attempts: number;
  code: string;
  organizationId: string;
  retryable: boolean;
}>;

export type TAuthzedBackfillResult = Readonly<{
  /**
   * A revision SpiceDB was at *after* this run finished writing, or `null`.
   *
   * Captured by one read issued once all work is done, so it genuinely post-dates the run's own writes
   * and can serve as an `at_least_as_fresh` floor for shadow evaluation. Taking it from the observation
   * reads instead would have pre-dated them, which is the opposite of a freshness floor.
   *
   * `null` for a dry run (nothing was written, so there is nothing to be fresh relative to), for an empty
   * store, and if the closing read fails — never a stale value dressed up as a fresh one.
   */
  completedAtSnapshot: string | null;
  counters: TAuthzedBackfillCounters;
  failures: ReadonlyArray<TAuthzedBackfillFailure>;
  lastOrganizationId: string | null;
  /** The `survey` scope's resume cursor: the last survey a page covered. `null` for other scopes. */
  lastSurveyId: string | null;
  /**
   * Parent edges PostgreSQL contradicts.
   *
   * Reported and never touched. A cross-tenant parent edge is a privilege escalation, but removing it
   * safely means deleting a relation the resource legitimately needs one of, so it is deliberately left
   * for a human — see the runbook.
   */
  mismatchedParents: ReadonlyArray<TAuthzedParentEdge>;
  /** Exact role/grant relation mismatches. Applying reconciliation repairs these deterministically. */
  mismatchedPermissions: ReadonlyArray<TAuthzedPermissionMismatch>;
  mode: "apply" | "dry_run";
  orphanScope: "all" | "known_resources";
  orphans: ReadonlyArray<TAuthzedSourceRef>;
  scope: TAuthzedBackfillScope["kind"];
  status: "drifted" | "failed" | "reconciled";
  /**
   * Set when the counters are not exact. Either way, re-run before concluding anything.
   *
   * Two causes, and they err in opposite directions, so neither "floor" nor "total" describes the
   * counts on its own:
   *
   * - **an observation was abandoned** mid-read, so fewer relationships were seen than exist and the
   *   counts are a floor. Fail-safe for pruning: fewer orphans found means fewer deleted.
   * - **the sweep's deduplication bound was exceeded**, so a record implied by two pages beyond that
   *   point is counted twice and the counts may over-report. Also safe, because a run with that many
   *   orphans is orders of magnitude past the prune cap and so deletes nothing.
   *
   * Deliberately narrow in one respect: it does *not* mean the `orphans` / `failures` /
   * `mismatchedParents` lists hit their reporting cap. Those stay capped at 100 entries with the
   * counters carrying the true totals, and conflating the two would make a merely-verbose run look like
   * an incomplete one — which matters, because this flag forces a non-clean status.
   */
  truncated: boolean;
  unmanaged: ReadonlyArray<Readonly<{ objectId: string; objectType: string; relation: string }>>;
}>;

/** Entries reported individually before the list is capped and only counters remain accurate. */
const MAX_REPORTED_ENTRIES = 100;

const toErrorCode = (error: unknown): Readonly<{ attempts: number; code: string; retryable: boolean }> =>
  error instanceof AuthzedError
    ? { attempts: error.attempts, code: error.code, retryable: error.retryable }
    : { attempts: 1, code: "authzed_internal", retryable: false };

/** Bounded target lists, with credential deletions kept separate from source restoration. */
type TReconcileTargets = Readonly<{
  knowledgeGraphApiKeyIds: ReadonlyArray<string>;
  knowledgeGraphApiKeyPruneRefs: ReadonlyArray<TKnowledgeGraphCredentialRef>;
  knowledgeGraphMcpPruneRefs: ReadonlyArray<TKnowledgeGraphMcpRef>;
  knowledgeGraphIds: ReadonlyArray<string>;
  knowledgeGraphPruneIds: ReadonlyArray<string>;
  knowledgeGraphOrganizationPruneIds: ReadonlyArray<string>;
  knowledgeGraphOrganizationIds: ReadonlyArray<string>;
  apiKeyIds: ReadonlyArray<string>;
  apiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  brandKitIds: ReadonlyArray<string>;
  dashboardIds: ReadonlyArray<string>;
  dashboardPageIds: ReadonlyArray<string>;
  feedbackDirectoryAssignmentObjectIds: ReadonlyArray<string>;
  feedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  feedbackDirectoryIds: ReadonlyArray<string>;
  mcpGrantIds: ReadonlyArray<string>;
  memberships: ReadonlyArray<TAuthzedMembershipTarget>;
  surveyIds: ReadonlyArray<string>;
  teamIds: ReadonlyArray<string>;
  teamMemberships: ReadonlyArray<TAuthzedTeamMembershipTarget>;
  workspaceIds: ReadonlyArray<string>;
  workspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
}>;

const NO_TARGETS: TReconcileTargets = {
  knowledgeGraphApiKeyIds: [],
  knowledgeGraphApiKeyPruneRefs: [],
  knowledgeGraphMcpPruneRefs: [],
  knowledgeGraphIds: [],
  knowledgeGraphPruneIds: [],
  knowledgeGraphOrganizationPruneIds: [],
  knowledgeGraphOrganizationIds: [],
  apiKeyIds: [],
  apiKeyWorkspaceGrants: [],
  brandKitIds: [],
  dashboardIds: [],
  dashboardPageIds: [],
  feedbackDirectoryAssignmentObjectIds: [],
  feedbackDirectoryAssignments: [],
  feedbackDirectoryIds: [],
  mcpGrantIds: [],
  memberships: [],
  surveyIds: [],
  teamIds: [],
  teamMemberships: [],
  workspaceIds: [],
  workspaceTeamGrants: [],
};

/**
 * Turn missing source records into reconciler targets.
 *
 * A record PostgreSQL does not hold becomes a *target*, never a delete instruction. The reconciler
 * re-reads PostgreSQL and decides, so a record recreated between the observation and the reconcile is
 * written rather than deleted — the race resolves toward granting access, not revoking it. That
 * indirection is the core reason repair is safe.
 */
const toRepairTargets = (refs: ReadonlyArray<TAuthzedSourceRef>): TReconcileTargets => {
  const knowledgeGraphApiKeyIds: string[] = [];
  const knowledgeGraphApiKeyPruneRefs: TKnowledgeGraphCredentialRef[] = [];
  const knowledgeGraphMcpPruneRefs: TKnowledgeGraphMcpRef[] = [];
  const knowledgeGraphIds: string[] = [];
  const knowledgeGraphPruneIds: string[] = [];
  const knowledgeGraphOrganizationPruneIds: string[] = [];
  const knowledgeGraphOrganizationIds: string[] = [];
  const apiKeyIds: string[] = [];
  const apiKeyWorkspaceGrants: TAuthzedApiKeyWorkspaceTarget[] = [];
  const brandKitIds: string[] = [];
  const dashboardIds: string[] = [];
  const dashboardPageIds: string[] = [];
  const feedbackDirectoryAssignmentObjectIds: string[] = [];
  const feedbackDirectoryAssignments: TAuthzedFeedbackDirectoryAssignmentTarget[] = [];
  const feedbackDirectoryIds: string[] = [];
  const mcpGrantIds: string[] = [];
  const memberships: TAuthzedMembershipTarget[] = [];
  const surveyIds: string[] = [];
  const teamIds: string[] = [];
  const teamMemberships: TAuthzedTeamMembershipTarget[] = [];
  const workspaceIds: string[] = [];
  const workspaceTeamGrants: TAuthzedWorkspaceTeamTarget[] = [];

  for (const ref of refs) {
    switch (ref.kind) {
      case "knowledgeGraphMcpGrant":
      case "knowledgeGraphMcpOrganization":
        knowledgeGraphMcpPruneRefs.push(ref);
        break;
      case "knowledgeGraphApiKeyGrant":
      case "knowledgeGraphApiKeyOrganization":
        knowledgeGraphApiKeyPruneRefs.push(ref);
        break;
      case "knowledgeGraph":
        knowledgeGraphPruneIds.push(ref.graphId);
        break;
      case "knowledgeGraphOrganization":
        knowledgeGraphOrganizationPruneIds.push(ref.organizationId);
        break;
      case "apiKey":
        apiKeyIds.push(ref.apiKeyId);
        break;
      case "apiKeyWorkspaceGrant":
        apiKeyWorkspaceGrants.push({ apiKeyId: ref.apiKeyId, workspaceId: ref.workspaceId });
        break;
      case "brandKit":
        brandKitIds.push(ref.brandKitId);
        break;
      case "dashboard":
        dashboardIds.push(ref.dashboardId);
        break;
      case "dashboardPage":
        dashboardPageIds.push(ref.pageId);
        break;
      case "feedbackDirectory":
        feedbackDirectoryIds.push(ref.feedbackDirectoryId);
        break;
      case "feedbackDirectoryAssignment":
        if (ref.feedbackDirectoryId !== undefined && ref.workspaceId !== undefined) {
          feedbackDirectoryAssignments.push({
            feedbackDirectoryId: ref.feedbackDirectoryId,
            workspaceId: ref.workspaceId,
          });
        } else {
          feedbackDirectoryAssignmentObjectIds.push(ref.assignmentId);
        }
        break;
      case "mcpGrantSelection":
        mcpGrantIds.push(ref.grantId);
        break;
      case "membership":
        memberships.push({ organizationId: ref.organizationId, userId: ref.userId });
        break;
      case "survey":
        surveyIds.push(ref.surveyId);
        break;
      case "team":
        teamIds.push(ref.teamId);
        break;
      case "teamMembership":
        teamMemberships.push({ teamId: ref.teamId, userId: ref.userId });
        break;
      case "workspace":
        workspaceIds.push(ref.workspaceId);
        break;
      case "workspaceTeamGrant":
        workspaceTeamGrants.push({ teamId: ref.teamId, workspaceId: ref.workspaceId });
        break;
    }
  }

  return {
    knowledgeGraphApiKeyIds,
    knowledgeGraphApiKeyPruneRefs,
    knowledgeGraphMcpPruneRefs,
    knowledgeGraphIds,
    knowledgeGraphPruneIds,
    knowledgeGraphOrganizationPruneIds,
    knowledgeGraphOrganizationIds,
    apiKeyIds,
    apiKeyWorkspaceGrants,
    brandKitIds,
    dashboardIds,
    dashboardPageIds,
    feedbackDirectoryAssignmentObjectIds,
    feedbackDirectoryAssignments,
    feedbackDirectoryIds,
    mcpGrantIds,
    memberships,
    surveyIds,
    teamIds,
    teamMemberships,
    workspaceIds,
    workspaceTeamGrants,
  };
};

const toMcpGrantSelectionRefs = (
  selections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>
): ReadonlyArray<TAuthzedSourceRef> =>
  selections.map(
    ({ grantId, resourceId, resourceType }): TAuthzedSourceRef => ({
      grantId,
      kind: "mcpGrantSelection",
      resourceId,
      resourceType,
    })
  );

const toMcpGrantIds = (selections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>): ReadonlyArray<string> => [
  ...new Set(selections.map(({ grantId }) => grantId)),
];

/** A source's dashboards and pages (ADR-0060), in the vocabulary an observation produces. */
const toDashboardSourceRefs = (
  source: Pick<TAuthzedOrganizationSource, "dashboardIds" | "dashboardPageIds">
): ReadonlyArray<TAuthzedSourceRef> => [
  ...source.dashboardIds.map((dashboardId): TAuthzedSourceRef => ({ dashboardId, kind: "dashboard" })),
  ...source.dashboardPageIds.map((pageId): TAuthzedSourceRef => ({ kind: "dashboardPage", pageId })),
];

/**
 * The source records an organization holds, in the same vocabulary an observation produces.
 *
 * Lets the two sides be compared with a set difference, which is what makes a dry run able to report the
 * PostgreSQL-to-SpiceDB direction at all.
 */
const expectedFeedbackDirectoryAssignmentIds = (
  expectedRelationships: ReadonlyArray<TAuthzedRelationship>
): ReadonlySet<string> =>
  new Set(
    expectedRelationships
      .filter(
        ({ relation, resource, subject }) =>
          relation === "assignment" &&
          resource.objectType === "feedback_directory" &&
          subject.objectType === "feedback_directory_assignment"
      )
      .map(({ subject }) => subject.objectId)
  );

const toSourceRefs = (source: TAuthzedOrganizationSource): ReadonlyArray<TAuthzedSourceRef> => {
  const activeAssignmentIds = expectedFeedbackDirectoryAssignmentIds(source.expectedRelationships);
  const activeGraphIds = new Set(
    source.expectedRelationships
      .filter(
        ({ resource, relation }) => resource.objectType === "knowledge_graph" && relation === "organization"
      )
      .map(({ resource }) => resource.objectId)
  );

  return [
    ...source.knowledgeGraphIds
      .filter((id) => activeGraphIds.has(id))
      .map((graphId): TAuthzedSourceRef => ({ graphId, kind: "knowledgeGraph" })),
    ...source.knowledgeGraphOrganizationIds.map(
      (organizationId): TAuthzedSourceRef => ({ kind: "knowledgeGraphOrganization", organizationId })
    ),
    ...source.memberships.map(
      ({ organizationId, userId }): TAuthzedSourceRef => ({ kind: "membership", organizationId, userId })
    ),
    ...source.teamIds.map((teamId): TAuthzedSourceRef => ({ kind: "team", teamId })),
    ...source.teamMemberships.map(
      ({ teamId, userId }): TAuthzedSourceRef => ({ kind: "teamMembership", teamId, userId })
    ),
    ...source.workspaceIds.map((workspaceId): TAuthzedSourceRef => ({ kind: "workspace", workspaceId })),
    ...source.workspaceTeamGrants.map(
      ({ teamId, workspaceId }): TAuthzedSourceRef => ({ kind: "workspaceTeamGrant", teamId, workspaceId })
    ),
    ...source.apiKeyIds.map((apiKeyId): TAuthzedSourceRef => ({ apiKeyId, kind: "apiKey" })),
    ...source.apiKeyWorkspaceGrants.map(
      ({ apiKeyId, workspaceId }): TAuthzedSourceRef => ({
        apiKeyId,
        kind: "apiKeyWorkspaceGrant",
        workspaceId,
      })
    ),
    ...source.feedbackDirectoryIds.map(
      (feedbackDirectoryId): TAuthzedSourceRef => ({ feedbackDirectoryId, kind: "feedbackDirectory" })
    ),
    ...source.feedbackDirectoryAssignments.flatMap(
      ({ feedbackDirectoryId, workspaceId }): ReadonlyArray<TAuthzedSourceRef> => {
        const assignmentId = getFeedbackDirectoryAssignmentObjectId(feedbackDirectoryId, workspaceId);
        return activeAssignmentIds.has(assignmentId)
          ? [
              {
                assignmentId,
                feedbackDirectoryId,
                kind: "feedbackDirectoryAssignment",
                workspaceId,
              },
            ]
          : [];
      }
    ),
    ...toMcpGrantSelectionRefs(source.mcpGrantSelections),
    ...toDashboardSourceRefs(source),
    ...source.brandKitIds.map((brandKitId): TAuthzedSourceRef => ({ brandKitId, kind: "brandKit" })),
  ];
};

const mergeTargets = (left: TReconcileTargets, right: TReconcileTargets): TReconcileTargets => ({
  knowledgeGraphMcpPruneRefs: [...left.knowledgeGraphMcpPruneRefs, ...right.knowledgeGraphMcpPruneRefs],
  knowledgeGraphApiKeyIds: [...left.knowledgeGraphApiKeyIds, ...right.knowledgeGraphApiKeyIds],
  knowledgeGraphApiKeyPruneRefs: [
    ...left.knowledgeGraphApiKeyPruneRefs,
    ...right.knowledgeGraphApiKeyPruneRefs,
  ],
  knowledgeGraphIds: [...left.knowledgeGraphIds, ...right.knowledgeGraphIds],
  knowledgeGraphPruneIds: [...left.knowledgeGraphPruneIds, ...right.knowledgeGraphPruneIds],
  knowledgeGraphOrganizationPruneIds: [
    ...left.knowledgeGraphOrganizationPruneIds,
    ...right.knowledgeGraphOrganizationPruneIds,
  ],
  knowledgeGraphOrganizationIds: [
    ...left.knowledgeGraphOrganizationIds,
    ...right.knowledgeGraphOrganizationIds,
  ],
  apiKeyIds: [...left.apiKeyIds, ...right.apiKeyIds],
  apiKeyWorkspaceGrants: [...left.apiKeyWorkspaceGrants, ...right.apiKeyWorkspaceGrants],
  brandKitIds: [...left.brandKitIds, ...right.brandKitIds],
  dashboardIds: [...left.dashboardIds, ...right.dashboardIds],
  dashboardPageIds: [...left.dashboardPageIds, ...right.dashboardPageIds],
  feedbackDirectoryAssignmentObjectIds: [
    ...left.feedbackDirectoryAssignmentObjectIds,
    ...right.feedbackDirectoryAssignmentObjectIds,
  ],
  feedbackDirectoryAssignments: [...left.feedbackDirectoryAssignments, ...right.feedbackDirectoryAssignments],
  feedbackDirectoryIds: [...left.feedbackDirectoryIds, ...right.feedbackDirectoryIds],
  mcpGrantIds: [...left.mcpGrantIds, ...right.mcpGrantIds],
  memberships: [...left.memberships, ...right.memberships],
  surveyIds: [...left.surveyIds, ...right.surveyIds],
  teamIds: [...left.teamIds, ...right.teamIds],
  teamMemberships: [...left.teamMemberships, ...right.teamMemberships],
  workspaceIds: [...left.workspaceIds, ...right.workspaceIds],
  workspaceTeamGrants: [...left.workspaceTeamGrants, ...right.workspaceTeamGrants],
});

/**
 * Reconcile every target list, reporting the first reconciler that did not project.
 *
 * Target lists are chunked together; each reconciler owns its source snapshot and locking strategy.
 *
 * `runBestEffortProjection` never throws; a reconciler hands back `{ status: "failed" }` instead. That
 * is what gives per-unit isolation for free, since one organization's AuthZed outage cannot abort the
 * sweep. `"disabled"` counts as a failure rather than a success — otherwise a run against an instance
 * with AuthZed switched off would report every organization as reconciled.
 */
const reconcileTargets = async (
  apply: TAuthzedBackfillApply,
  targets: TReconcileTargets
): Promise<TAuthzedProjectionResult | undefined> => {
  // Stops at the first reconciler that does not project. Continuing would spend two more three-attempt
  // retry budgets against an instance already known to be unreachable, and the unit is failed either way.
  const steps = [
    () =>
      runChunked(
        (page: Readonly<{ pruneRefs: ReadonlyArray<TKnowledgeGraphMcpRef> }>) =>
          apply.reconcileKnowledgeGraphMcpGrants(page),
        { pruneRefs: targets.knowledgeGraphMcpPruneRefs }
      ),
    () =>
      runChunked(apply.reconcileKnowledgeGraphApiKeys, {
        apiKeyIds: targets.knowledgeGraphApiKeyIds,
        pruneRefs: targets.knowledgeGraphApiKeyPruneRefs,
      }),
    () =>
      runChunked(apply.reconcileKnowledgeGraphs, {
        graphIds: targets.knowledgeGraphIds,
        organizationIds: targets.knowledgeGraphOrganizationIds,
      }),
    () =>
      runChunked(apply.pruneKnowledgeGraphIdentities, {
        graphIds: targets.knowledgeGraphPruneIds,
        organizationIds: targets.knowledgeGraphOrganizationPruneIds,
      }),
    () => runChunked(apply.reconcileMemberships, { memberships: targets.memberships }),
    () =>
      runChunked(apply.reconcileTeamWorkspace, {
        teamIds: targets.teamIds,
        teamMemberships: targets.teamMemberships,
        workspaceIds: targets.workspaceIds,
        workspaceTeamGrants: targets.workspaceTeamGrants,
      }),
    () =>
      runChunked(apply.reconcileApiKeys, {
        apiKeyIds: targets.apiKeyIds,
        apiKeyWorkspaceGrants: targets.apiKeyWorkspaceGrants,
      }),
    () =>
      runChunked(apply.reconcileFeedbackDirectories, {
        assignments: targets.feedbackDirectoryAssignments,
        feedbackDirectoryIds: targets.feedbackDirectoryIds,
      }),
    () =>
      runChunked(
        ({ assignmentIds }: Readonly<{ assignmentIds: ReadonlyArray<string> }>) =>
          apply.deleteFeedbackDirectoryAssignmentResources(assignmentIds),
        { assignmentIds: targets.feedbackDirectoryAssignmentObjectIds }
      ),
    () =>
      runChunked(
        ({ surveyIds }: Readonly<{ surveyIds: ReadonlyArray<string> }>) => apply.reconcileSurveys(surveyIds),
        { surveyIds: targets.surveyIds }
      ),
    () => runChunked(apply.reconcileMcpGrants, { grantIds: [...new Set(targets.mcpGrantIds)] }),
    // After the team reconciler, like the outbox: a dashboard's `selected_by_team` edges read the team
    // grants that step just converged.
    () =>
      runChunked(apply.reconcileDashboards, {
        dashboardIds: targets.dashboardIds,
        pageIds: targets.dashboardPageIds,
      }),
    () => runChunked(apply.reconcileBrandKits, { brandKitIds: targets.brandKitIds }),
  ];

  for (const step of steps) {
    const outcome = await step();
    if (outcome !== null && outcome.status !== "projected") {
      return outcome;
    }
  }

  return undefined;
};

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
const observeResources = async (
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

/** Read filters for a source's dashboards and pages (ADR-0060). */
const dashboardObservationFilters = (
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
const observeOrganizationResources = async (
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

const createRunState = (): TRunState => ({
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
type TRunContext = Readonly<{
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
const pushCapped = <T>(list: T[], items: ReadonlyArray<T>): void => {
  list.push(...items.slice(0, Math.max(0, MAX_REPORTED_ENTRIES - list.length)));
};

const recordFailure = (state: TRunState, organizationId: string, error: unknown): void => {
  state.failed++;
  pushCapped(state.failures, [{ organizationId, ...toErrorCode(error) }]);
};

const recordProjectionFailure = (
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

const recordMismatchedParents = (state: TRunState, edges: ReadonlyArray<TAuthzedParentEdge>): void => {
  state.mismatchedParentCount += edges.length;
  pushCapped(state.mismatchedParents, edges);
};

const recordMismatchedPermissions = (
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
const mergeUnitState = (run: TRunState, unit: TRunState): void => {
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
type TPruneDecision = Readonly<{
  overBudget: boolean;
  refs: ReadonlyArray<TAuthzedSourceRef>;
}>;

/**
 * Record the classification tallies an observation implies, and verify the organizations its resources
 * claim to belong to.
 *
 * Shared by all three observation paths — the two narrow scopes and each page of the sweep — because
 * this half is identical regardless of how the relationships were reached.
 */
const recordObservationSummary = async (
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
const recordScopedOrphans = async (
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

const processOrganization = async (ctx: TRunContext, organizationId: string): Promise<void> => {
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
 * Tally one page of the sweep, returning the orphans on it that no earlier page already reported.
 *
 * Deduplicated run-wide because each page is classified on its own, so one record can be implied by
 * relationships on two pages — across resource types (an API key is named by both
 * `api_key#organization` and `organization#api_key_reader`) and within one, since alternate relations
 * on the same resource come back grouped by relation rather than adjacently.
 */
const tallySweepPage = async (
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
const sweepGlobalOrphans = async (ctx: TRunContext, resourceTypes: ReadonlyArray<string>): Promise<void> => {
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

/** The source records a workspace's own relationships should cover, when its row still exists. */
const toWorkspaceSourceRefs = (
  source: TAuthzedWorkspaceSource,
  workspaceId: string
): ReadonlyArray<TAuthzedSourceRef> => {
  if (!source.workspaceExists) {
    return [];
  }

  const activeAssignmentIds = expectedFeedbackDirectoryAssignmentIds(source.expectedRelationships);
  return [
    ...source.workspaceTeamGrants.map(
      ({ teamId, workspaceId: grantWorkspaceId }): TAuthzedSourceRef => ({
        kind: "workspaceTeamGrant",
        teamId,
        workspaceId: grantWorkspaceId,
      })
    ),
    ...source.apiKeyWorkspaceGrants.map(
      ({ apiKeyId, workspaceId: grantWorkspaceId }): TAuthzedSourceRef => ({
        apiKeyId,
        kind: "apiKeyWorkspaceGrant",
        workspaceId: grantWorkspaceId,
      })
    ),
    ...source.feedbackDirectoryAssignments.flatMap(
      ({ feedbackDirectoryId, workspaceId: assignmentWorkspaceId }): ReadonlyArray<TAuthzedSourceRef> => {
        const assignmentId = getFeedbackDirectoryAssignmentObjectId(
          feedbackDirectoryId,
          assignmentWorkspaceId
        );
        return activeAssignmentIds.has(assignmentId)
          ? [
              {
                assignmentId,
                feedbackDirectoryId,
                kind: "feedbackDirectoryAssignment",
                workspaceId: assignmentWorkspaceId,
              },
            ]
          : [];
      }
    ),
    ...source.surveyIds.map((surveyId): TAuthzedSourceRef => ({ kind: "survey", surveyId })),
    ...toMcpGrantSelectionRefs(source.mcpGrantSelections),
    ...toDashboardSourceRefs(source),
    { kind: "workspace", workspaceId },
  ];
};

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
  // so do its dashboards and their pages.
  const windowed = await observeResources(ctx.client, [
    ...source.surveyIds.map((surveyId) => ({ resourceId: surveyId, resourceType: "survey" })),
    ...dashboardObservationFilters(source),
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
const processWorkspace = async (ctx: TRunContext, workspaceId: string): Promise<void> => {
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
const enumerateOrganizations = async (ctx: TRunContext, afterOrganizationId?: string): Promise<void> => {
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

/**
 * One page of the `survey` scope: observe each survey's relationships, then converge them.
 *
 * Orphans — relationships on surveys whose row is gone — are not reachable from a page of existing
 * rows; the scope's own sweep finds those, exactly as the full sweep does for organizations.
 */
const processSurveyPage = async (ctx: TRunContext, surveyIds: ReadonlyArray<string>): Promise<void> => {
  const { state } = ctx;
  state.scanned += surveyIds.length;

  let source: TAuthzedSurveySource;
  try {
    source = await ctx.sourceReads.readSurveySource(surveyIds);
  } catch (error) {
    recordFailure(state, "", error);

    return;
  }

  if (ctx.mode === "dry_run") {
    try {
      const observation = await observeResources(
        ctx.client,
        source.surveyIds.map((surveyId) => ({ resourceId: surveyId, resourceType: "survey" }))
      );
      const summary = summarizeObservation(observation.relationships);
      state.missingCount += findUnprojectedSourceRefs(
        source.surveyIds.map((surveyId): TAuthzedSourceRef => ({ kind: "survey", surveyId })),
        summary.sourceRefs
      ).length;
      recordMismatchedPermissions(
        state,
        findMismatchedPermissionRelations(source.expectedRelationships, summary.managedRelationships)
      );
    } catch (error) {
      state.truncated = true;
      recordFailure(state, "", error);
    }

    return;
  }

  const failure = await reconcileTargets(ctx.apply, { ...NO_TARGETS, surveyIds: source.surveyIds });
  if (failure) {
    recordProjectionFailure(state, "", failure);

    return;
  }

  state.reconciled += source.surveyIds.length;
};

/** Walk every survey by keyset page, then sweep survey relationships for rows that are gone. */
const runSurveyScope = async (ctx: TRunContext, afterSurveyId?: string): Promise<void> => {
  let cursor = afterSurveyId;

  for (;;) {
    let surveyIds: ReadonlyArray<string>;
    try {
      surveyIds = await ctx.sourceReads.readSurveyIdPage({
        afterSurveyId: cursor,
        limit: AUTHZED_BACKFILL_SURVEY_PAGE_SIZE,
      });
    } catch (error) {
      ctx.state.truncated = true;
      recordFailure(ctx.state, "", error);
      break;
    }

    if (surveyIds.length === 0) break;

    // Keyset pagination: the next page starts after this one, and pages are bounded on purpose.
    await processSurveyPage(ctx, surveyIds); // NOSONAR
    cursor = surveyIds.at(-1);
    ctx.state.lastSurveyId = cursor ?? ctx.state.lastSurveyId;
  }

  try {
    await sweepGlobalOrphans(ctx, SURVEY_SCOPED_RESOURCE_TYPES);
  } catch (error) {
    ctx.state.truncated = true;
    recordFailure(ctx.state, "", error);
  }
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
const toRunStatus = (state: TRunState): TAuthzedBackfillResult["status"] => {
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

import "server-only";
import type { TApiKeyProjectionTargets } from "./api-key";
import {
  type TAuthzedParentEdge,
  type TAuthzedPermissionMismatch,
  type TAuthzedSourceRef,
} from "./backfill-diff";
import {
  type TAuthzedOrganizationSource,
  type TAuthzedSurveySource,
  type TAuthzedWorkspaceSource,
} from "./backfill-source";
import type { TBrandKitProjectionTargets } from "./brand-kit";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import type { TDashboardProjectionTargets } from "./dashboard";
import type { TFeedbackDirectoryProjectionTargets } from "./feedback-directory";
import type { TKnowledgeGraphProjectionTargets } from "./knowledge-graph";
import type { TKnowledgeGraphApiKeyRepairTargets } from "./knowledge-graph-api-key";
import type { TKnowledgeGraphMcpRepairTargets } from "./knowledge-graph-mcp";
import type { TKnowledgeGraphMcpIdPageReader } from "./knowledge-graph-mcp-source";
import type { TMcpGrantProjectionTargets } from "./mcp-grant";
import type { TOrganizationMembershipProjectionTargets } from "./organization-membership";
import type { TAuthzedProjectionResult } from "./projection";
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

import "server-only";
import type { TAuthzedRelationship } from "./client";
import { WORKSPACE_API_KEY_RELATIONS, WORKSPACE_TEAM_RELATIONS } from "./relationship-map";

/**
 * PostgreSQL enumeration for relationship backfill and repair.
 *
 * **Command-line use only. No route, server action, background job, or request-path module may import
 * this file or anything that consumes it.** These reads are deliberately not tenant-scoped — sweeping
 * every organization is the entire point — and the tooling built on them performs no authorization
 * check of its own, because it runs as an operator with the AuthZed system credential. Reachable from
 * an HTTP surface it would let a caller rewrite any tenant's permission graph by ID.
 *
 * This is the only file in the backfill that touches `prisma` (with `./dashboard-source`, whose
 * dashboard reads it shares with the projector), which keeps "what does the tooling read from the
 * database?" a short audit. Every query names its columns explicitly and reads only
 * identifiers, roles, permissions, and API-key organization access — never plaintext keys, key hashes,
 * lookup hashes, creator metadata, or usage timestamps.
 *
 * **Errors are never caught here.** Absence is what marks a relationship stale, so a failed query must
 * not be mistaken for "no source row": that would classify live access as orphaned and, under pruning,
 * revoke it at scale. A failure propagates, the unit is reported failed, and the run continues.
 */

export type TAuthzedMembershipTarget = Readonly<{ organizationId: string; userId: string }>;

export type TAuthzedTeamMembershipTarget = Readonly<{ teamId: string; userId: string }>;

export type TAuthzedWorkspaceTeamTarget = Readonly<{ teamId: string; workspaceId: string }>;

export type TAuthzedApiKeyWorkspaceTarget = Readonly<{ apiKeyId: string; workspaceId: string }>;

/** One selection of an MCP grant (ENG-7153): the organization or workspace it names. */
export type TAuthzedMcpGrantSelectionTarget = Readonly<{
  grantId: string;
  resourceId: string;
  resourceType: "organization" | "workspace";
}>;

export type TAuthzedFeedbackDirectoryAssignmentTarget = Readonly<{
  feedbackDirectoryId: string;
  workspaceId: string;
}>;

/**
 * Every authorization-relevant record owned by one organization.
 *
 * The organization is a closed unit: each of these models reaches `Organization` in one hop or two, so
 * a complete set of targets for one organization can be enumerated without consulting any other.
 */
export type TAuthzedOrganizationSource = Readonly<{
  knowledgeGraphIds: ReadonlyArray<string>;
  knowledgeGraphOrganizationIds: ReadonlyArray<string>;
  apiKeyIds: ReadonlyArray<string>;
  apiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  /** The organization's brand kits (ADR-0068), observed and reconciled with it. */
  brandKitIds: ReadonlyArray<string>;
  /** The dashboards of the organization's workspaces (ADR-0060), observed and reconciled with it. */
  dashboardIds: ReadonlyArray<string>;
  /** The pages of those dashboards. */
  dashboardPageIds: ReadonlyArray<string>;
  /** Exact managed relationship set derived from the same maps as the projectors. */
  expectedRelationships: ReadonlyArray<TAuthzedRelationship>;
  /** All valid pairs to observe/reconcile; archived pairs are targets but contribute no expected edges. */
  feedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  feedbackDirectoryIds: ReadonlyArray<string>;
  /**
   * API-key workspace grants whose key and workspace belong to different organizations.
   *
   * Same treatment as `invalidWorkspaceTeamGrants`: reported, never projected, never pruned.
   */
  invalidApiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  invalidFeedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  /**
   * Workspace-team grants whose team and workspace belong to different organizations.
   *
   * Formbricks never creates one, and it would break the closed-unit invariant, so these are reported
   * and then left strictly alone — neither projected nor pruned.
   */
  invalidWorkspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
  /** MCP grant selections of this organization and of its workspaces, for grants in the matching mode. */
  mcpGrantSelections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>;
  memberships: ReadonlyArray<TAuthzedMembershipTarget>;
  teamIds: ReadonlyArray<string>;
  teamMemberships: ReadonlyArray<TAuthzedTeamMembershipTarget>;
  workspaceIds: ReadonlyArray<string>;
  workspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
}>;

/** The grants attached to one workspace, for the narrower workspace repair scope. */
export type TAuthzedWorkspaceSource = Readonly<{
  apiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  /** The workspace's dashboards (ADR-0060), observed and reconciled with it. */
  dashboardIds: ReadonlyArray<string>;
  /** The pages of those dashboards. */
  dashboardPageIds: ReadonlyArray<string>;
  /** Exact managed relationship set for this workspace and its valid grants. */
  expectedRelationships: ReadonlyArray<TAuthzedRelationship>;
  /** All valid pairs to observe/reconcile; archived pairs are targets but contribute no expected edges. */
  feedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  /**
   * Grants whose principal belongs to a different organization than the workspace.
   *
   * The join tables carry independent foreign keys and no same-organization constraint, so a
   * cross-tenant row is representable. The organization scope already partitions these out; this scope
   * has to as well, or `--workspace-id` would *write* a cross-tenant grant that `--organization-id`
   * refuses to write. Reported, never projected, never pruned.
   */
  invalidApiKeyWorkspaceGrants: ReadonlyArray<TAuthzedApiKeyWorkspaceTarget>;
  invalidFeedbackDirectoryAssignments: ReadonlyArray<TAuthzedFeedbackDirectoryAssignmentTarget>;
  invalidWorkspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
  /** The MCP grants with Only selected workspaces that select this workspace. */
  mcpGrantSelections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>;
  /**
   * The owning organization, or `null` when the workspace has no row.
   *
   * Read so a failure in this scope can be attributed to a tenant. Without it every workspace-scoped
   * failure reports the empty string, which is also the sweep's marker for a genuinely unattributable
   * orphan — leaving the two indistinguishable in the output.
   */
  organizationId: string | null;
  /** The workspace's surveys (ENG-3282), observed and reconciled with it. */
  surveyIds: ReadonlyArray<string>;
  /** Reported rather than enforced: a missing workspace is a valid repair target, not an error. */
  workspaceExists: boolean;
  workspaceTeamGrants: ReadonlyArray<TAuthzedWorkspaceTeamTarget>;
}>;

export type TOrganizationWorkspaceTeamGrant = Readonly<{
  permission: keyof typeof WORKSPACE_TEAM_RELATIONS;
  team: Readonly<{ organizationId: string }>;
  teamId: string;
  workspaceId: string;
}>;

export type TOrganizationApiKeyWorkspaceGrant = Readonly<{
  apiKeyId: string;
  permission: keyof typeof WORKSPACE_API_KEY_RELATIONS;
  workspace: Readonly<{ organizationId: string }>;
  workspaceId: string;
}>;

export type TOrganizationFeedbackDirectory = Readonly<{
  id: string;
  isArchived: boolean;
  organizationId: string;
  workspaces: ReadonlyArray<
    Readonly<{ workspace: Readonly<{ organizationId: string }>; workspaceId: string }>
  >;
}>;

/** The surveys of one page of the `survey` scope, in the vocabulary the audit compares. */
export type TAuthzedSurveySource = Readonly<{
  /** Exact relationship set the rows imply, derived with the projector's own function. */
  expectedRelationships: ReadonlyArray<TAuthzedRelationship>;
  /** Of the requested IDs, those that still have a row. */
  surveyIds: ReadonlyArray<string>;
}>;

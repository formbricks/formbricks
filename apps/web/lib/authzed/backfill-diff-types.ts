import "server-only";
import type { TAuthzedRelationship } from "./client";
import { type TKnowledgeGraphCredentialRef } from "./knowledge-graph-credential-ref";
import { type TKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";

export type TAuthzedRelationshipRef = Readonly<{
  objectId: string;
  objectType: string;
  relation: string;
}>;

/**
 * A source record implied by an observed relationship.
 *
 * Named after the PostgreSQL record rather than the relationship, because that is what an operator
 * needs in order to act: "this membership has no row" is diagnosable, "this tuple looks wrong" is not.
 */
export type TAuthzedSourceRef =
  | TKnowledgeGraphMcpRef
  | TKnowledgeGraphCredentialRef
  | Readonly<{ graphId: string; kind: "knowledgeGraph" }>
  | Readonly<{ kind: "knowledgeGraphOrganization"; organizationId: string }>
  | Readonly<{ apiKeyId: string; kind: "apiKey" }>
  | Readonly<{ apiKeyId: string; kind: "apiKeyWorkspaceGrant"; workspaceId: string }>
  | Readonly<{ brandKitId: string; kind: "brandKit" }>
  | Readonly<{ dashboardId: string; kind: "dashboard" }>
  | Readonly<{ kind: "dashboardPage"; pageId: string }>
  | Readonly<{ feedbackDirectoryId: string; kind: "feedbackDirectory" }>
  | Readonly<{
      assignmentId: string;
      feedbackDirectoryId?: string;
      kind: "feedbackDirectoryAssignment";
      workspaceId?: string;
    }>
  | Readonly<{
      grantId: string;
      kind: "mcpGrantSelection";
      resourceId: string;
      resourceType: "organization" | "workspace";
    }>
  | Readonly<{ kind: "membership"; organizationId: string; userId: string }>
  | Readonly<{ kind: "survey"; surveyId: string }>
  | Readonly<{ kind: "team"; teamId: string }>
  | Readonly<{ kind: "teamMembership"; teamId: string; userId: string }>
  | Readonly<{ kind: "workspace"; workspaceId: string }>
  | Readonly<{ kind: "workspaceTeamGrant"; teamId: string; workspaceId: string }>;

export type TAuthzedObservationSummary = Readonly<{
  /** Relationships on deliberately-unprojected resource types. Counted, never acted on. */
  ignored: number;
  /** Managed relationships retained for exact relation-set comparison against PostgreSQL. */
  managedRelationships: ReadonlyArray<TAuthzedRelationship>;
  /** Every parent edge observed, so the organization each resource claims can be verified. */
  parentEdges: ReadonlyArray<TAuthzedParentEdge>;
  /** Deduplicated, deterministically ordered source records the observation implies. */
  sourceRefs: ReadonlyArray<TAuthzedSourceRef>;
  /**
   * Relationships this vocabulary does not recognize.
   *
   * Something other than Formbricks writing to this SpiceDB, or a schema change that landed without a
   * matching projector. Reported so it is visible; never reconciled and never pruned, because the
   * tooling cannot know what source record — if any — should own them.
   */
  unmanaged: ReadonlyArray<TAuthzedRelationshipRef>;
}>;

export type TAuthzedPermissionMismatch = Readonly<{
  expectedRelations: ReadonlyArray<string>;
  observedRelations: ReadonlyArray<string>;
  source: TAuthzedSourceRef;
}>;

/**
 * An observed parent edge: a resource claiming to belong to an organization.
 *
 * Tracked separately from the source records because the organization on the *right* of the edge is
 * information a source-record reference throws away. `team:T#organization@organization:O` implies
 * "Team T exists", and an existence check confirms that even when `O` is the wrong organization —
 * so without this the edge is invisible.
 *
 * It matters because `organization` is a SpiceDB relation, i.e. a set, and the schema grants
 * `workspace#manage` through `organization->manage`. A second, wrong parent edge on a workspace therefore
 * hands every owner and manager of that organization full access to another tenant's workspace, with
 * nothing in PostgreSQL to show for it.
 */
export type TAuthzedParentEdge =
  | TAuthzedOrganizationParentEdge
  | TAuthzedSurveyWorkspaceEdge
  | TAuthzedDashboardPageParentEdge;

export type TAuthzedOrganizationParentEdge = Readonly<{
  childId: string;
  childType:
    | "api_key"
    | "brand_kit"
    | "feedback_directory"
    | "team"
    | "workspace"
    | "knowledge_graph"
    | "knowledge_graph_organization";
  organizationId: string;
  /**
   * The relation that asserted the ownership.
   *
   * Two relationship shapes can state it, and they are removed by *different* `zed` commands because the
   * organization sits on opposite sides:
   *
   * - `organization` — the child's own parent edge, `<childType>:<childId> # organization @ organization:O`
   * - anything else — an organization-level access grant, `organization:O # <relation> @ <childType>:<childId>`
   *
   * Reported so an operator acting on a finding deletes the relationship that actually exists. Without it
   * both cases render identically and only one of them matches the documented remediation.
   */
  relation: string;
}>;

/**
 * A survey claiming a workspace (ENG-3282): `survey:S#workspace@workspace:W`, and the
 * `#shared_workspace` edge that grants that workspace's members read.
 *
 * Checked exactly like an organization parent. `shared_workspace` is the dangerous one: naming another
 * tenant's workspace hands that tenant's members the survey, with nothing in PostgreSQL to show for it.
 */
export type TAuthzedSurveyWorkspaceEdge = Readonly<{
  childId: string;
  /** `dashboard` (ADR-0060): `dashboard:D#workspace@workspace:W`, checked the same way. */
  childType: "dashboard" | "survey";
  relation: string;
  workspaceId: string;
}>;

/**
 * A page claiming a dashboard (ADR-0060): `dashboard_page:P#dashboard@dashboard:D`, and the `#open_on`
 * edge that opens the page to that dashboard's readers. `open_on` naming another dashboard would hand the
 * page to that dashboard's readers, so both are checked against `DashboardPage.dashboardId`.
 */
export type TAuthzedDashboardPageParentEdge = Readonly<{
  childId: string;
  childType: "dashboard_page";
  dashboardId: string;
  relation: string;
}>;

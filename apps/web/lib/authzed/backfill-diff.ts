import "server-only";
import type { TAuthzedRelationship } from "./client";
import {
  type TKnowledgeGraphCredentialRef,
  toKnowledgeGraphCredentialRef,
} from "./knowledge-graph-credential-ref";
import { type TKnowledgeGraphMcpRef, toKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";
import {
  BRAND_KIT_RELATIONS,
  DASHBOARD_PAGE_RELATIONS,
  DASHBOARD_RELATIONS,
  MCP_GRANT_RELATION,
  MCP_GRANT_SUBJECT_TYPE,
  ORGANIZATION_ACCESS_RELATIONS,
  ORGANIZATION_RELATIONS,
  SURVEY_RELATIONS,
  TEAM_DASHBOARD_LIMITED_RELATION,
  TEAM_RELATIONS,
  WORKSPACE_API_KEY_RELATIONS,
  WORKSPACE_TEAM_RELATIONS,
} from "./relationship-map";

/**
 * Turning observed SpiceDB relationships into reconciler targets.
 *
 * Pure and synchronous on purpose. This is where the decision that leads to a deletion is computed,
 * so it is kept free of PostgreSQL, the AuthZed facade, and I/O of any kind: it can be exhaustively
 * tested with object literals, and it cannot itself mutate anything.
 *
 * Note what this module does *not* do. It never decides that a relationship is stale. It only names
 * the source record a relationship implies, so a reconciler can look that record up in PostgreSQL and
 * decide. That indirection is what makes repair safe — a record recreated between the read and the
 * reconcile is written, not deleted.
 */

/**
 * Resource types the schema defines but no projector writes yet.
 *
 * Deliberately unprojected during the current-model migration: resource-level access is resolved
 * through PostgreSQL parent lookups instead. Reconciliation must classify these as ignored rather
 * than orphaned — pruning them would delete relationships a future projector is expected to own.
 * `survey` left this list with ENG-3282, when `./survey` began projecting it, and `dashboard` with
 * ADR-0060, when `./dashboard` began projecting dashboards and their pages.
 */
const UNPROJECTED_RESOURCE_TYPES = ["response"] as const;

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

const ORGANIZATION_ROLE_RELATIONS = new Set<string>(Object.values(ORGANIZATION_RELATIONS));
const ORGANIZATION_API_KEY_RELATIONS = new Set<string>(Object.values(ORGANIZATION_ACCESS_RELATIONS));
const TEAM_ROLE_RELATIONS = new Set<string>(Object.values(TEAM_RELATIONS));
const WORKSPACE_TEAM_GRANT_RELATIONS = new Set<string>(Object.values(WORKSPACE_TEAM_RELATIONS));
const WORKSPACE_API_KEY_GRANT_RELATIONS = new Set<string>(Object.values(WORKSPACE_API_KEY_RELATIONS));

/** The relation naming a resource's owning organization, shared by `api_key`, `team`, and `workspace`. */
const PARENT_RELATION = "organization";

/**
 * An MCP grant's selection (ENG-7153): `organization#mcp_grant@mcp_grant:G` or
 * `workspace#mcp_grant@mcp_grant:G`, sourced by the `McpGrantOrganization` / `McpGrantWorkspace` row of a
 * grant whose access selects that kind. Key order is fixed so both constructors serialize alike.
 */
const toMcpGrantSelectionRef = (
  { relation, resource, subject }: TAuthzedRelationship,
  resourceType: "organization" | "workspace"
): TAuthzedSourceRef | null =>
  relation === MCP_GRANT_RELATION && subject.objectType === MCP_GRANT_SUBJECT_TYPE
    ? { grantId: subject.objectId, kind: "mcpGrantSelection", resourceId: resource.objectId, resourceType }
    : null;

export const isUnprojectedResourceType = (resourceType: string): boolean =>
  (UNPROJECTED_RESOURCE_TYPES as readonly string[]).includes(resourceType);

/**
 * Resolves the source record a relationship on one resource type implies, or `null` when the
 * vocabulary does not recognize that particular relation/subject pairing.
 */
type TSourceRefResolver = (relationship: TAuthzedRelationship) => TAuthzedSourceRef | null;

const toOrganizationSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (subject.objectType === "user" && ORGANIZATION_ROLE_RELATIONS.has(relation)) {
    return { kind: "membership", organizationId: resource.objectId, userId: subject.objectId };
  }
  if (subject.objectType === "api_key" && ORGANIZATION_API_KEY_RELATIONS.has(relation)) {
    // Access flags live on the key's own record, so the key is the thing to look up.
    return { apiKeyId: subject.objectId, kind: "apiKey" };
  }

  return toMcpGrantSelectionRef({ relation, resource, subject }, "organization");
};

const toTeamSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (subject.objectType === "organization" && relation === PARENT_RELATION) {
    return { kind: "team", teamId: resource.objectId };
  }
  // The dashboard limit marker (ADR-0060) is the team's own fact, and only ever names the team itself.
  // A marker naming another team is outside the vocabulary: it would strip that team's viewers from this
  // one, so it is reported as unmanaged rather than read as this team's.
  if (
    relation === TEAM_DASHBOARD_LIMITED_RELATION &&
    subject.objectType === "team" &&
    subject.objectId === resource.objectId
  ) {
    return { kind: "team", teamId: resource.objectId };
  }
  if (subject.objectType === "user" && TEAM_ROLE_RELATIONS.has(relation)) {
    return { kind: "teamMembership", teamId: resource.objectId, userId: subject.objectId };
  }

  return null;
};

const toWorkspaceSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (subject.objectType === "organization" && relation === PARENT_RELATION) {
    return { kind: "workspace", workspaceId: resource.objectId };
  }
  if (subject.objectType === "team" && WORKSPACE_TEAM_GRANT_RELATIONS.has(relation)) {
    return { kind: "workspaceTeamGrant", teamId: subject.objectId, workspaceId: resource.objectId };
  }
  if (subject.objectType === "api_key" && WORKSPACE_API_KEY_GRANT_RELATIONS.has(relation)) {
    return {
      apiKeyId: subject.objectId,
      kind: "apiKeyWorkspaceGrant",
      workspaceId: resource.objectId,
    };
  }

  return toMcpGrantSelectionRef({ relation, resource, subject }, "workspace");
};

const toApiKeySourceRef: TSourceRefResolver = ({ relation, resource, subject }) =>
  subject.objectType === "organization" && relation === PARENT_RELATION
    ? { apiKeyId: resource.objectId, kind: "apiKey" }
    : null;

const toFeedbackDirectorySourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (relation === PARENT_RELATION && subject.objectType === "organization") {
    return { feedbackDirectoryId: resource.objectId, kind: "feedbackDirectory" };
  }
  if (relation === "assignment" && subject.objectType === "feedback_directory_assignment") {
    return {
      assignmentId: subject.objectId,
      feedbackDirectoryId: resource.objectId,
      kind: "feedbackDirectoryAssignment",
    };
  }

  return null;
};

const toFeedbackDirectoryAssignmentSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (relation === "directory" && subject.objectType === "feedback_directory") {
    return {
      assignmentId: resource.objectId,
      feedbackDirectoryId: subject.objectId,
      kind: "feedbackDirectoryAssignment",
    };
  }
  if (relation === "workspace" && subject.objectType === "workspace") {
    return {
      assignmentId: resource.objectId,
      kind: "feedbackDirectoryAssignment",
      workspaceId: subject.objectId,
    };
  }

  return null;
};

const SURVEY_WORKSPACE_RELATIONS = new Set<string>([
  SURVEY_RELATIONS.workspace,
  SURVEY_RELATIONS.sharedWorkspace,
]);
const SURVEY_OWNER_RELATIONS = new Set<string>([SURVEY_RELATIONS.owner, SURVEY_RELATIONS.privateOwner]);

const toSurveySourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (
    (subject.objectType === "workspace" && SURVEY_WORKSPACE_RELATIONS.has(relation)) ||
    (subject.objectType === "user" && SURVEY_OWNER_RELATIONS.has(relation))
  ) {
    return { kind: "survey", surveyId: resource.objectId };
  }

  return null;
};

/**
 * A dashboard's edges (ADR-0060): its workspace, and the teams whose dashboard limit selects it. Both are
 * sourced by the dashboard's row, which the projector reconciles as a whole.
 */
const toDashboardSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (
    (relation === DASHBOARD_RELATIONS.workspace && subject.objectType === "workspace") ||
    (relation === DASHBOARD_RELATIONS.selectedByTeam && subject.objectType === "team")
  ) {
    return { dashboardId: resource.objectId, kind: "dashboard" };
  }

  return null;
};

const DASHBOARD_PAGE_DASHBOARD_RELATIONS = new Set<string>([
  DASHBOARD_PAGE_RELATIONS.dashboard,
  DASHBOARD_PAGE_RELATIONS.openOn,
]);

/** A page's edges (ADR-0060): its dashboard, `open_on` while it has no team limit, and its limit teams. */
const toDashboardPageSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (
    (DASHBOARD_PAGE_DASHBOARD_RELATIONS.has(relation) && subject.objectType === "dashboard") ||
    (relation === DASHBOARD_PAGE_RELATIONS.limitedTeam && subject.objectType === "team")
  ) {
    return { kind: "dashboardPage", pageId: resource.objectId };
  }

  return null;
};

/**
 * A brand kit's edges (ADR-0068): its organization, its selected workspaces, and the all-workspaces
 * self-marker, all sourced by the kit's row, which the projector reconciles as a whole. A marker naming
 * another kit is outside the vocabulary: it would make that kit's organization this kit's.
 */
const toBrandKitSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (
    (relation === BRAND_KIT_RELATIONS.organization && subject.objectType === "organization") ||
    (relation === BRAND_KIT_RELATIONS.workspace && subject.objectType === "workspace") ||
    (relation === BRAND_KIT_RELATIONS.allWorkspaces &&
      subject.objectType === "brand_kit" &&
      subject.objectId === resource.objectId)
  ) {
    return { brandKitId: resource.objectId, kind: "brandKit" };
  }

  return null;
};

/**
 * The vocabulary in one table: which resource types imply a source record, and how.
 *
 * `MANAGED_RESOURCE_TYPES` is derived from these keys rather than listed separately, so a resource
 * type can never be swept without a resolver that knows how to interpret what the sweep finds.
 *
 * Both the relation name and the subject type matter in every resolver. `workspace#reader@api_key`
 * and `workspace#reader_team@team#member` are distinct grants, and the API-key relations are
 * deliberately unsuffixed while the team relations are not.
 */
const SOURCE_REF_RESOLVERS = {
  knowledge_graph: ({ relation, resource, subject }) =>
    relation === PARENT_RELATION && subject.objectType === "organization"
      ? { graphId: resource.objectId, kind: "knowledgeGraph" }
      : (toKnowledgeGraphCredentialRef({ relation, resource, subject }) ??
        toKnowledgeGraphMcpRef({ relation, resource, subject })),
  knowledge_graph_organization: ({ relation, resource, subject }) =>
    relation === PARENT_RELATION && subject.objectType === "organization"
      ? { kind: "knowledgeGraphOrganization", organizationId: resource.objectId }
      : (toKnowledgeGraphCredentialRef({ relation, resource, subject }) ??
        toKnowledgeGraphMcpRef({ relation, resource, subject })),
  api_key: toApiKeySourceRef,
  brand_kit: toBrandKitSourceRef,
  dashboard: toDashboardSourceRef,
  dashboard_page: toDashboardPageSourceRef,
  feedback_directory: toFeedbackDirectorySourceRef,
  feedback_directory_assignment: toFeedbackDirectoryAssignmentSourceRef,
  organization: toOrganizationSourceRef,
  survey: toSurveySourceRef,
  team: toTeamSourceRef,
  workspace: toWorkspaceSourceRef,
} as const satisfies Readonly<Record<string, TSourceRefResolver>>;

/**
 * Code-unit order, deliberately not `localeCompare`.
 *
 * `localeCompare` resolves its collation from the host's default locale and available ICU data, so two
 * machines can order the same keys differently — which would undercut the very guarantee this sort
 * exists to provide.
 */
const byCodeUnit = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

/**
 * Resource types Formbricks projects today and may therefore reconcile.
 *
 * Sorted explicitly for two reasons: the sweep's order must not depend on how the resolver literal above
 * happens to be written, and it must be identical on every machine, so two passes over unchanged state
 * produce identical output.
 */
const MANAGED_RESOURCE_TYPES: ReadonlyArray<string> = Object.keys(SOURCE_REF_RESOLVERS).sort(byCodeUnit);

export const getManagedResourceTypes = (): ReadonlyArray<string> => MANAGED_RESOURCE_TYPES;

/**
 * Resource types projected per survey rather than per organization (ENG-3282).
 *
 * Swept only by the dedicated `survey` scope. The full-deployment scope — which the six-hourly audit
 * runs — leaves them out, so that audit stays proportional to the number of grants rather than to the
 * number of surveys.
 */
export const SURVEY_SCOPED_RESOURCE_TYPES: ReadonlyArray<string> = ["survey"];

export const getOrganizationScopedResourceTypes = (): ReadonlyArray<string> =>
  MANAGED_RESOURCE_TYPES.filter((type) => !SURVEY_SCOPED_RESOURCE_TYPES.includes(type));

/** Name the source record an observed relationship implies, or `null` if it names none. */
export const toSourceRef = (relationship: TAuthzedRelationship): TAuthzedSourceRef | null => {
  const resolve: TSourceRefResolver | undefined =
    SOURCE_REF_RESOLVERS[relationship.resource.objectType as keyof typeof SOURCE_REF_RESOLVERS];

  return resolve?.(relationship) ?? null;
};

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

/** Stable identity for deduplication and ordering. Field order is fixed by the union's key order. */
/**
 * A stable identity for one source record, used to deduplicate and to diff.
 *
 * `JSON.stringify` over a literal whose keys are written in a fixed order in `toSourceRef` and
 * `toSourceRefs`. Two refs for the same record must serialize identically, so both constructors keep
 * their key order aligned — the test asserting round-trip equality of every kind is what holds that.
 */
export const sourceRefKey = (ref: TAuthzedSourceRef): string =>
  ref.kind === "feedbackDirectoryAssignment"
    ? JSON.stringify({ assignmentId: ref.assignmentId, kind: ref.kind })
    : JSON.stringify(ref);

/** The parent edge an observed relationship asserts, if it asserts one. */
const toParentEdge = (relationship: TAuthzedRelationship): TAuthzedParentEdge | null => {
  const { relation, resource, subject } = relationship;

  // Two relationship shapes state the same fact — "this API key belongs to that organization" — and both
  // have to be verified against PostgreSQL:
  //
  //   api_key:K      # organization    @ organization:A    the key's own parent edge
  //   organization:A # api_key_writer  @ api_key:K         an organization-level access grant
  //
  // The second reduces to `{kind: "apiKey"}` as a source ref, which only asks "does K exist?" — true
  // whenever K exists under *any* organization. So a grant naming a foreign key read as sourced, survived
  // apply and prune, and went on granting `manage_access` over another tenant's organization. Emitting it
  // as the same edge shape routes it through the check that already validates `api_key` parents.
  if (
    resource.objectType === "organization" &&
    subject.objectType === "api_key" &&
    ORGANIZATION_API_KEY_RELATIONS.has(relation)
  ) {
    return {
      childId: subject.objectId,
      childType: "api_key",
      organizationId: resource.objectId,
      relation,
    };
  }

  if (
    resource.objectType === "survey" &&
    subject.objectType === "workspace" &&
    SURVEY_WORKSPACE_RELATIONS.has(relation)
  ) {
    return { childId: resource.objectId, childType: "survey", relation, workspaceId: subject.objectId };
  }

  if (
    resource.objectType === "dashboard" &&
    subject.objectType === "workspace" &&
    relation === DASHBOARD_RELATIONS.workspace
  ) {
    return { childId: resource.objectId, childType: "dashboard", relation, workspaceId: subject.objectId };
  }

  if (
    resource.objectType === "dashboard_page" &&
    subject.objectType === "dashboard" &&
    DASHBOARD_PAGE_DASHBOARD_RELATIONS.has(relation)
  ) {
    return {
      childId: resource.objectId,
      childType: "dashboard_page",
      dashboardId: subject.objectId,
      relation,
    };
  }

  if (relation !== PARENT_RELATION || subject.objectType !== "organization") {
    return null;
  }
  if (
    resource.objectType !== "api_key" &&
    resource.objectType !== "knowledge_graph" &&
    resource.objectType !== "knowledge_graph_organization" &&
    resource.objectType !== "brand_kit" &&
    resource.objectType !== "feedback_directory" &&
    resource.objectType !== "team" &&
    resource.objectType !== "workspace"
  ) {
    return null;
  }

  return {
    childId: resource.objectId,
    childType: resource.objectType,
    organizationId: subject.objectId,
    relation,
  };
};

/**
 * Source records PostgreSQL holds that SpiceDB has no relationship for.
 *
 * The other half of the drift picture. Without it a report can only find *stale* relationships, so an
 * entirely empty SpiceDB reads as clean against a fully populated PostgreSQL — which is precisely the
 * state the backfill exists to fix.
 *
 * Deliberately a set difference over source *records*, not over relationships. It answers "is this
 * record projected at all?" and **not** "is it projected with the right relation": a membership stored
 * as `owner` in PostgreSQL but `member` in SpiceDB appears on neither side of this diff, because both
 * map to the same record. Converging a relation is what applying does unconditionally by writing the
 * current value; detecting a wrong one would mean rebuilding every expected relationship here, which is
 * the projectors' job and not worth duplicating.
 */
export const findUnprojectedSourceRefs = (
  expected: ReadonlyArray<TAuthzedSourceRef>,
  observed: ReadonlyArray<TAuthzedSourceRef>
): ReadonlyArray<TAuthzedSourceRef> => {
  const observedKeys = new Set(observed.map(sourceRefKey));
  const unprojected = new Map<string, TAuthzedSourceRef>();

  for (const ref of expected) {
    const key = sourceRefKey(ref);
    if (!observedKeys.has(key)) {
      unprojected.set(key, ref);
    }
  }

  return [...unprojected.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, ref]) => ref);
};

const relationshipKey = ({ relation, resource, subject }: TAuthzedRelationship): string =>
  JSON.stringify({ relation, resource, subject });

const relationNames = (relationships: ReadonlyArray<TAuthzedRelationship>): ReadonlyArray<string> =>
  [...new Set(relationships.map(({ relation }) => relation))].sort(byCodeUnit);

/**
 * Whether a relationship only asserts ownership, which `findMismatchedParentEdges` verifies instead:
 * every `#organization` parent edge, a survey's or dashboard's `#workspace` edge, and a page's
 * `#dashboard` edge. Not `#shared_workspace` or `#open_on` — those encode visibility and page limits, so
 * a survey or page whose access drifted must show up as a permission mismatch.
 */
const isParentRelationship = ({ relation, resource }: TAuthzedRelationship): boolean =>
  relation === PARENT_RELATION ||
  (resource.objectType === "survey" && relation === SURVEY_RELATIONS.workspace) ||
  (resource.objectType === "dashboard" && relation === DASHBOARD_RELATIONS.workspace) ||
  (resource.objectType === "dashboard_page" && relation === DASHBOARD_PAGE_RELATIONS.dashboard);

/**
 * Find source records that exist on both sides but carry a different exact permission relation set.
 *
 * Parent edges are compared by relation only: which parent they point at is verified by
 * `findMismatchedParentEdges`, which can distinguish an absent row from a cross-tenant parent, but that
 * check only sees edges that exist. So a source that kept its other edges but lost a parent edge (a page
 * that kept `limited_team` but lost `dashboard`) is reported here, with the missing parent relation among
 * its expected relations. Everything else is compared as a full relationship tuple, so an API key with two
 * independent organization flags and a role ladder with one selected value are both handled without
 * special cases.
 */
export const findMismatchedPermissionRelations = (
  expected: ReadonlyArray<TAuthzedRelationship>,
  observed: ReadonlyArray<TAuthzedRelationship>
): ReadonlyArray<TAuthzedPermissionMismatch> => {
  type TRelationshipGroup = {
    parentRelations: Set<string>;
    permissionRelationships: TAuthzedRelationship[];
    source: TAuthzedSourceRef;
  };

  const groupBySource = (
    relationships: ReadonlyArray<TAuthzedRelationship>
  ): ReadonlyMap<string, TRelationshipGroup> => {
    const groups = new Map<string, TRelationshipGroup>();

    for (const relationship of relationships) {
      const source = toSourceRef(relationship);
      if (!source) {
        continue;
      }

      const key = sourceRefKey(source);
      const group = groups.get(key) ?? { parentRelations: new Set(), permissionRelationships: [], source };
      if (isParentRelationship(relationship)) {
        group.parentRelations.add(relationship.relation);
      } else {
        group.permissionRelationships.push(relationship);
      }
      groups.set(key, group);
    }

    return groups;
  };

  const expectedGroups = groupBySource(expected);
  const observedGroups = groupBySource(observed);
  const mismatches: Array<readonly [string, TAuthzedPermissionMismatch]> = [];

  for (const [sourceKey, expectedGroup] of expectedGroups) {
    const observedGroup = observedGroups.get(sourceKey);
    // A wholly absent source is reported as `missing`, not duplicated as a permission mismatch.
    if (!observedGroup) {
      continue;
    }

    const expectedKeys = expectedGroup.permissionRelationships.map(relationshipKey).sort(byCodeUnit);
    const observedKeys = observedGroup.permissionRelationships.map(relationshipKey).sort(byCodeUnit);
    const missingParentRelations = [...expectedGroup.parentRelations].filter(
      (relation) => !observedGroup.parentRelations.has(relation)
    );
    if (
      JSON.stringify(expectedKeys) === JSON.stringify(observedKeys) &&
      missingParentRelations.length === 0
    ) {
      continue;
    }

    mismatches.push([
      sourceKey,
      {
        expectedRelations: [
          ...new Set([...relationNames(expectedGroup.permissionRelationships), ...missingParentRelations]),
        ].sort(byCodeUnit),
        observedRelations: relationNames(observedGroup.permissionRelationships),
        source: expectedGroup.source,
      },
    ]);
  }

  mismatches.sort(([left], [right]) => byCodeUnit(left, right));
  return mismatches.map(([, mismatch]) => mismatch);
};

const toRelationshipRef = (relationship: TAuthzedRelationship): TAuthzedRelationshipRef => ({
  objectId: relationship.resource.objectId,
  objectType: relationship.resource.objectType,
  relation: relationship.relation,
});

const onlyValue = (values: ReadonlySet<string> | undefined): string | undefined => {
  if (values?.size !== 1) {
    return undefined;
  }

  return values.values().next().value;
};

/**
 * Classify an observation and collect the source records it implies.
 *
 * Deduplicated and deterministically ordered so a run is reproducible and two runs over unchanged
 * state produce identical output.
 */
export const summarizeObservation = (
  relationships: ReadonlyArray<TAuthzedRelationship>
): TAuthzedObservationSummary => {
  const sourceRefs = new Map<string, TAuthzedSourceRef>();
  const managedRelationships = new Map<string, TAuthzedRelationship>();
  const unmanaged = new Map<string, TAuthzedRelationshipRef>();
  const parentEdges = new Map<string, TAuthzedParentEdge>();
  let ignored = 0;

  const assignmentDirectories = new Map<string, Set<string>>();
  const assignmentWorkspaces = new Map<string, Set<string>>();
  for (const { relation, resource, subject } of relationships) {
    if (resource.objectType === "feedback_directory" && relation === "assignment") {
      const directories = assignmentDirectories.get(subject.objectId) ?? new Set<string>();
      directories.add(resource.objectId);
      assignmentDirectories.set(subject.objectId, directories);
    } else if (resource.objectType === "feedback_directory_assignment" && relation === "directory") {
      const directories = assignmentDirectories.get(resource.objectId) ?? new Set<string>();
      directories.add(subject.objectId);
      assignmentDirectories.set(resource.objectId, directories);
    } else if (resource.objectType === "feedback_directory_assignment" && relation === "workspace") {
      const workspaces = assignmentWorkspaces.get(resource.objectId) ?? new Set<string>();
      workspaces.add(subject.objectId);
      assignmentWorkspaces.set(resource.objectId, workspaces);
    }
  }

  for (const relationship of relationships) {
    if (isUnprojectedResourceType(relationship.resource.objectType)) {
      ignored++;
      continue;
    }

    const parentEdge = toParentEdge(relationship);
    if (parentEdge) {
      parentEdges.set(JSON.stringify(parentEdge), parentEdge);
    }

    const sourceRef = toSourceRef(relationship);
    if (sourceRef) {
      const enrichedSourceRef = (() => {
        if (sourceRef.kind !== "feedbackDirectoryAssignment") {
          return sourceRef;
        }

        const feedbackDirectoryId = onlyValue(assignmentDirectories.get(sourceRef.assignmentId));
        const workspaceId = onlyValue(assignmentWorkspaces.get(sourceRef.assignmentId));

        return {
          ...sourceRef,
          ...(feedbackDirectoryId ? { feedbackDirectoryId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        };
      })();
      sourceRefs.set(sourceRefKey(enrichedSourceRef), enrichedSourceRef);
      managedRelationships.set(relationshipKey(relationship), relationship);
      continue;
    }

    const ref = toRelationshipRef(relationship);
    unmanaged.set(JSON.stringify(ref), ref);
  }

  return {
    ignored,
    managedRelationships: [...managedRelationships.entries()]
      .sort(([left], [right]) => byCodeUnit(left, right))
      .map(([, relationship]) => relationship),
    parentEdges: [...parentEdges.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, edge]) => edge),
    sourceRefs: [...sourceRefs.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, ref]) => ref),
    unmanaged: [...unmanaged.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, ref]) => ref),
  };
};

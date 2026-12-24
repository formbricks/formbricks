import "server-only";
import { byCodeUnit } from "./backfill-diff-keys";
import { type TAuthzedSourceRef } from "./backfill-diff-types";
import type { TAuthzedRelationship } from "./client";
import {
  BRAND_KIT_RELATIONS,
  DASHBOARD_PAGE_RELATIONS,
  DASHBOARD_RELATIONS,
  MCP_GRANT_RELATION,
  MCP_GRANT_SUBJECT_TYPE,
  ORGANIZATION_ACCESS_RELATION_NAMES,
  ORGANIZATION_RELATIONS,
  SURVEY_RELATIONS,
  SURVEY_TEAM_COLLABORATOR_RELATIONS,
  SURVEY_USER_COLLABORATOR_RELATIONS,
  TEAM_DASHBOARD_LIMITED_RELATION,
  TEAM_RELATIONS,
  WORKSPACE_API_KEY_RELATIONS,
  WORKSPACE_TEAM_OBJECT_RELATIONS,
  WORKSPACE_TEAM_RELATIONS,
} from "./relationship-map";
import { WORKSPACE_TEAM_OBJECT_TYPE, parseWorkspaceTeamObjectId } from "./workspace-team-object";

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

const ORGANIZATION_ROLE_RELATIONS = new Set<string>(Object.values(ORGANIZATION_RELATIONS));

export const ORGANIZATION_API_KEY_RELATIONS = new Set<string>(ORGANIZATION_ACCESS_RELATION_NAMES);

const TEAM_ROLE_RELATIONS = new Set<string>(Object.values(TEAM_RELATIONS));

const WORKSPACE_TEAM_GRANT_RELATIONS = new Set<string>(Object.values(WORKSPACE_TEAM_RELATIONS));

const WORKSPACE_API_KEY_GRANT_RELATIONS = new Set<string>(Object.values(WORKSPACE_API_KEY_RELATIONS));

/** The relation naming a resource's owning organization, shared by `api_key`, `team`, and `workspace`. */
export const PARENT_RELATION = "organization";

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

const WORKSPACE_TEAM_OBJECT_RELATION_NAMES = new Set<string>(Object.values(WORKSPACE_TEAM_OBJECT_RELATIONS));

/**
 * A team's access to a workspace as an object (ADR-0117), sourced by the same row as the workspace's own
 * team relation. An object holding another team than the one its ID names is outside the vocabulary: that
 * team would collaborate through this one's surveys.
 */
const toWorkspaceTeamSourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  const pair = parseWorkspaceTeamObjectId(resource.objectId);
  return pair !== null &&
    WORKSPACE_TEAM_OBJECT_RELATION_NAMES.has(relation) &&
    subject.objectType === "team" &&
    subject.objectId === pair.teamId
    ? { kind: "workspaceTeamGrant", ...pair }
    : null;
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

export const SURVEY_WORKSPACE_RELATIONS = new Set<string>([
  SURVEY_RELATIONS.workspace,
  SURVEY_RELATIONS.sharedWorkspace,
]);

/** Every relation naming a person: the owner's two, and a member collaborating by name (ADR-0117). */
const SURVEY_USER_RELATIONS = new Set<string>([
  SURVEY_RELATIONS.owner,
  SURVEY_RELATIONS.privateOwner,
  ...Object.values(SURVEY_USER_COLLABORATOR_RELATIONS),
]);

export const SURVEY_TEAM_RELATIONS = new Set<string>(Object.values(SURVEY_TEAM_COLLABORATOR_RELATIONS));

const toSurveySourceRef: TSourceRefResolver = ({ relation, resource, subject }) => {
  if (
    (subject.objectType === "workspace" && SURVEY_WORKSPACE_RELATIONS.has(relation)) ||
    (subject.objectType === "user" && SURVEY_USER_RELATIONS.has(relation)) ||
    (subject.objectType === WORKSPACE_TEAM_OBJECT_TYPE &&
      SURVEY_TEAM_RELATIONS.has(relation) &&
      parseWorkspaceTeamObjectId(subject.objectId) !== null)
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

export const DASHBOARD_PAGE_DASHBOARD_RELATIONS = new Set<string>([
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
      : null,
  knowledge_graph_organization: ({ relation, resource, subject }) =>
    relation === PARENT_RELATION && subject.objectType === "organization"
      ? { kind: "knowledgeGraphOrganization", organizationId: resource.objectId }
      : null,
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
  [WORKSPACE_TEAM_OBJECT_TYPE]: toWorkspaceTeamSourceRef,
} as const satisfies Readonly<Record<string, TSourceRefResolver>>;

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

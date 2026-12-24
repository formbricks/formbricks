import "server-only";
import {
  ApiKeyPermission,
  OrganizationRole,
  SurveyCollaboratorPermission,
  TeamUserRole,
  WorkspaceTeamPermission,
} from "@formbricks/database/prisma";

/**
 * The single source of truth mapping PostgreSQL source values to SpiceDB relation names.
 *
 * These live here rather than privately inside each projector because reconciling tooling has to
 * derive the *expected* relationship set from the same mapping the projectors write. Two copies would
 * mean a renamed relation makes reconciliation classify a correct relationship as orphaned and, when
 * pruning, delete it — so the `owner` mapping in particular must exist exactly once.
 *
 * Every map is `satisfies Record<PrismaEnum, string>` so adding a value to a Prisma enum is a
 * compile error until it is mapped, rather than a silently unprojected role.
 *
 * Deliberately excluded: the relationship *builders*. Those encode each projector's
 * touch-the-current-value / delete-the-alternates semantics, which the expected-set derivation does
 * not want.
 */

/**
 * `Membership.role` → `organization#<relation>@user`. Exactly one applies to a given membership.
 * `dashboard_viewer` (ADR-0025) reaches only `workspace#dashboard_read` through its team grants.
 */
export const ORGANIZATION_RELATIONS = {
  [OrganizationRole.billing]: "billing",
  [OrganizationRole.dashboard_viewer]: "dashboard_viewer",
  [OrganizationRole.manager]: "manager",
  [OrganizationRole.member]: "member",
  [OrganizationRole.owner]: "owner",
} as const satisfies Record<OrganizationRole, string>;

/** `TeamUser.role` → `team#<relation>@user`. */
export const TEAM_RELATIONS = {
  [TeamUserRole.admin]: "admin",
  [TeamUserRole.contributor]: "contributor",
} as const satisfies Record<TeamUserRole, string>;

/** `WorkspaceTeam.permission` → `workspace#<relation>@team#member`. */
export const WORKSPACE_TEAM_RELATIONS = {
  [WorkspaceTeamPermission.manage]: "manager_team",
  [WorkspaceTeamPermission.read]: "reader_team",
  [WorkspaceTeamPermission.readWrite]: "writer_team",
} as const satisfies Record<WorkspaceTeamPermission, string>;

/**
 * `WorkspaceTeam.permission` → `workspace_team:<workspaceId>/<teamId>#<relation>@team#member` (ADR-0113):
 * the same grant as above, as an object a survey can name so that a collaborating team is capped by its
 * own access.
 */
export const WORKSPACE_TEAM_OBJECT_RELATIONS = {
  [WorkspaceTeamPermission.manage]: "manager",
  [WorkspaceTeamPermission.read]: "reader",
  [WorkspaceTeamPermission.readWrite]: "writer",
} as const satisfies Record<WorkspaceTeamPermission, string>;

/** `ApiKeyWorkspace.permission` → `workspace#<relation>@api_key`. */
export const WORKSPACE_API_KEY_RELATIONS = {
  [ApiKeyPermission.manage]: "manager",
  [ApiKeyPermission.read]: "reader",
  [ApiKeyPermission.write]: "writer",
} as const satisfies Record<ApiKeyPermission, string>;

/**
 * `Survey` facts → `survey#<relation>` (ENG-3282). Which of these a survey carries is decided by
 * `expectedSurveyRelationships` in `./survey`; this is only the vocabulary, shared with the backfill so
 * the audit derives the expected set from the same names the projector writes.
 */
export const SURVEY_RELATIONS = {
  owner: "owner",
  privateOwner: "private_owner",
  readerTeam: "reader_team",
  readerUser: "reader_user",
  sharedWorkspace: "shared_workspace",
  workspace: "workspace",
  writerTeam: "writer_team",
  writerUser: "writer_user",
} as const;

/** `SurveyTeamCollaborator.permission` → `survey#<relation>@workspace_team` (ADR-0113). */
export const SURVEY_TEAM_COLLABORATOR_RELATIONS = {
  [SurveyCollaboratorPermission.read]: SURVEY_RELATIONS.readerTeam,
  [SurveyCollaboratorPermission.write]: SURVEY_RELATIONS.writerTeam,
} as const satisfies Record<SurveyCollaboratorPermission, string>;

/** `SurveyUserCollaborator.permission` → `survey#<relation>@user` (ADR-0113). */
export const SURVEY_USER_COLLABORATOR_RELATIONS = {
  [SurveyCollaboratorPermission.read]: SURVEY_RELATIONS.readerUser,
  [SurveyCollaboratorPermission.write]: SURVEY_RELATIONS.writerUser,
} as const satisfies Record<SurveyCollaboratorPermission, string>;

/**
 * `Dashboard` facts → `dashboard#<relation>` (ADR-0060). Which of these a dashboard carries is decided by
 * `expectedDashboardRelationships` in `./dashboard-relationships`; this is only the vocabulary, shared
 * with the backfill so the audit derives the expected set from the same names the projector writes.
 */
export const DASHBOARD_RELATIONS = {
  selectedByTeam: "selected_by_team",
  workspace: "workspace",
} as const;

/** `DashboardPage` facts → `dashboard_page#<relation>` (ADR-0060). */
export const DASHBOARD_PAGE_RELATIONS = {
  dashboard: "dashboard",
  limitedTeam: "limited_team",
  openOn: "open_on",
} as const;

/**
 * `BrandKit` facts → `brand_kit#<relation>` (ADR-0068). Which of these a kit carries is decided by
 * `expectedBrandKitRelationships` in `./brand-kit-relationships`. `allWorkspaces` is the self-marker
 * `brand_kit:K#all_workspaces@brand_kit:K`, written while the kit is available in all workspaces.
 */
export const BRAND_KIT_RELATIONS = {
  allWorkspaces: "all_workspaces",
  organization: "organization",
  workspace: "workspace",
} as const;

/**
 * The team self-marker `team:T#dashboard_limited@team:T` (ADR-0060), written by the team reconciler
 * while the team has a dashboard limit (`TeamDashboard` rows). Never names another team: the schema
 * subtracts the marked team's members, so a marker naming another team would strip that team's
 * viewers from this one.
 */
export const TEAM_DASHBOARD_LIMITED_RELATION = "dashboard_limited";

/** One organization-level access group of an API key: two independent flags, read and write. */
export type TOrganizationAccessFlagsSnapshot = Readonly<{
  read: boolean;
  write: boolean;
}>;

/** The organization-level access groups an API key can hold (`ApiKey.organizationAccess`). */
export type TOrganizationAccessGroup = "accessControl" | "contactDirectories" | "knowledgeGraphs";

/**
 * An API key's organization-level access rights.
 *
 * Unlike the role ladders these flags are independent: a key may hold any combination of them.
 */
export type TOrganizationAccessSnapshot = Readonly<
  Record<TOrganizationAccessGroup, TOrganizationAccessFlagsSnapshot>
>;

/**
 * `ApiKey.organizationAccess.<group>.{read,write}` → `organization#<relation>@api_key`.
 *
 * Note the inverted direction relative to the workspace relations: the organization is the resource
 * and the API key is the subject. `contactDirectories` gates the organization's contact directories
 * themselves (ADR 0096), never their contacts.
 */
export const ORGANIZATION_ACCESS_RELATIONS = {
  accessControl: { read: "api_key_reader", write: "api_key_writer" },
  contactDirectories: {
    read: "api_key_contact_directory_reader",
    write: "api_key_contact_directory_writer",
  },
  knowledgeGraphs: {
    read: "api_key_knowledge_graph_reader",
    write: "api_key_knowledge_graph_writer",
  },
} as const satisfies Record<TOrganizationAccessGroup, Record<keyof TOrganizationAccessFlagsSnapshot, string>>;

const ORGANIZATION_ACCESS_GROUPS = Object.keys(ORGANIZATION_ACCESS_RELATIONS) as TOrganizationAccessGroup[];
const ORGANIZATION_ACCESS_LEVELS = ["read", "write"] as const;

/** Every `organization#…@api_key` relation the API-key projector owns. */
export const ORGANIZATION_ACCESS_RELATION_NAMES: ReadonlyArray<string> = ORGANIZATION_ACCESS_GROUPS.flatMap(
  (group) => ORGANIZATION_ACCESS_LEVELS.map((level) => ORGANIZATION_ACCESS_RELATIONS[group][level])
);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeFlags = (value: unknown): TOrganizationAccessFlagsSnapshot =>
  isRecord(value)
    ? { read: value.read === true, write: value.write === true }
    : { read: false, write: false };

/**
 * Read an API key's organization access out of its untyped JSON column.
 *
 * Strictly `=== true`, so a missing, malformed, or non-boolean value denies — matching the current
 * evaluator rather than guessing at intent. A key minted before a group existed has no entry for it,
 * which reads as no access.
 */
export const normalizeOrganizationAccess = (value: unknown): TOrganizationAccessSnapshot => {
  const access = isRecord(value) ? value : {};
  return {
    accessControl: normalizeFlags(access.accessControl),
    contactDirectories: normalizeFlags(access.contactDirectories),
    knowledgeGraphs: normalizeFlags(access.knowledgeGraphs),
  };
};

/** Each organization access relation, in a fixed order, with whether the key holds it. */
export const listOrganizationAccessRelations = (
  access: TOrganizationAccessSnapshot
): ReadonlyArray<Readonly<{ relation: string; granted: boolean }>> =>
  ORGANIZATION_ACCESS_GROUPS.flatMap((group) =>
    ORGANIZATION_ACCESS_LEVELS.map((level) => ({
      relation: ORGANIZATION_ACCESS_RELATIONS[group][level],
      granted: access[group][level],
    }))
  );

/**
 * An MCP grant's organization & workspace access (ENG-7153, ADR-0042): `organization#mcp_grant@mcp_grant`
 * for each organization an Only selected organizations grant selects, `workspace#mcp_grant@mcp_grant`
 * for each workspace an Only selected workspaces grant selects. The grant is the subject, never a
 * principal: `can()` asks `<resource>#mcp_reach@mcp_grant` beside the user's own check.
 */
export const MCP_GRANT_RELATION = "mcp_grant";

/** The SpiceDB definition an MCP grant is written as (`McpGrant.id`). */
export const MCP_GRANT_SUBJECT_TYPE = "mcp_grant";

/** The permission every resource answers for an MCP grant: whether the grant's selection reaches it. */
export const MCP_REACH_PERMISSION = "mcp_reach";

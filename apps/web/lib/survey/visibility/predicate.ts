import { Prisma, type WorkspaceTeamPermission } from "@formbricks/database/prisma";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import type { TSurveyActorContext } from "./actor-context";

/** `isInitialProjection` (see `policy.ts`) as a `Survey` clause. */
const initialProjectionWhere: Prisma.SurveyWhereInput = {
  visibilityVersion: 0,
  visibilityProjectedVersion: { lt: 0 },
};

/**
 * `getEffectiveVisibility` as SQL (see `policy.ts`): workspace-visible when stored `workspace` with
 * nothing pending, or in its initial projection; restricted otherwise.
 */
export const effectivelyWorkspaceVisibleWhere: Prisma.SurveyWhereInput = {
  visibility: "workspace",
  OR: [{ visibilityPending: false }, initialProjectionWhere],
};

export const effectivelyRestrictedWhere: Prisma.SurveyWhereInput = {
  OR: [{ visibility: "restricted" }, { visibilityPending: true, NOT: initialProjectionWhere }],
};

/** What a caller may do with a survey, given that they hold the same level on its workspace. */
type TSurveyLevel = "manage" | "read" | "write";

/** The team grants that reach `level`: what caps a collaborating team (ADR-0117). */
const WORKSPACE_TEAM_PERMISSIONS_FOR_LEVEL = {
  manage: ["manage"],
  read: null,
  write: ["readWrite", "manage"],
} as const satisfies Record<TSurveyLevel, readonly WorkspaceTeamPermission[] | null>;

/**
 * The surveys `userId` reaches as a collaborator, by name or through a team (ADR-0117): the collaborator
 * arms of `read_v2`, `write_v2` and `manage_v2` in `authzed/schema.zed`. A collaborator is locked out
 * while a visibility change is pending, as `getPendingPrivateCheck` decides one survey.
 *
 * A person by name is capped by their own workspace access, which the caller has already checked at
 * `level`; a team by that team's grant, which it has not: someone can hold Write on the workspace through
 * another team. Reading needs no cap, since every grant includes it.
 */
export const collaboratorSurveyWhere = (
  userId: string,
  level: TSurveyLevel = "read"
): Prisma.SurveyWhereInput => {
  const permission = level === "read" ? {} : { permission: "write" as const };
  const grants = WORKSPACE_TEAM_PERMISSIONS_FOR_LEVEL[level];
  return {
    visibilityPending: false,
    OR: [
      { userCollaborators: { some: { userId, ...permission } } },
      {
        teamCollaborators: {
          some: {
            ...permission,
            workspaceTeam: {
              ...(grants ? { permission: { in: [...grants] } } : {}),
              team: { teamUsers: { some: { userId } } },
            },
          },
        },
      },
    ],
  };
};

const buildSurveyWhereAtLevel = (ctx: TSurveyActorContext, level: TSurveyLevel): Prisma.SurveyWhereInput => {
  if (!ctx.enforced) return {};
  if (ctx.kind === "apiKey") return effectivelyWorkspaceVisibleWhere;
  if (ctx.isOrganizationAdmin) return {};

  return {
    OR: [
      effectivelyWorkspaceVisibleWhere,
      { ownerId: ctx.userId },
      ...(ctx.collaboratorsLockedOut ? [] : [collaboratorSurveyWhere(ctx.userId, level)]),
    ],
  };
};

/**
 * The one visibility predicate (ENG-3282, contract §6). Every list, count, export and response read
 * that can return a survey or its responses applies it in SQL — never as a post-filter, so `limit`,
 * cursors and counts stay exact and a restricted survey is not countable by someone who cannot see it.
 *
 * - enforcement off (readiness marker unset): no restriction, as before ENG-3282;
 * - organization owner/manager: no restriction;
 * - other user: effectively workspace-visible surveys, plus the ones they own or collaborate on (the
 *   latter not while graph readiness is cleared, see `TSurveyActorContext`);
 * - API key: effectively workspace-visible surveys. Never a restricted one.
 *
 * "Effectively workspace-visible" is `getEffectiveVisibility`: stored `workspace` with nothing pending,
 * or in its initial projection (a survey just created or copied, see `isInitialProjection`).
 *
 * Workspace membership is NOT part of this: callers already scope to a workspace the actor may read.
 * Seeing a survey is not being allowed to change it: a collaborator can hold Read on a survey of a
 * workspace they can write, so a write decided in SQL uses the two predicates below.
 */
export const buildVisibleSurveyWhere = (ctx: TSurveyActorContext): Prisma.SurveyWhereInput =>
  buildSurveyWhereAtLevel(ctx, "read");

/** The surveys `survey.write` allows an actor who holds write on the workspace (`write_v2`). */
export const buildWritableSurveyWhere = (ctx: TSurveyActorContext): Prisma.SurveyWhereInput =>
  buildSurveyWhereAtLevel(ctx, "write");

/** The surveys `survey.manage` allows an actor who holds manage on the workspace (`manage_v2`). */
export const buildManageableSurveyWhere = (ctx: TSurveyActorContext): Prisma.SurveyWhereInput =>
  buildSurveyWhereAtLevel(ctx, "manage");

/**
 * The surveys `buildVisibleSurveyWhere` leaves out, as a positive clause — for a table with no `Survey`
 * relation (workflow runs carry a bare `surveyId`) that has to name the surveys to exclude. `null` when
 * nothing is hidden. Spelled out rather than as `NOT visible`: `NOT (… OR "ownerId" = $user)` is null,
 * not true, for a survey with no owner, so the negation would silently keep an ownerless restricted one.
 */
export const buildHiddenSurveyWhere = (ctx: TSurveyActorContext): Prisma.SurveyWhereInput | null => {
  if (!ctx.enforced) return null;
  if (ctx.kind === "apiKey") return effectivelyRestrictedWhere;
  if (ctx.isOrganizationAdmin) return null;

  return {
    AND: [
      effectivelyRestrictedWhere,
      { OR: [{ ownerId: null }, { ownerId: { not: ctx.userId } }] },
      // Safe to negate, unlike the owner: a flag that is never null, and two `EXISTS`.
      ...(ctx.collaboratorsLockedOut ? [] : [{ NOT: collaboratorSurveyWhere(ctx.userId) }]),
    ],
  };
};

/** The roles `organization.manage` grants, which see every survey in the organization. */
const ORGANIZATION_ADMIN_ROLES: ReadonlySet<TOrganizationRole> = new Set(["owner", "manager"]);

/**
 * `buildHiddenSurveyWhere` for one survey and one organization member, for a caller that has already
 * read whether the survey is effectively restricted (`effectivelyRestrictedWhere`, `false` while
 * visibility isn't enforced) and needs the decision per person: an effectively restricted survey is
 * hidden from everyone but its owner, its collaborators (`collaboratorSurveyWhere`, which leaves out a
 * survey with a change pending) and the organization's administrators. Fails closed: any role but owner or
 * manager, including one added later, is hidden from it.
 */
export const isSurveyHiddenFromMember = ({
  role,
  userId,
  ownerId,
  effectivelyRestricted,
  isCollaborator,
}: Readonly<{
  role: TOrganizationRole;
  userId: string;
  ownerId: string | null;
  effectivelyRestricted: boolean;
  isCollaborator: boolean;
}>): boolean =>
  effectivelyRestricted && !ORGANIZATION_ADMIN_ROLES.has(role) && ownerId !== userId && !isCollaborator;

/**
 * The same rule for a query spanning several organizations (the account-level notification settings),
 * where "organization administrator" differs per row: an owner or manager membership in the survey's
 * organization is the same test `organization.manage` makes.
 */
export const buildVisibleSurveyWhereAcrossOrganizations = (
  enforced: boolean,
  userId: string,
  collaboratorsLockedOut = false
): Prisma.SurveyWhereInput => {
  if (!enforced) return {};
  return {
    OR: [
      effectivelyWorkspaceVisibleWhere,
      { ownerId: userId },
      ...(collaboratorsLockedOut ? [] : [collaboratorSurveyWhere(userId)]),
      {
        workspace: {
          organization: { memberships: { some: { userId, role: { in: ["owner", "manager"] } } } },
        },
      },
    ],
  };
};

/**
 * Merge a visibility clause into a `Survey` where next to the caller's tenant scope. Nested under `AND`
 * so it can never replace a key of that scope (`workspaceId`, say), and omitted when empty so a query
 * with enforcement off is exactly the one it was before ENG-3282.
 */
export const andVisibleSurveys = (visibleSurveyWhere: Prisma.SurveyWhereInput): Prisma.SurveyWhereInput =>
  Object.keys(visibleSurveyWhere).length === 0 ? {} : { AND: [visibleSurveyWhere] };

export const buildVisibleResponseWhere = (ctx: TSurveyActorContext): Prisma.ResponseWhereInput => {
  const survey = buildVisibleSurveyWhere(ctx);
  return Object.keys(survey).length === 0 ? {} : { survey };
};

/**
 * The same predicate as a raw SQL fragment over a `"Survey"` row aliased `alias`, for the hand-written
 * response list and count queries. `alias` is an identifier chosen by the caller, never user input.
 */
export const visibleSurveySqlPredicate = (ctx: TSurveyActorContext, alias: string): Prisma.Sql => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("Invalid SQL alias");
  if (!ctx.enforced || (ctx.kind === "user" && ctx.isOrganizationAdmin)) return Prisma.sql`TRUE`;

  const table = Prisma.raw(`"${alias}"`);
  const sharedAndSettled = Prisma.sql`(${table}."visibility" = 'workspace' AND (${table}."visibilityPending" = false OR (${table}."visibilityVersion" = 0 AND ${table}."visibilityProjectedVersion" < 0)))`;
  if (ctx.kind === "apiKey") return sharedAndSettled;

  if (ctx.collaboratorsLockedOut)
    return Prisma.sql`(${sharedAndSettled} OR ${table}."ownerId" = ${ctx.userId})`;

  const collaborating = Prisma.sql`(${table}."visibilityPending" = false AND (EXISTS (SELECT 1 FROM "SurveyUserCollaborator" uc WHERE uc."surveyId" = ${table}."id" AND uc."userId" = ${ctx.userId}) OR EXISTS (SELECT 1 FROM "SurveyTeamCollaborator" tc JOIN "TeamUser" tu ON tu."teamId" = tc."teamId" WHERE tc."surveyId" = ${table}."id" AND tu."userId" = ${ctx.userId})))`;
  return Prisma.sql`(${sharedAndSettled} OR ${table}."ownerId" = ${ctx.userId} OR ${collaborating})`;
};

/** The list's own `filter[visibility][in]` / `filter[owner][in]` (contract §6). */
export type TSurveyVisibilityFilter = Readonly<{
  owner?: ReadonlyArray<"me" | "others">;
  visibility?: ReadonlyArray<TSurveyVisibility>;
}>;

/**
 * Matches on the *reported* visibility, the one a caller sees on each item: pending counts as restricted
 * once a projection has been acknowledged, and with enforcement off every survey is workspace-visible.
 */
const effectiveVisibilityWhere = (
  visibility: TSurveyVisibility,
  enforced: boolean
): Prisma.SurveyWhereInput => {
  if (!enforced) return visibility === "workspace" ? {} : { id: { in: [] } };
  return visibility === "workspace" ? effectivelyWorkspaceVisibleWhere : effectivelyRestrictedWhere;
};

/**
 * Every clause a survey list or count query must AND together: the visibility predicate, then the
 * caller's own visibility and owner filters. A filter naming both values of a two-valued set is no
 * filter. `owner` is only meaningful for a user; callers refuse it for API keys (400) before this.
 */
export const buildSurveyAccessWhere = (
  ctx: TSurveyActorContext,
  filter: TSurveyVisibilityFilter = {}
): Prisma.SurveyWhereInput[] => {
  const clauses: Prisma.SurveyWhereInput[] = [];

  const visible = buildVisibleSurveyWhere(ctx);
  if (Object.keys(visible).length > 0) clauses.push(visible);

  if (filter.visibility?.length === 1) {
    const clause = effectiveVisibilityWhere(filter.visibility[0], ctx.enforced);
    if (Object.keys(clause).length > 0) clauses.push(clause);
  }

  if (filter.owner?.length === 1 && ctx.kind === "user") {
    clauses.push(
      filter.owner[0] === "me"
        ? { ownerId: ctx.userId }
        : { OR: [{ ownerId: { not: ctx.userId } }, { ownerId: null }] }
    );
  }

  return clauses;
};

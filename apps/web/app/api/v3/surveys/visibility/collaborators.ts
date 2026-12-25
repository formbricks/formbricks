import "server-only";
import { prisma } from "@formbricks/database";
import type {
  MembershipWhereInput,
  Prisma,
  WorkspaceTeamGetPayload,
  WorkspaceTeamPermission,
  WorkspaceTeamSelect,
} from "@formbricks/database/prisma";
import { compareNames } from "@/lib/survey/visibility/collaborator-names";
import type { TV3SurveyCollaboratorInput } from "./schemas";

/**
 * A survey's collaborators (ENG-8432): the teams and people a Restricted survey is shared with. This module
 * reads and stores the list; who may, and when it reaches SpiceDB, is `./operations`.
 */

export type TSurveyCollaboratorPermission = TV3SurveyCollaboratorInput["permission"];

type TSurveyTeamSubject = Readonly<{
  type: "team";
  id: string;
  name: string;
  memberCount: number;
  workspaceAccess: TSurveyCollaboratorPermission;
}>;

type TSurveyUserSubject = Readonly<{
  type: "user";
  id: string;
  name: string;
  email: string;
  workspaceAccess: TSurveyCollaboratorPermission;
}>;

/** A team or person that is, or could be, a collaborator. */
export type TSurveyCollaboratorSubject = TSurveyTeamSubject | TSurveyUserSubject;

export type TSurveyCollaborator = TSurveyCollaboratorSubject &
  Readonly<{
    /** The level as chosen. Kept when the workspace access it is capped by goes down. */
    permission: TSurveyCollaboratorPermission;
    effectivePermission: TSurveyCollaboratorPermission;
  }>;

/** The highest level a workspace grant leaves a collaborator. */
const toWorkspaceAccess = (grants: ReadonlyArray<WorkspaceTeamPermission>): TSurveyCollaboratorPermission =>
  grants.some((grant) => grant !== "read") ? "write" : "read";

export const teamSubjectSelect = {
  permission: true,
  team: { select: { id: true, name: true, _count: { select: { teamUsers: true } } } },
} as const satisfies WorkspaceTeamSelect;

type TTeamSubjectRow = WorkspaceTeamGetPayload<{ select: typeof teamSubjectSelect }>;

export const toTeamSubject = ({ permission, team }: TTeamSubjectRow): TSurveyTeamSubject => ({
  type: "team",
  id: team.id,
  name: team.name,
  memberCount: team._count.teamUsers,
  workspaceAccess: toWorkspaceAccess([permission]),
});

export const getUserSubjectSelect = (workspaceId: string, organizationId: string) =>
  ({
    id: true,
    name: true,
    email: true,
    memberships: { where: { organizationId }, select: { role: true } },
    teamUsers: {
      where: { team: { workspaceTeams: { some: { workspaceId } } } },
      select: {
        team: { select: { workspaceTeams: { where: { workspaceId }, select: { permission: true } } } },
      },
    },
  }) as const satisfies Prisma.UserSelect;

type TUserSubjectRow = Prisma.UserGetPayload<{ select: ReturnType<typeof getUserSubjectSelect> }>;

export const toUserSubject = ({
  id,
  name,
  email,
  memberships,
  teamUsers,
}: TUserSubjectRow): TSurveyUserSubject => ({
  type: "user",
  id,
  name,
  email,
  // An organization owner or manager reaches every workspace in full, so nothing caps them.
  workspaceAccess: memberships.some(({ role }) => role === "owner" || role === "manager")
    ? "write"
    : toWorkspaceAccess(
        teamUsers.flatMap(({ team }) => team.workspaceTeams.map(({ permission }) => permission))
      ),
});

const byName = (left: Readonly<{ name: string }>, right: Readonly<{ name: string }>): number =>
  compareNames(left.name, right.name);

/** The survey's collaborators, teams first, each group by name. */
export const getSurveyCollaborators = async (
  survey: Readonly<{ id: string; workspaceId: string }>,
  organizationId: string
): Promise<TSurveyCollaborator[]> => {
  const [teams, users] = await Promise.all([
    prisma.surveyTeamCollaborator.findMany({
      where: { surveyId: survey.id },
      select: { permission: true, workspaceTeam: { select: teamSubjectSelect } },
    }),
    prisma.surveyUserCollaborator.findMany({
      where: { surveyId: survey.id },
      select: {
        permission: true,
        user: { select: getUserSubjectSelect(survey.workspaceId, organizationId) },
      },
    }),
  ]);
  const withLevels = (
    subject: TSurveyCollaboratorSubject,
    permission: TSurveyCollaboratorPermission
  ): TSurveyCollaborator => ({
    ...subject,
    permission,
    effectivePermission: subject.workspaceAccess === "read" ? "read" : permission,
  });

  return [
    ...teams
      .map(({ permission, workspaceTeam }) => withLevels(toTeamSubject(workspaceTeam), permission))
      .sort(byName),
    ...users.map(({ permission, user }) => withLevels(toUserSubject(user), permission)).sort(byName),
  ];
};

/** A survey's collaborator rows, as the projection reads them. */
export type TStoredSurveyCollaborators = Readonly<{
  teamCollaborators: { permission: TSurveyCollaboratorPermission; teamId: string }[];
  userCollaborators: { permission: TSurveyCollaboratorPermission; userId: string }[];
}>;

export const toStoredCollaborators = (
  list: ReadonlyArray<TV3SurveyCollaboratorInput>
): TStoredSurveyCollaborators => ({
  teamCollaborators: list
    .filter(({ type }) => type === "team")
    .map(({ id, permission }) => ({ permission, teamId: id })),
  userCollaborators: list
    .filter(({ type }) => type === "user")
    .map(({ id, permission }) => ({ permission, userId: id })),
});

/** The rows as a flat list in one fixed order: what a save is compared with, and what the audit records. */
export const toCollaboratorList = ({
  teamCollaborators,
  userCollaborators,
}: TStoredSurveyCollaborators): TV3SurveyCollaboratorInput[] => [
  ...teamCollaborators
    .map(({ permission, teamId }) => ({ type: "team" as const, id: teamId, permission }))
    .sort((left, right) => left.id.localeCompare(right.id)),
  ...userCollaborators
    .map(({ permission, userId }) => ({ type: "user" as const, id: userId, permission }))
    .sort((left, right) => left.id.localeCompare(right.id)),
];

export type TSurveyCollaboratorsDiff = Readonly<{
  /** Someone joins or gets Write, so the save is only in effect once the graph holds it. */
  adds: boolean;
  inserted: TV3SurveyCollaboratorInput[];
  removed: TV3SurveyCollaboratorInput[];
  updated: TV3SurveyCollaboratorInput[];
}>;

/** What turns `stored` into `requested`, or `null` when they already match. */
export const diffSurveyCollaborators = (
  stored: ReadonlyArray<TV3SurveyCollaboratorInput>,
  requested: ReadonlyArray<TV3SurveyCollaboratorInput>
): TSurveyCollaboratorsDiff | null => {
  const keyOf = ({ type, id }: TV3SurveyCollaboratorInput) => `${type}:${id}`;
  const storedByKey = new Map(stored.map((entry) => [keyOf(entry), entry]));
  const requestedKeys = new Set(requested.map(keyOf));

  const inserted = requested.filter((entry) => !storedByKey.has(keyOf(entry)));
  const updated = requested.filter((entry) => {
    const current = storedByKey.get(keyOf(entry));
    return current !== undefined && current.permission !== entry.permission;
  });
  const removed = stored.filter((entry) => !requestedKeys.has(keyOf(entry)));
  if (inserted.length + updated.length + removed.length === 0) return null;

  return {
    adds: inserted.length > 0 || updated.some(({ permission }) => permission === "write"),
    inserted,
    removed,
    updated,
  };
};

export type TRefusedCollaborator = Readonly<{
  index: number;
  reason: "no_workspace_access" | "survey_owner";
}>;

/** The members who can reach a workspace: the database's own rule, `survey_collaborator_has_route`. */
export const workspaceRouteWhere = (workspaceId: string): MembershipWhereInput => ({
  organization: { workspaces: { some: { id: workspaceId } } },
  OR: [
    { role: { in: ["owner", "manager"] } },
    {
      role: "member",
      user: { teamUsers: { some: { team: { workspaceTeams: { some: { workspaceId } } } } } },
    },
  ],
});

/**
 * The entries that can't collaborate on the survey: a team or person without access to its workspace, one of
 * another organization and an unknown id all read the same. So does the survey's owner, who has access.
 */
export const findRefusedCollaborators = async (
  tx: Prisma.TransactionClient,
  survey: Readonly<{ ownerId: string | null; workspaceId: string }>,
  requested: ReadonlyArray<TV3SurveyCollaboratorInput>
): Promise<TRefusedCollaborator[]> => {
  const idsOf = (type: TV3SurveyCollaboratorInput["type"]) =>
    requested.filter((entry) => entry.type === type).map(({ id }) => id);
  const { workspaceId } = survey;

  const teams = await tx.workspaceTeam.findMany({
    where: { workspaceId, teamId: { in: idsOf("team") } },
    select: { teamId: true },
  });
  const members = await tx.membership.findMany({
    where: { userId: { in: idsOf("user") }, ...workspaceRouteWhere(workspaceId) },
    select: { userId: true },
  });
  const allowed = {
    team: new Set(teams.map(({ teamId }) => teamId)),
    user: new Set(members.map(({ userId }) => userId)),
  };

  return requested.flatMap(({ type, id }, index): TRefusedCollaborator[] => {
    if (!allowed[type].has(id)) return [{ index, reason: "no_workspace_access" }];
    return type === "user" && id === survey.ownerId ? [{ index, reason: "survey_owner" }] : [];
  });
};

/**
 * Hold the workspace access of everyone on the stored or the requested list for the rest of `tx`, before the
 * survey is read. Someone losing it meanwhile either commits first, and the read sees the version that took
 * (ADR-0118), or waits for this save. Losing it locks in this order too (team rows, memberships, the survey),
 * so the two can't deadlock.
 */
export const lockCollaboratorRoutes = async (
  tx: Prisma.TransactionClient,
  { id: surveyId, workspaceId }: Readonly<{ id: string; workspaceId: string }>,
  requested: ReadonlyArray<TV3SurveyCollaboratorInput>
): Promise<void> => {
  const stored = toCollaboratorList(
    await tx.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: {
        teamCollaborators: { select: { permission: true, teamId: true } },
        userCollaborators: { select: { permission: true, userId: true } },
      },
    })
  );
  const idsOf = (type: TV3SurveyCollaboratorInput["type"]) => [
    ...new Set([...stored, ...requested].filter((entry) => entry.type === type).map(({ id }) => id)),
  ];

  await tx.$executeRaw`
    SELECT 1 FROM "WorkspaceTeam"
    WHERE "workspaceId" = ${workspaceId} AND "teamId" = ANY(${idsOf("team")})
    ORDER BY "teamId" FOR KEY SHARE
  `;
  await tx.$executeRaw`SELECT survey_collaborator_lock_members(${idsOf("user")})`;
};

/** Store a diff. The caller holds `lockCollaboratorRoutes`, so nobody on it loses the workspace meanwhile. */
export const applyCollaboratorsDiff = async (
  tx: Prisma.TransactionClient,
  { id: surveyId, workspaceId }: Readonly<{ id: string; workspaceId: string }>,
  { inserted, removed, updated }: TSurveyCollaboratorsDiff
): Promise<void> => {
  const idsOf = (
    entries: ReadonlyArray<TV3SurveyCollaboratorInput>,
    type: TV3SurveyCollaboratorInput["type"],
    permission?: TSurveyCollaboratorPermission
  ) =>
    entries
      .filter((entry) => entry.type === type && (!permission || entry.permission === permission))
      .map(({ id }) => id);

  const teams = inserted.filter(({ type }) => type === "team");
  if (teams.length > 0) {
    await tx.surveyTeamCollaborator.createMany({
      data: teams.map(({ id, permission }) => ({ permission, surveyId, teamId: id, workspaceId })),
    });
  }
  for (const permission of ["read", "write"] as const) {
    const ids = idsOf(updated, "team", permission);
    if (ids.length === 0) continue;
    await tx.surveyTeamCollaborator.updateMany({
      where: { surveyId, teamId: { in: ids } },
      data: { permission },
    });
  }
  const removedTeams = idsOf(removed, "team");
  if (removedTeams.length > 0) {
    await tx.surveyTeamCollaborator.deleteMany({ where: { surveyId, teamId: { in: removedTeams } } });
  }

  const users = inserted.filter(({ type }) => type === "user");
  if (users.length > 0) {
    await tx.surveyUserCollaborator.createMany({
      data: users.map(({ id, permission }) => ({ permission, surveyId, userId: id, workspaceId })),
    });
  }
  for (const permission of ["read", "write"] as const) {
    const ids = idsOf(updated, "user", permission);
    if (ids.length === 0) continue;
    await tx.surveyUserCollaborator.updateMany({
      where: { surveyId, userId: { in: ids } },
      data: { permission },
    });
  }
  const removedUsers = idsOf(removed, "user");
  if (removedUsers.length > 0) {
    await tx.surveyUserCollaborator.deleteMany({ where: { surveyId, userId: { in: removedUsers } } });
  }
};

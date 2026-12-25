import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { SurveyCollaboratorPermission, WorkspaceTeamPermission } from "@formbricks/database/prisma";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { type TAuthorizationActor, can } from "@/lib/authorization";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import {
  clearProjectionScopeReady,
  resetSurveyVisibilityReadinessMemo,
  setProjectionScopeReady,
} from "@/lib/authzed/scope-readiness";
import { reconcileTeamWorkspaceRelationships } from "@/lib/authzed/team-workspace";
import { resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { findCollaboratorIdsBySurvey } from "@/lib/survey/visibility/collaborators";
import {
  buildHiddenSurveyWhere,
  buildManageableSurveyWhere,
  buildVisibleSurveyWhere,
  buildVisibleSurveyWhereAcrossOrganizations,
  buildWritableSurveyWhere,
  visibleSurveySqlPredicate,
} from "@/lib/survey/visibility/predicate";

/**
 * Survey collaborators (ADR-0117) against a real PostgreSQL and SpiceDB: what each one may do on a
 * Restricted survey, and that the SQL predicates lists and counts use agree with those decisions.
 * `synchronizeAuthzedIntegrationFixture` also proves that backfill and the drift audit cover the
 * collaborator relationships: it throws on any drift it leaves behind.
 */
const ids = { apiKey: "", organization: "", outsider: "", response: "", survey: "", workspace: "" };
const people: Record<string, string> = {};
const teams: Record<string, string> = {};

type TLevel = "manage" | "none" | "read" | "write";
const LEVELS = ["none", "read", "write", "manage"] as const;

/** On the workspace through `teams`, and on the survey by name at `named`. */
type TPerson = Readonly<{ named?: SurveyCollaboratorPermission; teams: readonly string[] }>;

const TEAMS: Readonly<
  Record<string, { onSurvey?: SurveyCollaboratorPermission; onWorkspace: WorkspaceTeamPermission }>
> = {
  "read, shared at Write": { onSurvey: "write", onWorkspace: "read" },
  "readWrite, shared at Read": { onSurvey: "read", onWorkspace: "readWrite" },
  "readWrite, shared at Write": { onSurvey: "write", onWorkspace: "readWrite" },
  "manage, shared at Write": { onSurvey: "write", onWorkspace: "manage" },
  read: { onWorkspace: "read" },
  readWrite: { onWorkspace: "readWrite" },
  manage: { onWorkspace: "manage" },
};

const PEOPLE: Readonly<Record<string, TPerson & { expected: TLevel }>> = {
  owner: { teams: ["readWrite"], expected: "write" },
  // ADR-0117's Alice: her Write on the workspace comes from a team the survey isn't shared with.
  "team capped at Read, Write through another team": {
    teams: ["read, shared at Write", "readWrite"],
    expected: "read",
  },
  "team at Read": { teams: ["readWrite, shared at Read"], expected: "read" },
  "team at Write": { teams: ["readWrite, shared at Write"], expected: "write" },
  "team at Write with workspace Manage": { teams: ["manage, shared at Write"], expected: "manage" },
  "team capped at Read, Manage through another team": {
    teams: ["read, shared at Write", "manage"],
    expected: "read",
  },
  "by name at Read with workspace Manage": { named: "read", teams: ["manage"], expected: "read" },
  "by name at Write with workspace Read": { named: "write", teams: ["read"], expected: "read" },
  "by name at Write": { named: "write", teams: ["readWrite"], expected: "write" },
  "by name at Write with workspace Manage": { named: "write", teams: ["manage"], expected: "manage" },
  "team at Read and by name at Write": {
    named: "write",
    teams: ["readWrite, shared at Read"],
    expected: "write",
  },
  "team at Write and by name at Read": {
    named: "read",
    teams: ["readWrite, shared at Write"],
    expected: "write",
  },
  "not a collaborator, workspace Manage": { teams: ["manage"], expected: "none" },
};

const user = (id: string): TAuthorizationActor => ({ id, type: "user" });
const survey = () => ({ id: ids.survey, type: "survey" }) as const;

const levelOf = async (actor: TAuthorizationActor): Promise<TLevel> => {
  const [read, write, manage] = await Promise.all([
    can(actor, "survey.read", survey()),
    can(actor, "survey.write", survey()),
    can(actor, "survey.manage", survey()),
  ]);
  if (manage) return "manage";
  if (write) return "write";
  return read ? "read" : "none";
};

const deliver = async () => {
  const drained = await drainAuthzedOutbox();
  if (drained.status !== "drained") throw new Error(`AuthZed outbox did not drain: ${drained.status}`);
};

const setTeamAccess = (team: string, permission: WorkspaceTeamPermission) =>
  prisma.workspaceTeam.update({
    where: { workspaceId_teamId: { teamId: teams[team], workspaceId: ids.workspace } },
    data: { permission },
  });

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Collaborators Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Collaborators", organizationId: organization.id },
  });
  ids.organization = organization.id;
  ids.workspace = workspace.id;

  for (const [name, { onWorkspace }] of Object.entries(TEAMS)) {
    const team = await prisma.team.create({
      data: {
        name,
        organizationId: organization.id,
        workspaceTeams: { create: { permission: onWorkspace, workspaceId: workspace.id } },
      },
    });
    teams[name] = team.id;
  }
  for (const [index, [name, person]] of Object.entries(PEOPLE).entries()) {
    const created = await prisma.user.create({
      data: {
        email: `person-${index}@collaborators.test`,
        name,
        memberships: { create: { accepted: true, organizationId: organization.id, role: "member" } },
        teamUsers: { create: person.teams.map((team) => ({ role: "contributor", teamId: teams[team] })) },
      },
    });
    people[name] = created.id;
  }
  const otherOrganization = await prisma.organization.create({ data: { name: "Other Org" } });
  ids.outsider = (
    await prisma.user.create({
      data: {
        email: "outsider@collaborators.test",
        name: "outsider",
        memberships: { create: { accepted: true, organizationId: otherOrganization.id, role: "owner" } },
      },
    })
  ).id;
  const apiKey = await prisma.apiKey.create({
    data: {
      hashedKey: "collaborators-hash",
      label: "key",
      organizationId: organization.id,
      apiKeyWorkspaces: { create: { permission: "manage", workspaceId: workspace.id } },
    },
  });
  ids.apiKey = apiKey.id;

  const created = await prisma.survey.create({
    data: {
      name: "Restricted",
      ownerId: people.owner,
      visibility: "restricted",
      workspaceId: workspace.id,
      responses: { create: { data: {}, finished: true } },
    },
    include: { responses: true },
  });
  ids.survey = created.id;
  ids.response = created.responses[0].id;
  await prisma.surveyTeamCollaborator.createMany({
    data: Object.entries(TEAMS).flatMap(([name, { onSurvey }]) =>
      onSurvey
        ? [{ permission: onSurvey, surveyId: created.id, teamId: teams[name], workspaceId: workspace.id }]
        : []
    ),
  });
  await prisma.surveyUserCollaborator.createMany({
    data: Object.entries(PEOPLE).flatMap(([name, { named }]) =>
      named
        ? [{ permission: named, surveyId: created.id, userId: people[name], workspaceId: workspace.id }]
        : []
    ),
  });

  await synchronizeAuthzedIntegrationFixture();
  await setProjectionScopeReady("survey", "integration");
  resetSurveyVisibilityReadinessMemo();
}, 120_000);

afterAll(async () => {
  await clearProjectionScopeReady("survey");
  resetSurveyVisibilityReadinessMemo();
});

describe("what a collaborator may do on a Restricted survey", () => {
  test.each(Object.entries(PEOPLE).map(([name, { expected }]) => [name, expected] as const))(
    "%s: %s",
    async (name, expected) => {
      const actor = user(people[name]);
      const reads = expected !== "none";
      await expect(levelOf(actor)).resolves.toBe(expected);
      await expect(can(actor, "survey.response_read", survey())).resolves.toBe(reads);
      await expect(can(actor, "response.read", { id: ids.response, type: "response" })).resolves.toBe(reads);
      // Sharing stays with the owner and the organization's owners and managers.
      await expect(can(actor, "survey.change_visibility", survey())).resolves.toBe(name === "owner");
    }
  );

  test("someone outside the organization and a manage-level API key get nothing", async () => {
    await expect(levelOf(user(ids.outsider))).resolves.toBe("none");
    await expect(levelOf({ id: ids.apiKey, type: "apiKey" })).resolves.toBe("none");
  });
});

describe("the SQL predicates agree with those decisions", () => {
  test.each([...Object.keys(PEOPLE), "outsider"])("%s", async (name) => {
    const userId = people[name] ?? ids.outsider;
    const ctx = await resolveSurveyActorContext(user(userId), ids.organization);
    const level = LEVELS.indexOf(PEOPLE[name]?.expected ?? "none");
    const matches = async (where: object | null) =>
      where !== null && (await prisma.survey.count({ where: { AND: [{ id: ids.survey }, where] } })) === 1;

    const reads = level >= LEVELS.indexOf("read");
    await expect(matches(buildVisibleSurveyWhere(ctx))).resolves.toBe(reads);
    await expect(matches(buildHiddenSurveyWhere(ctx))).resolves.toBe(!reads);
    await expect(matches(buildVisibleSurveyWhereAcrossOrganizations(true, userId))).resolves.toBe(reads);
    const [{ count }] = await prisma.$queryRaw<[{ count: bigint }]>`
      SELECT COUNT(*) AS count FROM "Survey" s
      WHERE s."id" = ${ids.survey} AND ${visibleSurveySqlPredicate(ctx, "s")}`;
    expect(Number(count) === 1).toBe(reads);

    // Each stands in for the check of someone who already holds the level on the workspace.
    const onWorkspace = { id: ids.workspace, type: "workspace" } as const;
    const writes =
      (await can(user(userId), "workspace.write", onWorkspace)) &&
      (await matches(buildWritableSurveyWhere(ctx)));
    expect(writes).toBe(level >= LEVELS.indexOf("write"));
    const manages =
      (await can(user(userId), "workspace.manage", onWorkspace)) &&
      (await matches(buildManageableSurveyWhere(ctx)));
    expect(manages).toBe(level === LEVELS.indexOf("manage"));
  });
});

describe("while graph readiness is cleared", () => {
  beforeAll(async () => {
    await clearProjectionScopeReady("survey");
    resetSurveyVisibilityReadinessMemo();
  });
  afterAll(async () => {
    await setProjectionScopeReady("survey", "integration");
    resetSurveyVisibilityReadinessMemo();
  });

  test.each(["team at Read", "team at Write"])("%s: no list names a survey they can't open", async (name) => {
    const userId = people[name];
    expect(userId).toBeDefined();
    const ctx = await resolveSurveyActorContext(user(userId), ids.organization);
    const count = (where: object) => prisma.survey.count({ where: { AND: [{ id: ids.survey }, where] } });

    expect(await levelOf(user(userId))).toBe("none");
    expect(await count(buildVisibleSurveyWhere(ctx))).toBe(0);
    expect(await count(buildWritableSurveyWhere(ctx))).toBe(0);
    expect(await count(buildHiddenSurveyWhere(ctx) ?? {})).toBe(1);
    const [row] = await prisma.$queryRaw<[{ count: bigint }]>`
      SELECT COUNT(*) AS count FROM "Survey" s
      WHERE s."id" = ${ids.survey} AND ${visibleSurveySqlPredicate(ctx, "s")}`;
    expect(Number(row.count)).toBe(0);
    expect((await findCollaboratorIdsBySurvey([ids.survey], [userId])).size).toBe(0);
  });
});

describe("access follows the workspace without touching the list", () => {
  test("a team downgraded to Read is capped, and gets Write back when it is upgraded", async () => {
    const team = "readWrite, shared at Write";
    const member = user(people["team at Write"]);
    const stored = () =>
      prisma.surveyTeamCollaborator.findUniqueOrThrow({
        where: { surveyId_teamId: { surveyId: ids.survey, teamId: teams[team] } },
      });

    await setTeamAccess(team, "read");
    await deliver();
    await expect(levelOf(member)).resolves.toBe("read");
    await expect(stored()).resolves.toMatchObject({ permission: "write" });

    await setTeamAccess(team, "readWrite");
    await deliver();
    await expect(levelOf(member)).resolves.toBe("write");
  });

  test("someone who joins a collaborating team gets access at once, and loses it when they leave", async () => {
    const userId = people["not a collaborator, workspace Manage"];
    const teamId = teams["readWrite, shared at Write"];
    await prisma.teamUser.create({ data: { role: "contributor", teamId, userId } });
    await deliver();
    await expect(levelOf(user(userId))).resolves.toBe("write");

    await prisma.teamUser.delete({ where: { teamId_userId: { teamId, userId } } });
    await deliver();
    await expect(levelOf(user(userId))).resolves.toBe("none");
  });

  test("a person by name keeps their access through a second team when they leave the first", async () => {
    const userId = people["by name at Write"];
    await prisma.teamUser.create({ data: { role: "contributor", teamId: teams.read, userId } });
    await prisma.teamUser.delete({ where: { teamId_userId: { teamId: teams.readWrite, userId } } });
    await deliver();
    await expect(levelOf(user(userId))).resolves.toBe("read");

    // Losing the last one removes them from the list for good (ADR-0118): coming back restores nothing.
    await prisma.teamUser.delete({ where: { teamId_userId: { teamId: teams.read, userId } } });
    await prisma.teamUser.create({ data: { role: "contributor", teamId: teams.readWrite, userId } });
    await deliver();
    await expect(levelOf(user(userId))).resolves.toBe("none");
  });

  test.each(["by name", "through a team"])(
    "someone who loses the workspace and gets it back before the graph caught up has no access: %s",
    async (route) => {
      const byName = route === "by name";
      const userId = people[byName ? "by name at Write with workspace Manage" : "team at Write"];
      const teamId = teams[byName ? "manage" : "readWrite, shared at Write"];
      const permission = byName ? "manage" : "readWrite";
      await expect(levelOf(user(userId))).resolves.toBe(byName ? "manage" : "write");

      const access = { workspaceId_teamId: { teamId, workspaceId: ids.workspace } };
      await prisma.workspaceTeam.delete({ where: access });
      await prisma.workspaceTeam.create({ data: { permission, teamId, workspaceId: ids.workspace } });
      // Only the workspace has caught up: the graph still holds the survey's old collaborator.
      await reconcileTeamWorkspaceRelationships({
        workspaceTeamGrants: [{ teamId, workspaceId: ids.workspace }],
      });

      await expect(levelOf(user(userId))).resolves.toBe("none");
      const ctx = await resolveSurveyActorContext(user(userId), ids.organization);
      await expect(
        prisma.survey.count({ where: { AND: [{ id: ids.survey }, buildVisibleSurveyWhere(ctx)] } })
      ).resolves.toBe(0);

      await deliver();
      await expect(levelOf(user(userId))).resolves.toBe("none");
      // Everyone else is back as soon as the graph has the new list.
      await expect(levelOf(user(people["team at Read and by name at Write"]))).resolves.toBe("write");
    }
  );

  // Last: it leaves the survey pending.
  test("a pending visibility change locks collaborators out, but not the owner", async () => {
    await prisma.survey.update({
      where: { id: ids.survey },
      data: { visibility: "workspace", visibilityVersion: { increment: 1 } },
    });
    const collaborators = Object.entries(PEOPLE).filter(
      ([name, { expected }]) => name !== "owner" && expected !== "none"
    );
    for (const [name] of collaborators) {
      const ctx = await resolveSurveyActorContext(user(people[name]), ids.organization);
      await expect(levelOf(user(people[name])), name).resolves.toBe("none");
      await expect(
        prisma.survey.count({ where: { AND: [{ id: ids.survey }, buildVisibleSurveyWhere(ctx)] } })
      ).resolves.toBe(0);
    }
    await expect(levelOf(user(people.owner))).resolves.toBe("write");
  });
});

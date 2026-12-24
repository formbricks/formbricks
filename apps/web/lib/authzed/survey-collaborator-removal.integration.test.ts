import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { OrganizationRole, SurveyCollaboratorPermission } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { clearOutbox, outboxRows, seedUser } from "./outbox-test-fixtures";

/**
 * ADR-0114 against a real PostgreSQL: the database removes a collaborator who loses the workspace, for
 * good, whichever statement took the access away. Everything here is SQL, so no unit test can see it.
 */
let organizationId = "";
let workspaceId = "";
let otherWorkspaceId = "";
let surveyId = "";
let visibleSurveyId = "";
let otherSurveyId = "";

const seedTeam = async (name: string, workspaceIds: string[], userIds: string[]): Promise<string> => {
  const team = await prisma.team.create({
    data: {
      name,
      organizationId,
      teamUsers: { create: userIds.map((userId) => ({ role: "contributor" as const, userId })) },
      workspaceTeams: {
        create: workspaceIds.map((id) => ({ permission: "read" as const, workspaceId: id })),
      },
    },
  });
  return team.id;
};

const seedMember = async (label: string, role: OrganizationRole = "member"): Promise<string> => {
  const user = await seedUser(`${label}@collaborators.test`);
  await prisma.membership.create({ data: { accepted: true, organizationId, role, userId: user.id } });
  return user.id;
};

const addUser = (userId: string, survey = surveyId, permission: SurveyCollaboratorPermission = "write") =>
  prisma.surveyUserCollaborator.create({
    data: {
      permission,
      surveyId: survey,
      userId,
      workspaceId: survey === otherSurveyId ? otherWorkspaceId : workspaceId,
    },
  });

const addTeam = (teamId: string, survey = surveyId, permission: SurveyCollaboratorPermission = "write") =>
  prisma.surveyTeamCollaborator.create({ data: { permission, surveyId: survey, teamId, workspaceId } });

const userSurveys = async (userId: string): Promise<string[]> =>
  (await prisma.surveyUserCollaborator.findMany({ where: { userId }, select: { surveyId: true } }))
    .map((row) => row.surveyId)
    .sort();

const removeTeamUser = (teamId: string, userId: string) =>
  prisma.teamUser.delete({ where: { teamId_userId: { teamId, userId } } });

const setRole = (userId: string, role: OrganizationRole) =>
  prisma.membership.update({
    where: { userId_organizationId: { organizationId, userId } },
    data: { role },
  });

beforeEach(async () => {
  await resetDb();
  organizationId = (await prisma.organization.create({ data: { name: "Collaborators" } })).id;
  const workspace = (name: string) => prisma.workspace.create({ data: { name, organizationId } });
  workspaceId = (await workspace("Main")).id;
  otherWorkspaceId = (await workspace("Other")).id;
  const survey = (name: string, id: string, visibility: "restricted" | "workspace") =>
    prisma.survey.create({ data: { name, visibility, workspaceId: id } });
  surveyId = (await survey("Restricted", workspaceId, "restricted")).id;
  visibleSurveyId = (await survey("Visible", workspaceId, "workspace")).id;
  otherSurveyId = (await survey("Elsewhere", otherWorkspaceId, "restricted")).id;
});

describe("a team that loses the workspace", () => {
  test("stops collaborating on every survey there, and re-adding it restores nothing", async () => {
    const teamId = await seedTeam("Mortgages", [workspaceId], []);
    await addTeam(teamId);
    await addTeam(teamId, visibleSurveyId);

    await prisma.workspaceTeam.delete({ where: { workspaceId_teamId: { teamId, workspaceId } } });
    await prisma.workspaceTeam.create({ data: { permission: "manage", teamId, workspaceId } });

    expect(await prisma.surveyTeamCollaborator.count()).toBe(0);
  });

  test("keeps its stored level through a downgrade", async () => {
    const teamId = await seedTeam("Mortgages", [workspaceId], []);
    await addTeam(teamId);

    for (const permission of ["manage", "read"] as const) {
      await prisma.workspaceTeam.update({
        where: { workspaceId_teamId: { teamId, workspaceId } },
        data: { permission },
      });
    }

    expect(await prisma.surveyTeamCollaborator.findMany()).toMatchObject([{ permission: "write", teamId }]);
  });

  test("can't be added without access to the survey's workspace", async () => {
    const teamId = await seedTeam("Elsewhere", [otherWorkspaceId], []);

    await expect(addTeam(teamId)).rejects.toMatchObject({ code: "P2003" });
  });
});

describe("a member who loses their last route to the workspace", () => {
  test.each([
    ["leaves the team", (teamId: string, userId: string) => removeTeamUser(teamId, userId)],
    ["the team is deleted", (teamId: string) => prisma.team.delete({ where: { id: teamId } })],
    [
      "the team loses the workspace",
      (teamId: string) =>
        prisma.workspaceTeam.delete({ where: { workspaceId_teamId: { teamId, workspaceId } } }),
    ],
    [
      "leaves the organization",
      (_teamId: string, userId: string) =>
        prisma.membership.delete({ where: { userId_organizationId: { organizationId, userId } } }),
    ],
    ["becomes Billing", (_teamId: string, userId: string) => setRole(userId, "billing")],
    ["becomes a Dashboard viewer", (_teamId: string, userId: string) => setRole(userId, "dashboard_viewer")],
  ])("is removed from every survey there when: %s", async (_label, lose) => {
    const [userId, colleagueId] = [await seedMember("lee"), await seedMember("colleague")];
    const teamId = await seedTeam("Mortgages", [workspaceId], [userId]);
    await seedTeam("Elsewhere", [otherWorkspaceId], [userId]);
    await seedTeam("Colleagues", [workspaceId], [colleagueId]);
    await addUser(userId);
    await addUser(userId, visibleSurveyId, "read");
    await addUser(userId, otherSurveyId);
    await addUser(colleagueId);

    await lose(teamId, userId);

    // The other workspace's entry goes only with a change that ends access to every workspace.
    const membership = await prisma.membership.findFirst({ where: { userId } });
    expect(await userSurveys(userId)).toEqual(membership?.role === "member" ? [otherSurveyId] : []);
    expect(await userSurveys(colleagueId)).toEqual([surveyId]);
  });

  test("keeps the entries while another team still gives access, and loses them with that one", async () => {
    const userId = await seedMember("alice");
    const [first, second] = [
      await seedTeam("A", [workspaceId], [userId]),
      await seedTeam("B", [workspaceId], [userId]),
    ];
    await addUser(userId);

    await removeTeamUser(first, userId);
    expect(await userSurveys(userId)).toEqual([surveyId]);
    await removeTeamUser(second, userId);
    expect(await userSurveys(userId)).toEqual([]);

    // Rejoining gives nothing back.
    await prisma.teamUser.create({ data: { role: "contributor", teamId: first, userId } });
    expect(await userSurveys(userId)).toEqual([]);
  });

  test("a Manager keeps the entries without a team, and loses them when demoted", async () => {
    const userId = await seedMember("max");
    const teamId = await seedTeam("A", [workspaceId], [userId]);
    await addUser(userId);

    await setRole(userId, "manager");
    await removeTeamUser(teamId, userId);
    expect(await userSurveys(userId)).toEqual([surveyId]);

    await setRole(userId, "member");
    expect(await userSurveys(userId)).toEqual([]);
  });

  test("deactivation, a lower workspace level and a demotion with a team left remove nothing", async () => {
    const userId = await seedMember("sam", "manager");
    const teamId = await seedTeam("A", [workspaceId], [userId]);
    await addUser(userId);

    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
    await prisma.workspaceTeam.update({
      where: { workspaceId_teamId: { teamId, workspaceId } },
      data: { permission: "read" },
    });
    await setRole(userId, "member");

    expect(await userSurveys(userId)).toEqual([surveyId]);
  });

  test("can't be added without a route", async () => {
    const outsider = await seedMember("outsider");

    await expect(addUser(outsider)).rejects.toMatchObject({ code: "P2003" });
    expect(await userSurveys(outsider)).toEqual([]);
  });
});

/** Holds a transaction open after its write, so a second one has to meet it halfway. */
const holdOpen = (
  write: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<unknown>
) => {
  let release = (): void => undefined;
  let written = (): void => undefined;
  const isWritten = new Promise<void>((resolve) => (written = resolve));
  const isReleased = new Promise<void>((resolve) => (release = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await write(tx);
      written();
      await isReleased;
    },
    { timeout: 20_000 }
  );
  return { done, isWritten, release };
};

/** Resolves once some backend waits on a lock: the second transaction has reached the first's. */
const untilBlocked = async (): Promise<void> => {
  await expect
    .poll(
      async () => {
        const [row] = await prisma.$queryRaw<Array<{ waiting: bigint }>>`
          SELECT COUNT(*) AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        return Number(row?.waiting);
      },
      { timeout: 10_000 }
    )
    .toBeGreaterThan(0);
};

describe("concurrent changes", () => {
  test("two transactions that each remove one of the last two routes leave no entry", async () => {
    const userId = await seedMember("alice");
    const [first, second] = [
      await seedTeam("A", [workspaceId], [userId]),
      await seedTeam("B", [workspaceId], [userId]),
    ];
    await addUser(userId);

    const one = holdOpen((tx) => tx.teamUser.delete({ where: { teamId_userId: { teamId: first, userId } } }));
    await one.isWritten;
    const two = prisma.$transaction((tx) =>
      tx.workspaceTeam.delete({ where: { workspaceId_teamId: { teamId: second, workspaceId } } })
    );
    await untilBlocked();
    one.release();
    await Promise.all([one.done, two]);

    expect(await userSurveys(userId)).toEqual([]);
  });

  test("a member added while they lose their last route is not left behind", async () => {
    const userId = await seedMember("lee");
    const teamId = await seedTeam("A", [workspaceId], [userId]);

    // Added first: the removal waits, then sees the entry.
    const adding = holdOpen((tx) =>
      tx.surveyUserCollaborator.create({ data: { surveyId, userId, workspaceId } })
    );
    await adding.isWritten;
    const removal = removeTeamUser(teamId, userId).then(() => undefined);
    await untilBlocked();
    adding.release();
    await Promise.all([adding.done, removal]);
    expect(await userSurveys(userId)).toEqual([]);

    // Removed first: the add waits, then finds no route.
    await prisma.teamUser.create({ data: { role: "contributor", teamId, userId } });
    const removing = holdOpen((tx) => tx.teamUser.delete({ where: { teamId_userId: { teamId, userId } } }));
    await removing.isWritten;
    const added = addUser(userId).then(
      () => "added",
      (error: { code?: string }) => error.code
    );
    await untilBlocked();
    removing.release();
    await removing.done;
    expect(await added).toBe("P2003");
    expect(await userSurveys(userId)).toEqual([]);
  });
});

describe("the version of a survey that loses a collaborator with the workspace", () => {
  const settle = async (id: string, version: number) => {
    await prisma.survey.update({
      where: { id },
      data: { visibilityProjectedVersion: version, visibilityVersion: version },
    });
  };
  const versions = (id: string) =>
    prisma.survey.findUniqueOrThrow({
      where: { id },
      select: { visibilityPending: true, visibilityProjectedVersion: true, visibilityVersion: true },
    });
  const loseTeam = (teamId: string) =>
    prisma.workspaceTeam.delete({ where: { workspaceId_teamId: { teamId, workspaceId } } });

  test("a Restricted survey waits for the graph, and one visible to the workspace stays visible", async () => {
    const userId = await seedMember("lee");
    const teamId = await seedTeam("A", [workspaceId], [userId]);
    for (const survey of [surveyId, visibleSurveyId]) {
      await settle(survey, 3);
      await addUser(userId, survey);
    }
    await settle(otherSurveyId, 3);
    const { updatedAt } = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } });

    await removeTeamUser(teamId, userId);

    expect(await versions(surveyId)).toEqual({
      visibilityPending: true,
      visibilityProjectedVersion: 3,
      visibilityVersion: 4,
    });
    expect(await versions(visibleSurveyId)).toEqual({
      visibilityPending: false,
      visibilityProjectedVersion: 4,
      visibilityVersion: 4,
    });
    expect(await versions(otherSurveyId)).toMatchObject({ visibilityVersion: 3 });
    expect(await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } })).toMatchObject({ updatedAt });
  });

  test("a visible survey with a change in flight stays pending", async () => {
    const teamId = await seedTeam("A", [workspaceId], []);
    await settle(visibleSurveyId, 3);
    await prisma.survey.update({ where: { id: visibleSurveyId }, data: { visibilityVersion: 4 } });
    await addTeam(teamId, visibleSurveyId);

    await loseTeam(teamId);

    expect(await versions(visibleSurveyId)).toEqual({
      visibilityPending: true,
      visibilityProjectedVersion: 3,
      visibilityVersion: 5,
    });
  });

  test("a team that loses the workspace raises it, and one an owner takes off the list does not", async () => {
    const [lost, removed] = [await seedTeam("A", [workspaceId], []), await seedTeam("B", [workspaceId], [])];
    const userId = await seedMember("max", "manager");
    await settle(surveyId, 3);
    await addTeam(lost);
    await addTeam(removed);
    await addUser(userId);

    // The save that removes someone raises the version itself.
    await prisma.surveyTeamCollaborator.deleteMany({ where: { surveyId, teamId: removed } });
    await prisma.surveyUserCollaborator.deleteMany({ where: { surveyId, userId } });
    expect(await versions(surveyId)).toMatchObject({ visibilityVersion: 3 });

    await loseTeam(lost);
    expect(await versions(surveyId)).toMatchObject({ visibilityPending: true, visibilityVersion: 4 });
  });

  test("deleting a workspace, a team or an account with collaborators still works", async () => {
    const userId = await seedMember("lee");
    const teamId = await seedTeam("A", [workspaceId, otherWorkspaceId], [userId]);
    await addTeam(teamId);
    await addUser(userId);
    await addUser(userId, otherSurveyId);

    await prisma.workspace.delete({ where: { id: workspaceId } });
    await prisma.team.delete({ where: { id: teamId } });
    await prisma.user.delete({ where: { id: userId } });

    expect(await prisma.surveyUserCollaborator.count()).toBe(0);
    expect(await prisma.surveyTeamCollaborator.count()).toBe(0);
  });
});

describe("the outbox events of a collaborator change", () => {
  const surveyEvents = async () => (await outboxRows()).filter(({ targetType }) => targetType === "survey");
  const event = (isRevocation: boolean) => ({
    isRevocation,
    primaryId: surveyId,
    secondaryId: null,
    targetType: "survey",
  });

  test("only taking access away on a survey that stays is a revocation", async () => {
    const userId = await seedMember("lee");
    const teamId = await seedTeam("A", [workspaceId], [userId]);
    const team = { surveyId_teamId: { surveyId, teamId } };
    const steps: ReadonlyArray<readonly [() => Promise<unknown>, boolean]> = [
      [() => addTeam(teamId, surveyId, "read"), false],
      [() => prisma.surveyTeamCollaborator.update({ where: team, data: { permission: "write" } }), false],
      [() => prisma.surveyTeamCollaborator.update({ where: team, data: { permission: "read" } }), true],
      [() => prisma.surveyTeamCollaborator.delete({ where: team }), true],
      [() => addUser(userId), false],
      [
        () => prisma.surveyUserCollaborator.delete({ where: { surveyId_userId: { surveyId, userId } } }),
        true,
      ],
      [() => addUser(userId), false],
      // Lost with the workspace: the access that caps it is revoked by its own event.
      [() => removeTeamUser(teamId, userId), false],
    ];
    for (const [step, isRevocation] of steps) {
      await clearOutbox();
      await step();
      expect(await surveyEvents()).toEqual([event(isRevocation)]);
    }
  });

  test("a deleted survey takes its collaborators along without a revocation", async () => {
    const userId = await seedMember("lee");
    await addTeam(await seedTeam("A", [workspaceId], [userId]));
    await addUser(userId);
    await clearOutbox();

    await prisma.survey.delete({ where: { id: surveyId } });

    expect(await surveyEvents()).toEqual([event(false), event(false), event(false)]);
  });
});

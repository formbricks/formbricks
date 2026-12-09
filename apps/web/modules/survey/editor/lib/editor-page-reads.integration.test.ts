import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { getTeamMemberDetails } from "@/modules/survey/editor/lib/team";
import { getResponseCountsBySurveyId } from "@/modules/survey/lib/response";

/**
 * The two reads ENG-3793 rewrote for the survey editor page, against real Postgres. The unit suites
 * prove which query is sent; only Postgres decides which rows the `teamUsers` relation filter returns
 * and what the grouped count adds up to.
 */

describe("survey editor page reads", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Editor Org" } })).id;
  }, 120_000);

  const createUser = (name: string) =>
    prisma.user.create({ data: { name, email: `${name.toLowerCase()}@example.com` }, select: { id: true } });

  const createTeam = async (name: string, userIds: string[]) => {
    const team = await prisma.team.create({ data: { name, organizationId }, select: { id: true } });
    await prisma.teamUser.createMany({
      data: userIds.map((userId) => ({ teamId: team.id, userId, role: "contributor" as const })),
    });
    return team.id;
  };

  test("reads the members of every given team once, and nobody outside them", async () => {
    const ada = await createUser("Ada");
    const grace = await createUser("Grace");
    const linus = await createUser("Linus");
    const outsider = await createUser("Outsider");

    const teamIds = [
      await createTeam("One", [ada.id, grace.id]),
      await createTeam("Two", [grace.id, linus.id]),
    ];
    await createTeam("Elsewhere", [outsider.id]);

    const members = await getTeamMemberDetails(teamIds);

    expect(members.map((member) => member.email).sort()).toEqual([
      "ada@example.com",
      "grace@example.com",
      "linus@example.com",
    ]);
    expect(members.find((member) => member.email === "ada@example.com")).toEqual({
      email: "ada@example.com",
      name: "Ada",
    });
  });

  test("returns no one for teams without members", async () => {
    const teamId = await createTeam("Empty", []);
    expect(await getTeamMemberDetails([teamId])).toEqual([]);
  });

  test("counts every response and the finished ones in one grouped read", async () => {
    const workspace = await prisma.workspace.create({ data: { name: "Editor Workspace", organizationId } });
    const createSurvey = (name: string) =>
      prisma.survey.create({ data: { name, workspaceId: workspace.id }, select: { id: true } });
    const survey = await createSurvey("Counted");
    const other = await createSurvey("Other");

    await prisma.response.createMany({
      data: [
        { surveyId: survey.id, finished: true, data: {} },
        { surveyId: survey.id, finished: true, data: {} },
        { surveyId: survey.id, finished: false, data: {} },
        { surveyId: other.id, finished: true, data: {} },
      ],
    });

    expect(await getResponseCountsBySurveyId(survey.id)).toEqual({
      responseCount: 3,
      finishedResponseCount: 2,
    });
    expect(await getResponseCountsBySurveyId((await createSurvey("Empty")).id)).toEqual({
      responseCount: 0,
      finishedResponseCount: 0,
    });
  });
});

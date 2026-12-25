import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { getV3SurveyListPage } from "@/app/api/v3/surveys/lib/operations";
import { parseV3SurveysListQuery } from "@/app/api/v3/surveys/parse-v3-surveys-list-query";
import { resolveV3SurveyVisibilityContext } from "@/app/api/v3/surveys/visibility-context";
import { type TApiOwner, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { sessionOf } from "@/integration/dashboards-fixture";
import { countQueriesCold, expectFlatQueryCount, freezeMonotonicClock } from "@/integration/query-count";
import { resetDb } from "@/integration/reset-db";

freezeMonotonicClock();

/**
 * The survey list must not read per row (ENG-3802): a page of 50 surveys costs the same statements as a
 * page of 5. Each survey has a creator, an owner, responses and four
 * collaborators, the relations the list item reads.
 * Measured with both counts asked for, as the list's first page asks.
 */

/** Every survey shared with two teams and two people, one more than a row names. */
const shareSurveys = async (owner: TApiOwner, surveyIds: string[]): Promise<void> => {
  const { organizationId, workspaceId } = owner;
  const teams = await Promise.all(
    ["Compliance", "Mortgages"].map(async (name) => {
      const team = await prisma.team.create({ data: { name, organizationId } });
      await prisma.workspaceTeam.create({ data: { permission: "read", teamId: team.id, workspaceId } });
      return team.id;
    })
  );
  const people = await Promise.all(
    ["Ada", "Lee"].map(async (name) => {
      const user = await prisma.user.create({ data: { name, email: `${name}-${workspaceId}@example.com` } });
      await prisma.membership.create({
        data: { accepted: true, organizationId, role: "member", userId: user.id },
      });
      await prisma.teamUser.create({ data: { role: "contributor", teamId: teams[0], userId: user.id } });
      return user.id;
    })
  );
  const permission = "read" as const;
  await prisma.surveyTeamCollaborator.createMany({
    data: surveyIds.flatMap((surveyId) =>
      teams.map((teamId) => ({ permission, surveyId, teamId, workspaceId }))
    ),
  });
  await prisma.surveyUserCollaborator.createMany({
    data: surveyIds.flatMap((surveyId) =>
      people.map((userId) => ({ permission, surveyId, userId, workspaceId }))
    ),
  });
};

const seedSurveys = async (owner: TApiOwner, count: number): Promise<string[]> => {
  const ids = Array.from({ length: count }, (_, index) => `${owner.workspaceId}s${index}`);
  await prisma.survey.createMany({
    data: ids.map((id, index) => ({
      id,
      name: `Survey ${index}`,
      type: "link",
      status: index % 2 === 0 ? "inProgress" : "completed",
      workspaceId: owner.workspaceId,
      createdBy: owner.userId,
      ownerId: owner.userId,
    })),
  });
  await prisma.response.createMany({
    data: ids.flatMap((surveyId) => [
      { surveyId, finished: true, data: {} },
      { surveyId, finished: false, data: {} },
    ]),
  });
  await shareSurveys(owner, ids);
  await synchronizeAuthzedIntegrationFixture();
  return ids;
};

const readPage = async (owner: TApiOwner) => {
  const authentication = sessionOf(owner.userId);
  const query = parseV3SurveysListQuery(
    new URLSearchParams({ workspaceId: owner.workspaceId, limit: "100", includeTotalCount: "true" })
  );
  if (!query.ok) throw new Error(JSON.stringify(query.invalid_params));
  const { actorContext } = await resolveV3SurveyVisibilityContext(authentication, owner.organizationId);
  return getV3SurveyListPage({
    workspaceId: owner.workspaceId,
    query,
    authentication,
    actorContext,
    log: logger.withContext({ workspaceId: owner.workspaceId }),
  });
};

describe("survey list query count", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("is the same for 5 and 50 surveys on one page", async () => {
    const small = await seedOwner("small");
    const smallIds = await seedSurveys(small, 5);
    const large = await seedOwner("large");
    const largeIds = await seedSurveys(large, 50);

    const five = await countQueriesCold(() => readPage(small));
    const fifty = await countQueriesCold(() => readPage(large));

    expect(five.result.surveys.map(({ id }) => id).sort()).toEqual([...smallIds].sort());
    expect(fifty.result.surveys.map(({ id }) => id).sort()).toEqual([...largeIds].sort());
    expect(fifty.result.meta.totalCount).toBe(50);
    expect(
      fifty.result.surveys.every(
        (survey) => survey.responseCount === 2 && survey.completedResponseCount === 1
      )
    ).toBe(true);
    expect(fifty.result.surveys.map(({ collaborators }) => collaborators)).toEqual(
      largeIds.map(() => ({ names: ["Compliance", "Mortgages", "Ada"], total: 4 }))
    );
    expectFlatQueryCount("survey list", ["five", five], ["fifty", fifty]);
  });
});

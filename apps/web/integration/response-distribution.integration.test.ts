import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TResponseFilterCriteria } from "@formbricks/types/responses";
import { getSurveyLinkId } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { getResponseCountBySurveyId, getResponseWithQuotas, getResponses } from "@/lib/response/service";
import { getSurveyDistributionOptions } from "@/modules/distributions/lib/response-distribution";

/**
 * The Responses page's distribution (ENG-8347) against real Postgres: the filter, and the name each
 * response shows. A response with no distribution on a link survey counts under its Survey link
 * (ADR 0113), so the filter has to match a NULL column, which only a real database settles.
 */

/** Responses by what they stand for, so assertions read as names rather than cuids. */
let idsByName: Map<string, string>;
let surveyId: string;
let ids: { surveyLink: string; newsletter: string; qrCode: string };

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "Distribution Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Distribution Workspace", organizationId: organization.id },
  });
  // A link survey gets its Survey link from the `distribution_survey_link` trigger.
  const survey = await prisma.survey.create({
    data: { name: "Distribution Survey", type: "link", status: "inProgress", workspaceId: workspace.id },
    select: { id: true },
  });
  surveyId = survey.id;
  const addLink = async (name: string) =>
    (
      await prisma.distribution.create({
        data: { name, type: "link", status: "active", surveyId, workspaceId: workspace.id },
        select: { id: true },
      })
    ).id;
  ids = {
    surveyLink: await getSurveyLinkId(surveyId),
    newsletter: await addLink("Newsletter"),
    qrCode: await addLink("QR code"),
  };

  const seeds: { name: string; distributionId: string | null; finished: boolean }[] = [
    { name: "survey link", distributionId: ids.surveyLink, finished: true },
    // Made before distributions, or by a client that sent none: counts under the Survey link.
    { name: "no distribution", distributionId: null, finished: true },
    { name: "newsletter finished", distributionId: ids.newsletter, finished: true },
    { name: "newsletter partial", distributionId: ids.newsletter, finished: false },
    { name: "qr code", distributionId: ids.qrCode, finished: true },
  ];
  idsByName = new Map();
  for (const { name, distributionId, finished } of seeds) {
    const response = await prisma.response.create({
      data: { surveyId, finished, data: {}, distributionId },
      select: { id: true },
    });
    idsByName.set(name, response.id);
  }
};

/** Names of the responses the filter selects; the count must agree with the list. */
const matchingNames = async (filterCriteria: TResponseFilterCriteria): Promise<string[]> => {
  const [rows, count] = await Promise.all([
    getResponses(surveyId, 100, 0, filterCriteria),
    getResponseCountBySurveyId(surveyId, filterCriteria),
  ]);
  expect(count).toBe(rows.length);
  const nameById = new Map([...idsByName].map(([name, id]) => [id, name]));
  return rows.map((row) => nameById.get(row.id) ?? row.id).sort((a, b) => a.localeCompare(b));
};

beforeEach(async () => {
  await resetDb();
  await seed();
});

describe("filtering responses by distribution", () => {
  test("offers the survey's distributions, the Survey link first", async () => {
    expect(await getSurveyDistributionOptions(surveyId)).toEqual([
      { id: ids.surveyLink, name: "Survey link" },
      { id: ids.newsletter, name: "Newsletter" },
      { id: ids.qrCode, name: "QR code" },
    ]);
  });

  test("one distribution returns only its responses", async () => {
    expect(await matchingNames({ distribution: { op: "in", value: [ids.newsletter] } })).toEqual([
      "newsletter finished",
      "newsletter partial",
    ]);
  });

  test("the Survey link also returns the responses that carry no distribution", async () => {
    expect(await matchingNames({ distribution: { op: "equals", value: ids.surveyLink } })).toEqual([
      "no distribution",
      "survey link",
    ]);
  });

  test("is not a Link keeps the responses that carry no distribution", async () => {
    // A NOT over a NULL column drops the row in SQL; these still came through the Survey link.
    expect(await matchingNames({ distribution: { op: "notEquals", value: ids.newsletter } })).toEqual([
      "no distribution",
      "qr code",
      "survey link",
    ]);
  });

  test("is not the Survey link leaves the responses that carry no distribution out too", async () => {
    expect(await matchingNames({ distribution: { op: "notEquals", value: ids.surveyLink } })).toEqual([
      "newsletter finished",
      "newsletter partial",
      "qr code",
    ]);
  });

  test("several distributions return the responses of any of them", async () => {
    expect(await matchingNames({ distribution: { op: "in", value: [ids.qrCode, ids.surveyLink] } })).toEqual([
      "no distribution",
      "qr code",
      "survey link",
    ]);
  });

  test("combines with the other filters", async () => {
    expect(
      await matchingNames({ finished: true, distribution: { op: "in", value: [ids.newsletter] } })
    ).toEqual(["newsletter finished"]);
  });
});

describe("the distribution a response shows", () => {
  const shownNames = (
    responses: { id: string; distribution?: { id: string; name: string } | null }[]
  ): Record<string, string | null> => {
    const nameById = new Map<string, string>([...idsByName].map(([name, id]) => [id, name]));
    return Object.fromEntries(
      responses.map((response): [string, string | null] => [
        nameById.get(response.id) ?? response.id,
        response.distribution?.name ?? null,
      ])
    );
  };

  test("each response on the Responses page names its distribution, the Survey link when it has none", async () => {
    const responses = await getResponses(surveyId, 100, 0, undefined, undefined, { withDistribution: true });

    expect(shownNames(responses)).toEqual({
      "survey link": "Survey link",
      "no distribution": "Survey link",
      "newsletter finished": "Newsletter",
      "newsletter partial": "Newsletter",
      "qr code": "QR code",
    });
  });

  test("a renamed distribution shows its new name", async () => {
    await prisma.distribution.update({ where: { id: ids.newsletter }, data: { name: "Spring newsletter" } });

    const card = await getResponseWithQuotas(idsByName.get("newsletter finished")!);
    expect(card?.distribution).toEqual({ id: ids.newsletter, name: "Spring newsletter" });
  });

  test("the response card names the Survey link for a response with no distribution", async () => {
    const card = await getResponseWithQuotas(idsByName.get("no distribution")!);
    expect(card?.distribution).toEqual({ id: ids.surveyLink, name: "Survey link" });
  });

  test("an app survey's response names no distribution", async () => {
    const { workspaceId } = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { workspaceId: true },
    });
    const appSurvey = await prisma.survey.create({
      data: { name: "App Survey", type: "app", status: "inProgress", workspaceId },
      select: { id: true },
    });
    const appResponse = await prisma.response.create({
      data: { surveyId: appSurvey.id, finished: true, data: {} },
      select: { id: true },
    });

    const [listed] = await getResponses(appSurvey.id, 10, 0, undefined, undefined, {
      withDistribution: true,
    });
    expect(listed.distribution).toBeNull();
    expect((await getResponseWithQuotas(appResponse.id))?.distribution).toBeNull();
  });
});

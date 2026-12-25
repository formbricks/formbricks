import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { getDistributionResponseShares, getDistributionTimeSeries } from "./stats";

/**
 * A distribution's numbers on its page and its share on the list (spec "Numbers"), read from the stored
 * displays and responses.
 */

beforeEach(async () => {
  await resetDb();
});

const DAY_1 = new Date("2026-12-01T08:00:00.000Z");
const DAY_2 = new Date("2026-12-02T23:59:00.000Z");
const RANGE = { from: "2026-12-01", to: "2026-12-02" };

const seed = async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const surveyLink = await prisma.distribution.findFirstOrThrow({
    where: { surveyId, isSurveyLink: true },
    select: { id: true, isSurveyLink: true, type: true },
  });
  const addDistribution = (type: "link" | "social_post", name: string) =>
    prisma.distribution.create({
      data: { surveyId, workspaceId, type, name, status: "active" },
      select: { id: true, isSurveyLink: true, type: true },
    });
  return { surveyId, surveyLink, addDistribution };
};

const open = (
  surveyId: string,
  distributionId: string | null,
  createdAt: Date,
  response?: { finished: boolean; source?: string },
  source?: string
) =>
  prisma.display.create({
    data: {
      surveyId,
      distributionId,
      createdAt,
      source: source ?? response?.source ?? null,
      ...(response && {
        response: {
          create: {
            surveyId,
            distributionId,
            createdAt,
            finished: response.finished,
            data: {},
            meta: response.source ? { source: response.source } : {},
          },
        },
      }),
    },
  });

describe("getDistributionTimeSeries", () => {
  test("counts the Survey link's rows from before distributions, per UTC day", async () => {
    const { surveyId, surveyLink } = await seed();
    await open(surveyId, null, DAY_1, { finished: true });
    await open(surveyId, surveyLink.id, DAY_1);
    await open(surveyId, surveyLink.id, DAY_2, { finished: false });

    const series = await getDistributionTimeSeries({
      survey: { id: surveyId, type: "link" },
      distribution: surveyLink,
      range: RANGE,
    });

    expect(series.days).toEqual([
      { date: "2026-12-01", opens: 2, responses: 1, completedResponses: 1, completionRate: 50 },
      { date: "2026-12-02", opens: 1, responses: 1, completedResponses: 0, completionRate: 0 },
    ]);
    expect(series.networks).toBeNull();
  });

  test("counts only its own rows for another Link, and only inside the range", async () => {
    const { surveyId, addDistribution } = await seed();
    const link = await addDistribution("link", "Newsletter");
    await open(surveyId, null, DAY_1, { finished: true });
    await open(surveyId, link.id, DAY_1, { finished: true });
    await open(surveyId, link.id, new Date("2026-12-03T00:00:00.000Z"), { finished: true });

    const series = await getDistributionTimeSeries({
      survey: { id: surveyId, type: "link" },
      distribution: link,
      range: RANGE,
    });

    expect(series.totals).toEqual({ opens: 1, responses: 1, completedResponses: 1, completionRate: 100 });
  });

  test("splits a Social post's opens and responses by network, old opens untagged", async () => {
    const { surveyId, addDistribution } = await seed();
    const post = await addDistribution("social_post", "Launch post");
    await open(surveyId, post.id, DAY_1, { finished: true, source: "linkedin" });
    await open(surveyId, post.id, DAY_1, undefined, "linkedin");
    await open(surveyId, post.id, DAY_2, { finished: true, source: "newsletter" });
    await open(surveyId, post.id, DAY_2);

    const series = await getDistributionTimeSeries({
      survey: { id: surveyId, type: "link" },
      distribution: post,
      range: RANGE,
    });

    expect(series.networks).toEqual([
      { network: "linkedin", opens: 2, responses: 1 },
      { network: "threads", opens: 0, responses: 0 },
      { network: "facebook", opens: 0, responses: 0 },
      { network: "reddit", opens: 0, responses: 0 },
      { network: "x", opens: 0, responses: 0 },
      { network: null, opens: 2, responses: 1 },
    ]);
  });
});

describe("getDistributionResponseShares", () => {
  test("gives every distribution its share, the Survey link's including responses naming none", async () => {
    const { surveyId, surveyLink, addDistribution } = await seed();
    const link = await addDistribution("link", "Newsletter");
    const unused = await addDistribution("link", "Unused");
    await open(surveyId, null, DAY_1, { finished: true });
    await open(surveyId, surveyLink.id, DAY_1, { finished: true });
    await open(surveyId, link.id, DAY_1, { finished: false });

    const shares = await getDistributionResponseShares({ id: surveyId, type: "link" });

    expect(shares).toEqual(
      new Map([
        [surveyLink.id, 66.7],
        [link.id, 33.3],
        [unused.id, 0],
      ])
    );
  });
});

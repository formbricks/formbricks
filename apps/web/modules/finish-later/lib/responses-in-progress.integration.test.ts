import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import { getSurveyLinkId, seedDistribution, setDistributionStatus } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { type TInviteFixture, seedInvite, seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { hasResponseInProgress } from "./responses-in-progress";

/** Which responses the delete warning counts as in progress (ADR 0125), against real Postgres. */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const ON: TFinishLater = { enabled: true, duration: "1w" };
const OFF: TFinishLater = { enabled: false, duration: "1w" };

const ago = (ms: number) => new Date(Date.now() - ms);

let fixture: TInviteFixture;
let keys = 0;

/** An unfinished response with a key, last answered and changed an hour ago, unless `data` says otherwise. */
const seed = async (
  data: {
    distributionId?: string;
    inviteId?: string;
    finished?: boolean;
    lastAnsweredAt?: Date | null;
    updatedAt?: Date;
    continueKeyHash?: string | null;
  } = {}
): Promise<string> => {
  keys += 1;
  const { id } = await prisma.response.create({
    data: {
      surveyId: fixture.surveyId,
      finished: false,
      lastAnsweredAt: ago(60 * MINUTE),
      updatedAt: ago(60 * MINUTE),
      continueKeyHash: `hash-${keys}`,
      ...data,
    },
    select: { id: true },
  });
  return id;
};

const isInProgress = (...responseIds: string[]) =>
  hasResponseInProgress({ surveyId: fixture.surveyId, responseIds });

const setSurvey = (data: Parameters<typeof prisma.survey.update>[0]["data"]) =>
  prisma.survey.update({ where: { id: fixture.surveyId }, data, select: { id: true } });

const setFinishLater = (id: string, finishLater: TFinishLater) =>
  prisma.distribution.update({ where: { id }, data: { finishLater } });

beforeEach(async () => {
  await resetDb();
  fixture = await seedInviteSurvey();
});

describe("a survey link's response with Finish later", () => {
  test("counts until it is finished or its time runs out, however recently a teammate changed it", async () => {
    const distributionId = await seedDistribution(fixture);
    await setFinishLater(distributionId, ON);
    const justChanged = new Date();

    expect(await isInProgress(await seed({ distributionId }))).toBe(true);
    expect(await isInProgress(await seed({ distributionId, finished: true }))).toBe(false);
    expect(
      await isInProgress(
        await seed({ distributionId, lastAnsweredAt: ago(7 * DAY + MINUTE), updatedAt: justChanged })
      )
    ).toBe(false);
  });

  test("counts only while the survey and its own distribution are open to it", async () => {
    const distributionId = await seedDistribution(fixture);
    await setFinishLater(distributionId, ON);
    const id = await seed({ distributionId });

    await setDistributionStatus(distributionId, "paused");
    expect(await isInProgress(id)).toBe(false);
    await setDistributionStatus(distributionId, "active");

    await prisma.distribution.update({ where: { id: distributionId }, data: { access: "invite_only" } });
    expect(await isInProgress(id)).toBe(false);
    await prisma.distribution.update({ where: { id: distributionId }, data: { access: "anyone" } });

    await setSurvey({ status: "paused" });
    expect(await isInProgress(id)).toBe(false);
    await setSurvey({ status: "inProgress" });
    expect(await isInProgress(id)).toBe(true);
  });
});

describe("a response without Finish later", () => {
  test("counts for five minutes after its last change when the setting is off", async () => {
    const distributionId = await seedDistribution(fixture);
    await setFinishLater(distributionId, OFF);

    expect(await isInProgress(await seed({ distributionId, updatedAt: ago(4 * MINUTE) }))).toBe(true);
    expect(await isInProgress(await seed({ distributionId, updatedAt: ago(6 * MINUTE) }))).toBe(false);
    expect(await isInProgress(await seed({ distributionId, updatedAt: new Date(), finished: true }))).toBe(
      false
    );
  });

  test("a response no browser has a key for follows the five minutes, also with the setting on", async () => {
    const distributionId = await seedDistribution(fixture);
    await setFinishLater(distributionId, ON);
    const keyless = { distributionId, continueKeyHash: null };

    expect(await isInProgress(await seed({ ...keyless, updatedAt: ago(4 * MINUTE) }))).toBe(true);
    expect(await isInProgress(await seed({ ...keyless, updatedAt: ago(6 * MINUTE) }))).toBe(false);
  });
});

test("a Website & App survey's response follows the survey's own setting", async () => {
  await setSurvey({ type: "app", finishLater: ON });
  const id = await seed();

  expect(await isInProgress(id)).toBe(true);
  await setSurvey({ status: "completed" });
  expect(await isInProgress(id)).toBe(false);
  await setSurvey({ status: "inProgress", finishLater: OFF });
  expect(await isInProgress(id)).toBe(false);
});

describe("a survey invite's response", () => {
  // A long-untouched response on a Link with Finish later off: only the invite can say it is in progress.
  const seedInvited = async (invite: Parameters<typeof seedInvite>[1] = {}) => {
    const { id: inviteId } = await seedInvite(fixture, invite);
    await setFinishLater(await getSurveyLinkId(fixture.surveyId), OFF);
    return seed({ inviteId, continueKeyHash: null, updatedAt: ago(60 * DAY), lastAnsweredAt: ago(60 * DAY) });
  };

  test("counts while the invite's link still opens, whatever the setting", async () => {
    const id = await seedInvited();

    expect(await isInProgress(id)).toBe(true);
    await setDistributionStatus(await getSurveyLinkId(fixture.surveyId), "paused");
    expect(await isInProgress(id)).toBe(false);
  });

  test("doesn't count once the invite is revoked or expired, even just after an answer", async () => {
    const revoked = await seedInvited({ revokedAt: ago(MINUTE) });
    const expired = await seedInvited({ expiresAt: ago(MINUTE) });
    await prisma.response.updateMany({
      where: { id: { in: [revoked, expired] } },
      data: { updatedAt: new Date(), lastAnsweredAt: new Date() },
    });

    expect(await isInProgress(revoked, expired)).toBe(false);
  });
});

test("one response in progress among many is enough, and another survey's never counts", async () => {
  const distributionId = await seedDistribution(fixture);
  await setFinishLater(distributionId, ON);
  const inProgress = await seed({ distributionId });
  const finished = await seed({ distributionId, finished: true });
  const tooOld = await seed({ distributionId, lastAnsweredAt: ago(8 * DAY) });
  const other = await seedInviteSurvey();

  expect(await isInProgress(finished, tooOld, inProgress)).toBe(true);
  expect(await isInProgress(finished, tooOld)).toBe(false);
  expect(await hasResponseInProgress({ surveyId: other.surveyId, responseIds: [inProgress] })).toBe(false);
});

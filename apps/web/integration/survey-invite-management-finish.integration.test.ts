import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { updateResponseWithQuotaEvaluation as updateV1 } from "@/app/api/v1/management/responses/[responseId]/lib/response";
import { getSurveyForV3Write, updateScopedResponse } from "@/app/api/v3/responses/lib/write-service";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  inviteTimestamps,
  seedEndingQuota,
  seedInvite,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { updateResponseWithQuotaEvaluation as updateV2 } from "@/modules/api/v2/management/responses/[responseId]/lib/response";

/**
 * Spec 5.1: every place that marks a response finished also writes its invite's `completedAt`, in the same
 * transaction. The Management API's update paths (v1, v2, v3) finish an invite's response without its
 * token, by a `finished: true` or through a quota that ends the survey. Only the pipeline is stubbed.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(async () => undefined) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
});

/** An invite whose respondent started answering: an unfinished response tied to it. */
const seedStartedInvite = async (fixture: TInviteFixture) => {
  const invite = await seedInvite(fixture, { openedAt: new Date() });
  const response = await prisma.response.create({
    data: { surveyId: fixture.surveyId, inviteId: invite.id, finished: false, data: { [Q.rating]: "Ok" } },
    select: { id: true },
  });
  await prisma.surveyInvite.update({ where: { id: invite.id }, data: { startedAt: new Date() } });
  return { inviteId: invite.id, responseId: response.id };
};

type TFinish = (
  fixture: TInviteFixture,
  responseId: string,
  input: { finished?: boolean; data?: Record<string, string> }
) => Promise<unknown>;

const finishers: Record<string, TFinish> = {
  v1: (fixture, responseId, input) => updateV1(responseId, fixture.surveyId, input),
  v2: (fixture, responseId, input) =>
    // A partial body, as the other finishers take; the v2 route would first parse the full update shape.
    updateV2(
      responseId,
      { workspaceId: fixture.workspaceId, surveyId: fixture.surveyId },
      input as Parameters<typeof updateV2>[2]
    ),
  v3: async (fixture, responseId, input) => {
    const survey = await getSurveyForV3Write(fixture.surveyId);
    if (!survey) throw new Error("fixture survey missing");
    return updateScopedResponse({ responseId, workspaceId: fixture.workspaceId, survey, patch: input });
  },
};

describe.each(Object.entries(finishers))("the %s Management API", (_version, finish) => {
  // ADR 0119: a browser's key must not work again when a finished response is reopened later.
  test("an update that finishes a response ends its continue key, and no other update does", async () => {
    const fixture = await seedInviteSurvey();
    const { id } = await prisma.response.create({
      data: { surveyId: fixture.surveyId, finished: false, data: {}, continueKeyHash: "a".repeat(64) },
      select: { id: true },
    });
    const storedHash = async () =>
      (await prisma.response.findUniqueOrThrow({ where: { id }, select: { continueKeyHash: true } }))
        .continueKeyHash;

    await finish(fixture, id, { data: { [Q.rating]: "Better" } });
    expect(await storedHash()).toBe("a".repeat(64));

    await finish(fixture, id, { finished: true });
    await finish(fixture, id, { finished: false });
    expect(await storedHash()).toBeNull();
  });

  test("an update that finishes an invite's response completes the invite", async () => {
    const fixture = await seedInviteSurvey();
    const { inviteId, responseId } = await seedStartedInvite(fixture);

    await finish(fixture, responseId, { finished: true });

    expect((await inviteTimestamps(inviteId)).completedAt).toBeInstanceOf(Date);
  });

  test("an update that a quota finishes completes the invite", async () => {
    const fixture = await seedInviteSurvey();
    const { inviteId, responseId } = await seedStartedInvite(fixture);
    await seedEndingQuota(fixture);

    await finish(fixture, responseId, { data: { [Q.rating]: "Ok", segment: "vip" } });

    expect((await prisma.response.findUniqueOrThrow({ where: { id: responseId } })).finished).toBe(true);
    expect((await inviteTimestamps(inviteId)).completedAt).toBeInstanceOf(Date);
  });

  test("finishing a revoked invite's response leaves the invite revoked, not completed", async () => {
    const fixture = await seedInviteSurvey();
    const { inviteId, responseId } = await seedStartedInvite(fixture);
    await prisma.surveyInvite.update({ where: { id: inviteId }, data: { revokedAt: new Date() } });

    await finish(fixture, responseId, { finished: true });

    expect((await prisma.response.findUniqueOrThrow({ where: { id: responseId } })).finished).toBe(true);
    const timestamps = await inviteTimestamps(inviteId);
    expect(timestamps.completedAt).toBeNull();
    expect(timestamps.revokedAt).toBeInstanceOf(Date);
  });

  test("an update that leaves the response unfinished leaves the invite started", async () => {
    const fixture = await seedInviteSurvey();
    const { inviteId, responseId } = await seedStartedInvite(fixture);

    await finish(fixture, responseId, { data: { [Q.rating]: "Better" } });

    expect((await inviteTimestamps(inviteId)).completedAt).toBeNull();
  });
});

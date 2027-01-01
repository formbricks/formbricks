import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as postOpen } from "@/app/api/internal/survey-invite-opens/route";
import { putResponseHandler } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/put-response-handler";
import { POST as postResponse } from "@/app/api/v2/client/[workspaceId]/responses/route";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  seedInvite,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { POST as postRestart } from "./route";

/**
 * Restart on a survey invite (ADR 0122) against real Postgres: the answers, and all that was made from them,
 * leave the invite's one response; the response, the invite and its Embedded Data stay and go on.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(() => Promise.resolve()) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_STORAGE_CONFIGURED: true,
}));

const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };
const CROSS_SITE = { "sec-fetch-site": "cross-site", origin: "https://other.example" };
const UPLOAD = "inviteupload000000000001";

const headers = (site: Record<string, string>) => ({ "content-type": "application/json", ...site });

const callInternal = async (route: typeof postRestart, path: string, token: string, site = SAME_ORIGIN) => {
  const response = await route(
    new NextRequest(`http://localhost/api/internal/${path}`, {
      method: "POST",
      headers: headers(site),
      body: JSON.stringify({ token }),
    }),
    { params: Promise.resolve({}) }
  );
  return {
    status: response.status,
    setCookies: response.headers.getSetCookie(),
    body: (await response.json()) as {
      data: { continuedResponse?: unknown; embeddedData?: Record<string, unknown> };
    },
  };
};
const restart = (token: string, site?: typeof SAME_ORIGIN) =>
  callInternal(postRestart, "survey-invite-restarts", token, site);
const open = (token: string) => callInternal(postOpen, "survey-invite-opens", token);

const answer = async (fixture: TInviteFixture, token: string, body: Record<string, unknown> = {}) => {
  const response = await postResponse(
    new NextRequest(`http://localhost/api/v2/client/${fixture.workspaceId}/responses`, {
      method: "POST",
      headers: headers(SAME_ORIGIN),
      body: JSON.stringify({
        surveyId: fixture.surveyId,
        finished: false,
        data: { [Q.rating]: "Fine" },
        inviteToken: token,
        ...body,
      }),
    }),
    { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
  );
  return ((await response.json()) as { data: { id: string } }).data.id;
};

const save = async (
  fixture: TInviteFixture,
  token: string,
  responseId: string,
  body: Record<string, unknown>
) => {
  const { response } = await putResponseHandler({
    req: new NextRequest(`http://localhost/api/v1/client/${fixture.workspaceId}/responses/${responseId}`, {
      method: "PUT",
      headers: headers(SAME_ORIGIN),
      body: JSON.stringify({ inviteToken: token, ...body }),
    }),
    props: { params: Promise.resolve({ workspaceId: fixture.workspaceId, responseId }) },
  });
  return response.status;
};

/** With the private columns, which the client leaves out of a read by default. */
const stored = (id: string) =>
  prisma.response.findUniqueOrThrow({
    where: { id },
    omit: { inviteId: false, notShown: false, calBookings: false, lastAnsweredAt: false },
    include: { quotaLinks: true },
  });

const premiumQuota = (surveyId: string) =>
  prisma.surveyQuota.findFirstOrThrow({
    where: { surveyId, name: "Premium" },
    select: { id: true, screenedInCount: true },
  });

beforeEach(async () => {
  await resetDb();
});

describe("Restart on an invite", () => {
  test("empties the one response and keeps the invite, its Embedded Data and its Display", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { agent: "Kim", segment: "premium" } });
    const display = await prisma.display.create({
      data: { surveyId: fixture.surveyId },
      select: { id: true },
    });
    const id = await answer(fixture, invite.token, { displayId: display.id, language: "de" });
    await prisma.response.update({
      where: { id },
      data: {
        variables: { score: 3 },
        ttc: { [Q.rating]: 1200 },
        notShown: { [Q.comment]: "logic" },
        calBookings: { [Q.comment]: { uid: "x" } },
        endingId: "inviteending000000000001",
        outcome: "lowQuality",
        meta: { source: "mail", choiceIds: { [Q.rating]: ["a"] } },
      },
      select: { id: true },
    });
    const before = await stored(id);
    expect(before.data).toMatchObject({ agent: "Kim", segment: "premium", [Q.rating]: "Fine" });
    expect(before).toMatchObject({ notShown: { [Q.comment]: "logic" }, inviteId: invite.id });

    const restarted = await restart(invite.token);

    expect(restarted.status).toBe(200);
    expect(restarted.setCookies).toEqual([]);
    expect(restarted.body.data.continuedResponse).toEqual({ id, data: {}, ttc: {}, language: null });
    const { [Q.rating]: _answer, ...embeddedData } = before.data as Record<string, unknown>;
    expect(await stored(id)).toMatchObject({
      data: embeddedData,
      variables: {},
      ttc: {},
      meta: { source: "mail" },
      language: null,
      endingId: null,
      notShown: null,
      calBookings: null,
      outcome: null,
      finished: false,
      inviteId: invite.id,
      displayId: display.id,
      createdAt: before.createdAt,
      lastAnsweredAt: before.lastAnsweredAt,
    });
    expect(Object.keys((await stored(id)).data as object)).not.toContain(Q.rating);
  });

  test("a reload shows an empty survey, and the next answers go into the same response", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { agent: "Kim" } });
    const id = await answer(fixture, invite.token);

    await restart(invite.token);

    const reopened = await open(invite.token);
    expect(reopened.body.data.continuedResponse).toEqual({ id, data: {}, ttc: {}, language: null });
    expect(reopened.body.data.embeddedData).toEqual({ agent: "Kim" });

    expect(
      await save(fixture, invite.token, id, {
        finished: true,
        data: { [Q.rating]: "Great", [Q.comment]: "" },
      })
    ).toBe(200);
    expect(await prisma.response.count({ where: { surveyId: fixture.surveyId } })).toBe(1);
    expect(await stored(id)).toMatchObject({ finished: true, data: { agent: "Kim", [Q.rating]: "Great" } });
  });

  test("queues the files of the deleted answers for deletion, and no other file", async () => {
    const fixture = await seedInviteSurvey();
    const survey = await prisma.survey.findUniqueOrThrow({
      where: { id: fixture.surveyId },
      select: { blocks: true },
    });
    const uploadBlock = {
      id: "inviteblock0000000000003",
      name: "Upload",
      elements: [
        {
          id: UPLOAD,
          type: "fileUpload",
          headline: { default: "Photo" },
          required: false,
          allowMultipleFiles: false,
        },
      ],
    };
    await prisma.survey.update({
      where: { id: fixture.surveyId },
      data: { blocks: [...survey.blocks, uploadBlock] as typeof survey.blocks },
      select: { id: true },
    });
    const invite = await seedInvite(fixture, { embeddedData: { agent: "Kim" } });
    const id = await answer(fixture, invite.token);
    const file = (name: string) =>
      `/storage/${fixture.workspaceId}/private/surveys/${fixture.surveyId}/elements/${UPLOAD}/${name}--fid--abc.png`;
    await prisma.response.update({
      where: { id },
      data: { data: { [Q.rating]: "Fine", [UPLOAD]: [file("mine")], agent: file("embedded") } },
      select: { id: true },
    });

    await restart(invite.token);

    const cleanups = await prisma.deletionCleanup.findMany({ select: { kind: true, fileKeys: true } });
    expect(cleanups).toHaveLength(1);
    expect(cleanups[0].fileKeys).toHaveLength(1);
    expect(cleanups[0].fileKeys[0]).toContain("mine--fid--abc.png");
    expect((await stored(id)).data).toEqual({ agent: file("embedded") });
  });

  test("gives back the place the response took in a quota", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { segment: "premium" } });
    const id = await answer(fixture, invite.token);
    const quota = await premiumQuota(fixture.surveyId);
    await prisma.responseQuotaLink.upsert({
      where: { responseId_quotaId: { responseId: id, quotaId: quota.id } },
      create: { responseId: id, quotaId: quota.id, status: "screenedIn" },
      update: { status: "screenedIn" },
    });
    await prisma.surveyQuota.update({ where: { id: quota.id }, data: { screenedInCount: 1 } });

    await restart(invite.token);

    expect((await stored(id)).quotaLinks).toEqual([]);
    expect((await premiumQuota(fixture.surveyId)).screenedInCount).toBe(0);
  });

  test("an older tab that saves after Restart is accepted", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const id = await answer(fixture, invite.token);
    await restart(invite.token);

    expect(await save(fixture, invite.token, id, { finished: false, data: { [Q.comment]: "late" } })).toBe(
      200
    );
    expect((await stored(id)).data).toMatchObject({ [Q.comment]: "late" });
  });

  test("an invite without a response has nothing to empty", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);

    const { status, body } = await restart(invite.token);

    expect(status).toBe(200);
    expect(body.data.continuedResponse).toBeNull();
  });
});

describe("what Restart refuses, leaving the answers alone", () => {
  const PAST = new Date("2026-01-01T00:00:00.000Z");

  test("another website, an unknown token, and an invite that is revoked, expired or finished", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const id = await answer(fixture, invite.token);
    const { data: answers } = await stored(id);
    const unknown = `${invite.token.slice(0, -1)}${invite.token.endsWith("A") ? "B" : "A"}`;

    expect((await restart(invite.token, CROSS_SITE)).status).toBe(403);
    expect((await restart(unknown)).status).toBe(404);
    for (const change of [{ revokedAt: PAST }, { expiresAt: PAST }]) {
      await prisma.surveyInvite.update({ where: { id: invite.id }, data: change });
      expect((await restart(invite.token)).status).toBe(404);
      await prisma.surveyInvite.update({
        where: { id: invite.id },
        data: { revokedAt: null, expiresAt: null },
      });
    }
    expect((await stored(id)).data).toEqual(answers);

    await prisma.response.update({ where: { id }, data: { finished: true }, select: { id: true } });
    expect((await restart(invite.token)).status).toBe(404);
    expect((await stored(id)).data).toEqual(answers);
  });
});

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { putResponseHandler } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/put-response-handler";
import { POST as postV1 } from "@/app/api/v1/client/[workspaceId]/responses/route";
import { POST as postV2 } from "@/app/api/v2/client/[workspaceId]/responses/route";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  inviteTimestamps,
  seedEndingQuota,
  seedInvite,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";

/**
 * The public response calls with an `inviteToken` (spec 5.1, "How a response is tied to its invite", ADR
 * 0071) against real Postgres: the response is tied to the invite, the invite's values win, the invite's
 * timestamps, one response per invite also with two creates at once, and each refusal of the spec's table.
 * Only the pipeline (webhooks, integrations) is stubbed.
 */

vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn(() => Promise.resolve()) }));
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(true)),
}));

beforeEach(async () => {
  await resetDb();
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
});

const PAST = new Date("2026-01-01T00:00:00.000Z");

const json = async (res: Response) => ({
  status: res.status,
  body: (await res.json()) as { data: { id: string } },
});

const create = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  json(
    await postV2(
      new NextRequest(`http://localhost/api/v2/client/${fixture.workspaceId}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surveyId: fixture.surveyId, finished: false, data: {}, ...body }),
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    )
  );

const update = async (fixture: TInviteFixture, responseId: string, body: Record<string, unknown>) => {
  const { response } = await putResponseHandler({
    req: new Request(`http://localhost/api/v1/client/${fixture.workspaceId}/responses/${responseId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    props: { params: Promise.resolve({ workspaceId: fixture.workspaceId, responseId }) },
  } as never);
  return json(response);
};

const stored = (responseId: string) =>
  prisma.response.findUniqueOrThrow({
    where: { id: responseId },
    select: { inviteId: true, contactId: true, data: true, finished: true },
  });

describe("a response created with the token", () => {
  test("is tied to the invite, gets its contact and Embedded Data over the browser's, and starts it", async () => {
    const fixture = await seedInviteSurvey();
    const contact = await prisma.contact.create({ data: { workspaceId: fixture.workspaceId } });
    const invite = await seedInvite(fixture, {
      contactId: contact.id,
      embeddedData: { agent: "Kim", order: "A-1001", segment: "premium" },
    });

    const res = await create(fixture, {
      inviteToken: invite.token,
      data: { [Q.rating]: "Great", agent: "Mallory", order: "B-0000", mailTo: "link@example.com" },
    });

    expect(res.status).toBe(200);
    const responseId = res.body.data.id;
    await expect(stored(responseId)).resolves.toEqual({
      inviteId: invite.id,
      contactId: contact.id,
      finished: false,
      data: {
        [Q.rating]: "Great",
        agent: "Kim",
        order: "A-1001",
        segment: "premium",
        mailTo: "link@example.com",
      },
    });
    // Quotas see the invite's values: `segment` reaches the quota though the browser never had it.
    const quotaLink = await prisma.responseQuotaLink.findFirst({ where: { responseId } });
    expect(quotaLink?.status).toBe("screenedIn");

    const timestamps = await inviteTimestamps(invite.id);
    expect(timestamps.startedAt).toBeInstanceOf(Date);
    expect(timestamps.openedAt).toBeInstanceOf(Date);
    expect(timestamps.completedAt).toBeNull();
  });

  test("a finished create writes completedAt in the same transaction", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);

    const res = await create(fixture, {
      inviteToken: invite.token,
      finished: true,
      data: { [Q.rating]: "Ok" },
    });

    expect(res.status).toBe(200);
    expect((await inviteTimestamps(invite.id)).completedAt).toBeInstanceOf(Date);
  });

  test("skips the PIN of a PIN-protected survey", async () => {
    const fixture = await seedInviteSurvey({ pin: "1234" });
    const invite = await seedInvite(fixture);

    expect((await create(fixture, { inviteToken: invite.token })).status).toBe(200);
    // Without the token the PIN still applies.
    expect((await create(fixture, {})).status).toBe(403);
  });

  test("without the contacts licence, or with the contact gone from the directory, has no contact and stays tied", async () => {
    const fixture = await seedInviteSurvey();
    const contact = await prisma.contact.create({ data: { workspaceId: fixture.workspaceId } });
    const unlicensed = await seedInvite(fixture, { contactId: contact.id });
    vi.mocked(getIsContactsEnabled).mockResolvedValue(false);

    const first = await create(fixture, { inviteToken: unlicensed.token });

    expect(first.status).toBe(200);
    await expect(stored(first.body.data.id)).resolves.toMatchObject({
      inviteId: unlicensed.id,
      contactId: null,
    });

    vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
    const other = await prisma.organization.create({ data: { name: "Other" }, select: { id: true } });
    const elsewhere = await prisma.contactDirectory.create({
      data: { organizationId: other.id, name: "Elsewhere", matchingKey: "email" },
      select: { id: true },
    });
    const otherWorkspace = await prisma.workspace.create({
      data: { name: "Other", organizationId: other.id, contactDirectoryId: elsewhere.id },
      select: { id: true },
    });
    const stranger = await prisma.contact.create({ data: { workspaceId: otherWorkspace.id } });
    const gone = await seedInvite(fixture, { contactId: stranger.id });

    const second = await create(fixture, { inviteToken: gone.token });

    expect(second.status).toBe(200);
    await expect(stored(second.body.data.id)).resolves.toMatchObject({ inviteId: gone.id, contactId: null });
  });
});

describe("a quota that ends the survey completes the invite", () => {
  test("on the create that the quota finishes", async () => {
    const fixture = await seedInviteSurvey();
    await seedEndingQuota(fixture);
    const invite = await seedInvite(fixture, { embeddedData: { segment: "vip" } });

    const res = await create(fixture, { inviteToken: invite.token, data: { [Q.rating]: "Ok" } });

    expect(res.status).toBe(200);
    expect((await stored(res.body.data.id)).finished).toBe(true);
    expect((await inviteTimestamps(invite.id)).completedAt).toBeInstanceOf(Date);
  });

  test("on the update that the quota finishes", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { segment: "vip" } });
    const responseId = (await create(fixture, { inviteToken: invite.token })).body.data.id;
    await seedEndingQuota(fixture);

    const res = await update(fixture, responseId, {
      inviteToken: invite.token,
      finished: false,
      data: { [Q.rating]: "Ok" },
    });

    expect(res.status).toBe(200);
    expect((await stored(responseId)).finished).toBe(true);
    expect((await inviteTimestamps(invite.id)).completedAt).toBeInstanceOf(Date);
  });
});

describe("an invite has at most one response", () => {
  test("two creates at once write one response and both answer with its ID", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);

    const [a, b] = await Promise.all([
      create(fixture, { inviteToken: invite.token, data: { [Q.rating]: "From tab A" } }),
      create(fixture, { inviteToken: invite.token, data: { [Q.comment]: "From tab B" } }),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(await prisma.response.count({ where: { inviteId: invite.id } })).toBe(1);
    expect((await stored(a.body.data.id)).data).toMatchObject({
      [Q.rating]: "From tab A",
      [Q.comment]: "From tab B",
    });
  });

  test("a create for an unfinished response continues it, also after the expiry passed", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const first = await create(fixture, { inviteToken: invite.token, data: { [Q.rating]: "Good" } });
    await prisma.surveyInvite.update({ where: { id: invite.id }, data: { expiresAt: PAST } });

    const again = await create(fixture, {
      inviteToken: invite.token,
      finished: true,
      data: { [Q.comment]: "Thanks" },
    });

    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    await expect(stored(first.body.data.id)).resolves.toMatchObject({
      finished: true,
      data: { [Q.rating]: "Good", [Q.comment]: "Thanks" },
    });
    expect((await inviteTimestamps(invite.id)).completedAt).toBeInstanceOf(Date);
  });
});

describe("refusals on the response calls", () => {
  test("a token with a contact or a single-use ID is 400; a userId on v1 is 400", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const contact = await prisma.contact.create({ data: { workspaceId: fixture.workspaceId } });

    expect((await create(fixture, { inviteToken: invite.token, contactId: contact.id })).status).toBe(400);
    expect((await create(fixture, { inviteToken: invite.token, singleUseId: "abc" })).status).toBe(400);
    const v1 = await postV1(
      new NextRequest(`http://localhost/api/v1/client/${fixture.workspaceId}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          surveyId: fixture.surveyId,
          finished: false,
          data: {},
          userId: "user-1",
          inviteToken: invite.token,
        }),
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    );
    expect(v1.status).toBe(400);
    expect(await prisma.response.count()).toBe(0);
  });

  test("a token of another survey is 400; an unknown or malformed one is 404", async () => {
    const fixture = await seedInviteSurvey();
    const other = await seedInviteSurvey();
    const otherInvite = await seedInvite(other);

    expect((await create(fixture, { inviteToken: otherInvite.token })).status).toBe(400);
    expect((await create(fixture, { inviteToken: "aaaaaaaaaaaaaaaaaaaaaa" })).status).toBe(404);
    expect((await create(fixture, { inviteToken: "nope" })).status).toBe(404);
  });

  test("a create on an expired, revoked or completed invite is 403", async () => {
    const fixture = await seedInviteSurvey();
    for (const data of [{ expiresAt: PAST }, { revokedAt: PAST }, { completedAt: PAST }]) {
      const invite = await seedInvite(fixture, data);
      expect((await create(fixture, { inviteToken: invite.token })).status).toBe(403);
    }
    expect(await prisma.response.count()).toBe(0);
  });

  test("an update is refused once the invite is revoked, not once it expired", async () => {
    const fixture = await seedInviteSurvey();
    const expiring = await seedInvite(fixture);
    const revoking = await seedInvite(fixture);
    const a = (await create(fixture, { inviteToken: expiring.token })).body.data.id;
    const b = (await create(fixture, { inviteToken: revoking.token })).body.data.id;
    await prisma.surveyInvite.update({ where: { id: expiring.id }, data: { expiresAt: PAST } });
    await prisma.surveyInvite.update({ where: { id: revoking.id }, data: { revokedAt: PAST } });

    const finishedExpired = await update(fixture, a, {
      inviteToken: expiring.token,
      finished: true,
      data: {},
    });
    const savedRevoked = await update(fixture, b, { inviteToken: revoking.token, data: { [Q.rating]: "x" } });

    expect(finishedExpired.status).toBe(200);
    expect((await inviteTimestamps(expiring.id)).completedAt).toBeInstanceOf(Date);
    expect(savedRevoked.status).toBe(403);
    await expect(stored(b)).resolves.toMatchObject({ data: {} });
  });

  test("an update of an invite's response without its token, or with another invite's token, is 403", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const other = await seedInvite(fixture);
    const responseId = (await create(fixture, { inviteToken: invite.token })).body.data.id;

    expect((await update(fixture, responseId, { data: { [Q.rating]: "x" } })).status).toBe(403);
    expect(
      (await update(fixture, responseId, { inviteToken: other.token, data: { [Q.rating]: "x" } })).status
    ).toBe(403);
    await expect(stored(responseId)).resolves.toMatchObject({ data: {} });
  });

  test("an update can't change a field the invite holds", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { agent: "Kim" } });
    const responseId = (await create(fixture, { inviteToken: invite.token })).body.data.id;

    const res = await update(fixture, responseId, {
      inviteToken: invite.token,
      data: { agent: "Mallory", [Q.rating]: "Fine" },
    });

    expect(res.status).toBe(200);
    expect((await stored(responseId)).data).toEqual({ agent: "Kim", [Q.rating]: "Fine" });

    // Declared fields match case-insensitively, so another spelling of the name is the same field.
    const otherCase = await update(fixture, responseId, {
      inviteToken: invite.token,
      data: { AGENT: "Mallory" },
    });

    expect(otherCase.status).toBe(200);
    expect((await stored(responseId)).data).toEqual({ agent: "Kim", [Q.rating]: "Fine" });
  });

  test("a closed survey takes no save through an invite either", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    const responseId = (await create(fixture, { inviteToken: invite.token })).body.data.id;
    await prisma.survey.update({ where: { id: fixture.surveyId }, data: { status: "paused" } });

    expect((await create(fixture, { inviteToken: (await seedInvite(fixture)).token })).status).toBe(403);
    expect((await update(fixture, responseId, { inviteToken: invite.token, data: {} })).status).toBe(403);
  });
});

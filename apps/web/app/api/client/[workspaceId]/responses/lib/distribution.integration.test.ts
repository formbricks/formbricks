import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { POST as postDisplayV1 } from "@/app/api/v1/client/[workspaceId]/displays/route";
import { putResponseHandler } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/put-response-handler";
import { POST as postV1 } from "@/app/api/v1/client/[workspaceId]/responses/route";
import { POST as postUpload } from "@/app/api/v1/client/[workspaceId]/storage/route";
import { POST as postDisplayV2 } from "@/app/api/v2/client/[workspaceId]/displays/route";
import { POST as postV2 } from "@/app/api/v2/client/[workspaceId]/responses/route";
import {
  getSurveyLinkId,
  seedDistribution,
  setDistributionStatus,
  storedDisplayDistributionId,
  storedDisplaySource,
  storedResponseDistributionId,
} from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import {
  INVITE_FIXTURE_QUESTIONS as Q,
  type TInviteFixture,
  seedInvite,
  seedInviteSurvey,
} from "@/integration/survey-invite-fixture";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { createLinkSurveyPinToken } from "@/modules/survey/link/lib/pin-token";

/**
 * The display and response writes record their distribution (spec "Attribution", ADR 0113; Testing
 * Decisions seam 2), against real Postgres: the distribution is stored, a distribution that isn't an Active
 * one of the survey is refused on create and on every update, an invite's response takes the invite's,
 * and a write without one counts under the Survey link. Only the pipeline is stubbed.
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

type TResult = {
  status: number;
  body: { data: { id: string }; message?: string; details?: Record<string, unknown> };
};

const json = async (res: Response): Promise<TResult> => ({
  status: res.status,
  body: (await res.json()) as TResult["body"],
});

const post = (url: string, body: Record<string, unknown>) =>
  new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const create = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  json(
    await postV2(
      post(`http://localhost/api/v2/client/${fixture.workspaceId}/responses`, {
        surveyId: fixture.surveyId,
        finished: false,
        data: { [Q.rating]: "Fine" },
        ...body,
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    )
  );

const createV1 = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  json(
    await postV1(
      post(`http://localhost/api/v1/client/${fixture.workspaceId}/responses`, {
        surveyId: fixture.surveyId,
        finished: false,
        data: { [Q.rating]: "Fine" },
        ...body,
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

const display = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  json(
    await postDisplayV2(
      post(`http://localhost/api/v2/client/${fixture.workspaceId}/displays`, {
        surveyId: fixture.surveyId,
        ...body,
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    )
  );

const displayV1 = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  json(
    await postDisplayV1(
      post(`http://localhost/api/v1/client/${fixture.workspaceId}/displays`, {
        surveyId: fixture.surveyId,
        ...body,
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    )
  );

// Refused before anything about the file is looked at, so the element needn't take uploads.
const upload = async (fixture: TInviteFixture, body: Record<string, unknown>) =>
  (
    await postUpload(
      post(`http://localhost/api/v1/client/${fixture.workspaceId}/storage`, {
        surveyId: fixture.surveyId,
        elementId: Q.rating,
        fileName: "receipt.pdf",
        fileType: "application/pdf",
        ...body,
      }),
      { params: Promise.resolve({ workspaceId: fixture.workspaceId }) }
    )
  ).status;

const responseCount = (surveyId: string) => prisma.response.count({ where: { surveyId } });

describe("a display and a response through a distribution's link", () => {
  test("store that distribution, on v1 and v2", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);

    const shown = await display(fixture, { distributionId: link });
    const shownV1 = await displayV1(fixture, { distributionId: link });
    const answered = await create(fixture, { distributionId: link, displayId: shown.body.data.id });
    const answeredV1 = await createV1(fixture, { distributionId: link });

    expect([shown.status, shownV1.status, answered.status, answeredV1.status]).toEqual([200, 200, 200, 200]);
    expect(await storedDisplayDistributionId(shown.body.data.id)).toBe(link);
    expect(await storedDisplayDistributionId(shownV1.body.data.id)).toBe(link);
    expect(await storedResponseDistributionId(answered.body.data.id)).toBe(link);
    expect(await storedResponseDistributionId(answeredV1.body.data.id)).toBe(link);
  });

  test("a display keeps the link's source, a Social post's network, on v1 and v2", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);

    const shown = await display(fixture, { distributionId: link, source: "linkedin" });
    const shownV1 = await displayV1(fixture, { distributionId: link, source: "x" });
    const tooLong = await display(fixture, { distributionId: link, source: "a".repeat(101) });

    expect([shown.status, shownV1.status, tooLong.status]).toEqual([200, 200, 200]);
    expect(await storedDisplaySource(shown.body.data.id)).toBe("linkedin");
    expect(await storedDisplaySource(shownV1.body.data.id)).toBe("x");
    expect(await storedDisplaySource(tooLong.body.data.id)).toBeNull();
  });

  test("without a distribution ID, on a link survey, count under its Survey link", async () => {
    const fixture = await seedInviteSurvey();
    const surveyLink = await getSurveyLinkId(fixture.surveyId);

    const shown = await display(fixture, {});
    const answered = await create(fixture, {});
    const answeredV1 = await createV1(fixture, {});

    expect(await storedDisplayDistributionId(shown.body.data.id)).toBe(surveyLink);
    expect(await storedResponseDistributionId(answered.body.data.id)).toBe(surveyLink);
    expect(await storedResponseDistributionId(answeredV1.body.data.id)).toBe(surveyLink);
  });

  test("on an app survey, store none, and a distribution ID is refused", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);
    await prisma.survey.update({ where: { id: fixture.surveyId }, data: { type: "app" } });

    const shown = await display(fixture, { source: "linkedin" });
    const answered = await create(fixture, {});
    expect(await storedDisplayDistributionId(shown.body.data.id)).toBeNull();
    expect(await storedResponseDistributionId(answered.body.data.id)).toBeNull();
    expect(await storedDisplaySource(shown.body.data.id)).toBeNull();

    expect((await display(fixture, { distributionId: link })).status).toBe(403);
    expect((await create(fixture, { distributionId: link })).status).toBe(403);
  });
});

describe("a distribution that isn't an Active one of the survey", () => {
  test.each(["draft", "paused", "archived"] as const)(
    "a %s one is refused on display, response create (v1 and v2) and file upload",
    async (status) => {
      const fixture = await seedInviteSurvey();
      const link = await seedDistribution(fixture, { status });

      expect((await display(fixture, { distributionId: link })).status).toBe(403);
      expect((await displayV1(fixture, { distributionId: link })).status).toBe(403);
      expect((await create(fixture, { distributionId: link })).status).toBe(403);
      expect((await createV1(fixture, { distributionId: link })).status).toBe(403);
      expect(await upload(fixture, { distributionId: link })).toBe(403);
      expect(await responseCount(fixture.surveyId)).toBe(0);
    }
  );

  test("an unknown one, or another survey's, is refused", async () => {
    const fixture = await seedInviteSurvey();
    const otherSurvey = await seedInviteSurvey();
    const othersLink = await seedDistribution(otherSurvey);

    for (const distributionId of [
      othersLink,
      await getSurveyLinkId(otherSurvey.surveyId),
      "cunknown000000000000000000",
    ]) {
      expect((await display(fixture, { distributionId })).status).toBe(403);
      expect((await create(fixture, { distributionId })).status).toBe(403);
    }
    expect(await responseCount(fixture.surveyId)).toBe(0);
  });

  test("a paused Survey link refuses a write that names no distribution", async () => {
    const fixture = await seedInviteSurvey();
    await setDistributionStatus(await getSurveyLinkId(fixture.surveyId), "paused");

    expect((await display(fixture, {})).status).toBe(403);
    expect((await create(fixture, {})).status).toBe(403);
  });

  test("a respondent halfway through a Link that gets paused can't submit the next block", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);
    const started = await create(fixture, { distributionId: link });
    expect(started.status).toBe(200);

    await setDistributionStatus(link, "paused");
    const next = await update(fixture, started.body.data.id, {
      distributionId: link,
      finished: true,
      data: { [Q.comment]: "More" },
    });
    // An older survey bundle sends no distribution ID: the stored one still decides.
    const withoutId = await update(fixture, started.body.data.id, { finished: true, data: {} });

    expect(next.status).toBe(403);
    expect(withoutId.status).toBe(403);
    const stored = await prisma.response.findUniqueOrThrow({
      where: { id: started.body.data.id },
      select: { finished: true, data: true },
    });
    expect(stored).toEqual({ finished: false, data: { [Q.rating]: "Fine" } });

    await setDistributionStatus(link, "active");
    expect(
      (await update(fixture, started.body.data.id, { distributionId: link, finished: true })).status
    ).toBe(200);
  });

  test("an update can't move a response to another distribution", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);
    const other = await seedDistribution(fixture);
    const started = await create(fixture, { distributionId: link });

    expect((await update(fixture, started.body.data.id, { distributionId: other })).status).toBe(403);
    expect(await storedResponseDistributionId(started.body.data.id)).toBe(link);
  });

  test("a response stored before distributions takes its Survey link's status on update", async () => {
    const fixture = await seedInviteSurvey();
    const surveyLink = await getSurveyLinkId(fixture.surveyId);
    const started = await create(fixture, {});
    await prisma.response.update({ where: { id: started.body.data.id }, data: { distributionId: null } });

    expect((await update(fixture, started.body.data.id, { distributionId: surveyLink })).status).toBe(200);
    await setDistributionStatus(surveyLink, "paused");
    expect((await update(fixture, started.body.data.id, {})).status).toBe(403);
  });
});

describe("an invite's response", () => {
  test("takes the invite's distribution and ignores the browser's", async () => {
    const fixture = await seedInviteSurvey();
    const inviteLink = await seedDistribution(fixture, { access: "invite_only" });
    const other = await seedDistribution(fixture);
    const invite = await seedInvite(fixture);
    await prisma.surveyInvite.update({ where: { id: invite.id }, data: { distributionId: inviteLink } });

    const res = await create(fixture, { inviteToken: invite.token, distributionId: other });

    expect(res.status).toBe(200);
    expect(await storedResponseDistributionId(res.body.data.id)).toBe(inviteLink);
    const saved = await update(fixture, res.body.data.id, {
      inviteToken: invite.token,
      distributionId: other,
      data: { [Q.comment]: "More" },
    });
    expect(saved.status).toBe(200);
    expect(await storedResponseDistributionId(res.body.data.id)).toBe(inviteLink);
  });

  test("of an invite made before distributions counts under the Survey link", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);

    const res = await create(fixture, { inviteToken: invite.token });

    expect(await storedResponseDistributionId(res.body.data.id)).toBe(
      await getSurveyLinkId(fixture.surveyId)
    );
  });

  test("is refused while the invite's Link is paused", async () => {
    const fixture = await seedInviteSurvey();
    const inviteLink = await seedDistribution(fixture, { status: "paused" });
    const invite = await seedInvite(fixture);
    await prisma.surveyInvite.update({ where: { id: invite.id }, data: { distributionId: inviteLink } });

    expect((await create(fixture, { inviteToken: invite.token })).status).toBe(403);
  });
});

describe("the Link's own gates", () => {
  test("an invite-only Link takes no response without an invite", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture, { access: "invite_only" });

    expect((await create(fixture, { distributionId: link })).status).toBe(403);
    expect((await createV1(fixture, { distributionId: link })).status).toBe(403);
    expect(await responseCount(fixture.surveyId)).toBe(0);
  });

  test("a respondent halfway through a Link that becomes invite-only can't submit the next block", async () => {
    const fixture = await seedInviteSurvey();
    const link = await seedDistribution(fixture);
    const started = await create(fixture, { distributionId: link });
    expect(started.status).toBe(200);

    await prisma.distribution.update({ where: { id: link }, data: { access: "invite_only" } });

    const next = await update(fixture, started.body.data.id, { distributionId: link, finished: true });
    expect(next.status).toBe(403);
    expect(next.body.details).toMatchObject({ code: "survey_closed" });
  });

  test("a PIN typed on one Link doesn't unlock another", async () => {
    const fixture = await seedInviteSurvey();
    const surveyLink = await getSurveyLinkId(fixture.surveyId);
    const pinned = await seedDistribution(fixture, { pin: "1234" });
    const surveyLinkToken = createLinkSurveyPinToken(fixture.surveyId, surveyLink);
    const pinnedToken = createLinkSurveyPinToken(fixture.surveyId, pinned);

    // The Survey link has no PIN: it needs none.
    expect((await create(fixture, {})).status).toBe(200);
    expect((await create(fixture, { distributionId: pinned })).status).toBe(403);
    expect((await create(fixture, { distributionId: pinned, pinAuthToken: surveyLinkToken })).status).toBe(
      403
    );
    expect((await createV1(fixture, { distributionId: pinned, pinAuthToken: surveyLinkToken })).status).toBe(
      403
    );

    const started = await create(fixture, { distributionId: pinned, pinAuthToken: pinnedToken });
    expect(started.status).toBe(200);
    expect((await update(fixture, started.body.data.id, { pinAuthToken: surveyLinkToken })).status).toBe(403);
    expect(await upload(fixture, { distributionId: pinned, pinAuthToken: surveyLinkToken })).toBe(403);
    expect((await update(fixture, started.body.data.id, { pinAuthToken: pinnedToken })).status).toBe(200);
  });
});

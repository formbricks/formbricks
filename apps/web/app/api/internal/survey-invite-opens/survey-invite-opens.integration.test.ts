import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { resetDb } from "@/integration/reset-db";
import { inviteTimestamps, seedInvite, seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { getSurveyInviteLink } from "@/modules/survey/link/lib/invite-link";
import { POST } from "./route";

/**
 * Opening an invite (spec 5.1, "Opening an invite", ADR 0070, 0072) against real Postgres: the page's own
 * read opens nothing, the open call sets `openedAt` once, the order of checks, and which Embedded Data the
 * open call hands the browser.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
  vi.restoreAllMocks();
});

const openInvite = async (token: unknown) => {
  const response = await POST(
    new NextRequest("http://localhost/api/internal/survey-invite-opens", {
      method: "POST",
      headers: { "content-type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify({ token }),
    }),
    { params: Promise.resolve({}) }
  );
  return { status: response.status, body: (await response.json()) as TOpenBody };
};

const PAST = new Date("2026-01-01T00:00:00.000Z");

type TOpenBody = {
  data: { survey: { id: string; pin: string | null }; embeddedData: Record<string, unknown> };
};

describe("the first open is the call that fetches the survey", () => {
  test("the page's read leaves openedAt empty; the open call sets it once", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);

    const page = await getSurveyInviteLink(invite.token, "invite_page");
    expect(page.access).toEqual({ decision: "allow" });
    expect((await inviteTimestamps(invite.id)).openedAt).toBeNull();

    const first = await openInvite(invite.token);
    expect(first.status).toBe(200);
    const openedAt = (await inviteTimestamps(invite.id)).openedAt;
    expect(openedAt).toBeInstanceOf(Date);

    expect((await openInvite(invite.token)).status).toBe(200);
    expect((await inviteTimestamps(invite.id)).openedAt).toEqual(openedAt);
  });

  test("returns the survey without its PIN, and with a PIN-protected survey no PIN is asked", async () => {
    const fixture = await seedInviteSurvey({ pin: "1234" });
    const invite = await seedInvite(fixture);

    const { status, body } = await openInvite(invite.token);

    expect(status).toBe(200);
    expect(body.data.survey.id).toBe(fixture.surveyId);
    expect(body.data.survey.pin).toBeNull();
  });
});

describe("which Embedded Data reaches the browser", () => {
  test("only fields logic or recall reads; a quota-only field, an unused one and a locked one stay on the server", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, {
      embeddedData: {
        agent: "Kim",
        order: "A-1001",
        segment: "premium",
        mailTo: "kim@example.com",
        plan: "pro",
      },
    });

    const { body } = await openInvite(invite.token);

    expect(body.data.embeddedData).toEqual({ agent: "Kim", order: "A-1001" });
  });

  test("a field removed from the survey since the invite was made is skipped", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture, { embeddedData: { agent: "Kim", order: "A-1001" } });
    await prisma.surveyEmbeddedData.deleteMany({
      where: { surveyId: fixture.surveyId, storageKey: "order" },
    });

    const { body } = await openInvite(invite.token);

    expect(body.data.embeddedData).toEqual({ agent: "Kim" });
  });
});

describe("what a link that can't be answered gets", () => {
  test("a malformed or unknown token is refused, without logging the token", async () => {
    const info = vi.spyOn(logger, "info");
    expect((await openInvite("not-a-token")).status).toBe(404);
    expect((await openInvite("aaaaaaaaaaaaaaaaaaaaaa")).status).toBe(404);
    expect(JSON.stringify(info.mock.calls)).not.toContain("aaaaaaaaaaaaaaaaaaaaaa");
  });

  test("a draft, a revoked invite, an expired one and a paused survey neither open nor set openedAt", async () => {
    const draft = await seedInviteSurvey({ status: "draft" });
    const onDraft = await seedInvite(draft);
    expect((await getSurveyInviteLink(onDraft.token, "invite_page")).access).toEqual({
      decision: "survey_unavailable",
    });

    const fixture = await seedInviteSurvey();
    const revoked = await seedInvite(fixture, { revokedAt: PAST });
    const expired = await seedInvite(fixture, { expiresAt: PAST });
    expect((await getSurveyInviteLink(revoked.token, "invite_page")).access).toEqual({
      decision: "invite_closed",
      status: "revoked",
    });
    expect((await getSurveyInviteLink(expired.token, "invite_page")).access).toEqual({
      decision: "invite_closed",
      status: "expired",
    });

    const paused = await seedInviteSurvey({ status: "paused" });
    const onPaused = await seedInvite(paused);
    expect((await getSurveyInviteLink(onPaused.token, "invite_page")).access).toEqual({
      decision: "survey_closed",
    });

    for (const invite of [onDraft, revoked, expired, onPaused]) {
      expect((await openInvite(invite.token)).status).toBe(404);
      expect((await inviteTimestamps(invite.id)).openedAt).toBeNull();
    }
  });

  test("a finished response with an empty completedAt reads as completed, and the next open writes it", async () => {
    const fixture = await seedInviteSurvey();
    const invite = await seedInvite(fixture);
    // A save that landed on a server of the previous release: the response, no invite timestamps.
    await prisma.response.create({
      data: { surveyId: fixture.surveyId, finished: true, data: {}, inviteId: invite.id },
    });

    const page = await getSurveyInviteLink(invite.token, "invite_page");

    expect(page.access).toMatchObject({ decision: "invite_closed", status: "completed" });
    expect((await inviteTimestamps(invite.id)).completedAt).toBeInstanceOf(Date);
    expect((await openInvite(invite.token)).status).toBe(404);
  });
});

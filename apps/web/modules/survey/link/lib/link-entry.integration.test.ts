import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { generateSurveySingleUseLinkParams } from "@/lib/utils/single-use-surveys";
import { getLinkEntry, getLinkPathForSlug, getSurveyLinkPause } from "./link-entry";

/**
 * The link entry decision (spec "Link routing", Testing Decisions seam 1, ADR 0114) against real Postgres:
 * what `/s/{id}` shows for a survey ID and for a distribution ID, in the spec's gate order. Survey links
 * come from the `distribution_survey_link` trigger, as they do for every writer.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
});

const surveyLinkOf = (surveyId: string) =>
  prisma.distribution.findFirstOrThrow({ where: { surveyId, isSurveyLink: true } });

const addLink = async (
  surveyId: string,
  data: Partial<Omit<Prisma.DistributionUncheckedCreateInput, "surveyId" | "workspaceId">> = {}
) => {
  const { workspaceId } = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: { workspaceId: true },
  });
  return prisma.distribution.create({
    data: { name: "Newsletter", type: "link", status: "active", surveyId, workspaceId, ...data },
  });
};

const entry = (linkId: string, link: { suId?: string; suToken?: string } = {}) =>
  getLinkEntry({ linkId, ...link, surface: "link_page" });

describe("which distribution a link names", () => {
  test("a survey ID lands on the survey's Survey link", async () => {
    const { surveyId } = await seedInviteSurvey();
    const surveyLink = await surveyLinkOf(surveyId);

    const result = await entry(surveyId);

    expect(result.decision).toBe("allow");
    if (result.decision !== "allow") return;
    expect(result.survey.id).toBe(surveyId);
    expect(result.distribution).toMatchObject({ id: surveyLink.id, isSurveyLink: true, name: "Survey link" });
  });

  test("a distribution ID lands on that distribution, the Survey link's own ID too", async () => {
    const { surveyId } = await seedInviteSurvey();
    const newsletter = await addLink(surveyId);
    const surveyLink = await surveyLinkOf(surveyId);

    const viaLink = await entry(newsletter.id);
    expect(viaLink).toMatchObject({
      decision: "allow",
      distribution: { id: newsletter.id },
      survey: { id: surveyId },
    });

    expect(await entry(surveyLink.id)).toMatchObject({
      decision: "allow",
      distribution: { id: surveyLink.id },
    });
  });

  test("an unknown ID is not found", async () => {
    expect(await entry("clh0000000000000000000000")).toEqual({ decision: "not_found" });
  });

  test("an app survey doesn't resolve, by its ID or by a distribution it kept", async () => {
    const { surveyId } = await seedInviteSurvey();
    const kept = await addLink(surveyId);
    await prisma.survey.update({ where: { id: surveyId }, data: { type: "app" } });

    expect(await entry(surveyId)).toEqual({ decision: "not_found" });
    expect(await entry(kept.id)).toEqual({ decision: "not_found" });
  });

  test("a draft or archived survey doesn't resolve", async () => {
    const draft = await seedInviteSurvey({ status: "draft" });
    expect(await entry(draft.surveyId)).toEqual({ decision: "not_found" });

    const archived = await seedInviteSurvey();
    await prisma.survey.update({ where: { id: archived.surveyId }, data: { archivedAt: new Date() } });
    expect(await entry(archived.surveyId)).toEqual({ decision: "not_found" });
  });
});

describe("the order of checks", () => {
  test("a draft distribution shows the scheduled screen, a paused or archived one the paused screen", async () => {
    const { surveyId } = await seedInviteSurvey();
    const draft = await addLink(surveyId, { status: "draft" });
    const paused = await addLink(surveyId, { status: "paused" });
    const archived = await addLink(surveyId, { status: "archived" });

    expect(await entry(draft.id)).toMatchObject({
      decision: "inactive",
      status: "paused",
      isScheduled: true,
    });
    expect(await entry(paused.id)).toMatchObject({
      decision: "inactive",
      status: "paused",
      isScheduled: false,
    });
    expect(await entry(archived.id)).toMatchObject({
      decision: "inactive",
      status: "paused",
      isScheduled: false,
    });
  });

  test("a paused Survey link stops its survey ID while another Link keeps working", async () => {
    const { surveyId } = await seedInviteSurvey();
    const newsletter = await addLink(surveyId);
    await prisma.distribution.updateMany({
      where: { surveyId, isSurveyLink: true },
      data: { status: "paused" },
    });

    expect(await entry(surveyId)).toMatchObject({ decision: "inactive", status: "paused" });
    expect(await entry(newsletter.id)).toMatchObject({ decision: "allow" });
  });

  test("a paused or completed survey wins over an active distribution", async () => {
    const paused = await seedInviteSurvey({ status: "paused" });
    const pausedLink = await addLink(paused.surveyId);
    expect(await entry(pausedLink.id)).toMatchObject({
      decision: "inactive",
      status: "paused",
      isScheduled: false,
    });

    const completed = await seedInviteSurvey({ status: "completed" });
    const completedLink = await addLink(completed.surveyId, { status: "draft" });
    expect(await entry(completedLink.id)).toMatchObject({ decision: "inactive", status: "completed" });
    expect(await entry(completed.surveyId)).toMatchObject({ decision: "inactive", status: "completed" });
  });

  test("an invite-only Link refuses its bare link", async () => {
    const { surveyId } = await seedInviteSurvey();
    const inviteOnly = await addLink(surveyId, { access: "invite_only" });

    expect(await entry(inviteOnly.id)).toMatchObject({ decision: "link_invalid" });
  });

  test("an invite-only Survey link still accepts a single-use link made before, and only on the Survey link", async () => {
    const { surveyId } = await seedInviteSurvey();
    await prisma.survey.update({
      where: { id: surveyId },
      data: { singleUse: { enabled: true, isEncrypted: false } },
    });
    const otherInviteOnly = await addLink(surveyId, { access: "invite_only" });
    const link = generateSurveySingleUseLinkParams(surveyId, false, "guest-7");

    expect((await surveyLinkOf(surveyId)).access).toBe("invite_only");
    expect(await entry(surveyId)).toMatchObject({ decision: "link_invalid" });
    expect(await entry(surveyId, link)).toMatchObject({ decision: "allow", singleUseId: "guest-7" });
    expect(await entry(surveyId, { suId: link.suId, suToken: "forged" })).toMatchObject({
      decision: "link_invalid",
    });
    expect(await entry(otherInviteOnly.id, link)).toMatchObject({ decision: "link_invalid" });
  });
});

describe("a personal link (/c/), which opens the Survey link", () => {
  test("is paused while the Survey link is paused or archived, and not open yet while it is a draft", async () => {
    const { surveyId } = await seedInviteSurvey();
    const surveyLink = await surveyLinkOf(surveyId);

    expect(await getSurveyLinkPause(surveyId)).toBeNull();

    for (const [status, isScheduled] of [
      ["paused", false],
      ["archived", false],
      ["draft", true],
    ] as const) {
      await prisma.distribution.update({ where: { id: surveyLink.id }, data: { status } });
      expect(await getSurveyLinkPause(surveyId)).toEqual({ isScheduled });
    }
  });

  test("another Link's status doesn't stop it", async () => {
    const { surveyId } = await seedInviteSurvey();
    await addLink(surveyId, { status: "paused" });

    expect(await getSurveyLinkPause(surveyId)).toBeNull();
  });
});

describe("the gates each Link sets", () => {
  test("PIN and email verification apply per Link, and the survey the page renders carries the Link's", async () => {
    const { surveyId } = await seedInviteSurvey({ pin: "1234" });
    const open = await addLink(surveyId, { isVerifyEmailEnabled: true });

    const viaSurveyLink = await entry(surveyId);
    expect(viaSurveyLink).toMatchObject({
      decision: "allow",
      gates: { pin: true, verifyEmail: false },
      survey: { pin: "1234", isVerifyEmailEnabled: false },
    });

    const viaOpen = await entry(open.id);
    expect(viaOpen).toMatchObject({
      decision: "allow",
      gates: { pin: false, verifyEmail: true },
      survey: { pin: null, isVerifyEmailEnabled: true },
    });
  });

  test("reCAPTCHA and the share card come from the Link", async () => {
    const { surveyId } = await seedInviteSurvey();
    const shareCard = { title: { default: "From the newsletter" } };
    const guarded = await addLink(surveyId, {
      recaptcha: { enabled: true, threshold: 0.5 },
      metadata: shareCard,
    });

    expect(await entry(guarded.id)).toMatchObject({
      decision: "allow",
      gates: { recaptcha: true },
      survey: { recaptcha: { enabled: true, threshold: 0.5 }, metadata: shareCard },
    });
    expect(await entry(surveyId)).toMatchObject({ decision: "allow", gates: { recaptcha: false } });
  });
});

describe("pretty URLs", () => {
  test("a pretty URL leads to its Link: the Survey link's to the survey ID, another Link's to its own ID", async () => {
    const { surveyId } = await seedInviteSurvey();
    await prisma.survey.update({ where: { id: surveyId }, data: { slug: "feedback" } });
    const newsletter = await addLink(surveyId, { slug: "newsletter" });

    expect(await getLinkPathForSlug("feedback")).toBe(`/s/${surveyId}`);
    expect(await getLinkPathForSlug("newsletter")).toBe(`/s/${newsletter.id}`);
    expect(await getLinkPathForSlug("nothing-here")).toBeNull();
  });

  test("a pretty URL of a survey the page wouldn't serve is not found", async () => {
    const { surveyId } = await seedInviteSurvey({ status: "draft" });
    await prisma.survey.update({ where: { id: surveyId }, data: { slug: "not-yet" } });

    expect(await getLinkPathForSlug("not-yet")).toBeNull();
  });
});

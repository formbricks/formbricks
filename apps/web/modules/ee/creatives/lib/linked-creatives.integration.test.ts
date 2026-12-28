import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { findSurveyOutboundBlockers } from "@/app/api/v3/surveys/visibility/blockers";
import { resetDb } from "@/integration/reset-db";
import { queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { purgeExpiredArchivedSurveys } from "@/modules/survey/archive/lib/process-survey-archive-purge-job";
import { deleteSurvey } from "@/modules/survey/lib/surveys";
import {
  LINKED_CREATIVES_READ_LIMIT,
  PopupLinkedCreativesError,
  SurveyLinkedCreativesError,
  assertNoPopupsShowingSurvey,
} from "./linked-creatives";
import { deleteCreative } from "./service";
import { isAppSurveyBlockedFromPublishing } from "./survey-publish";

/**
 * The survey side of a creative's Destination against a real PostgreSQL: the queries behind the
 * delete guard, the unlink before a delete (the Destination foreign key is NO ACTION), the
 * purge, and the creative visibility blockers. The Pop-up side too: a Pop-up's openers hold it the same
 * way (`findPopupOpeners`, `lockPopupForDelete`, `unlinkArchivedPopupOpeners` behind `deleteCreative`).
 */

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;

let organizationId: string;
let workspaceId: string;

const createSurvey = async (data: { archivedAt?: Date } = {}) =>
  (await prisma.survey.create({ data: { name: "Site visit", type: "app", workspaceId, ...data } })).id;

const createCreative = async (name: string, surveyId: string | null, archivedAt: Date | null = null) =>
  (
    await prisma.creative.create({
      data: {
        name,
        type: "feedbackButton",
        status: "inProgress",
        workspaceId,
        surveyId,
        archivedAt,
        content: {},
        styling: {},
      },
    })
  ).id;

/** A Pop-up linked to the survey: holding it in a Survey item, or opening it from its Button. */
const createPopup = async (
  name: string,
  surveyId: string,
  holds: "survey" | "button",
  archivedAt: Date | null = null
) =>
  (
    await prisma.creative.create({
      data: {
        name,
        type: "popup",
        status: "inProgress",
        workspaceId,
        surveyId,
        archivedAt,
        content: {
          sections: [
            {
              id: "section",
              items: [holds === "survey" ? { id: "item", type: "survey" } : { id: "item", type: "button" }],
            },
          ],
        },
        styling: {},
      },
    })
  ).id;

const surveyIdOf = async (creativeId: string) =>
  (await prisma.creative.findUniqueOrThrow({ where: { id: creativeId }, select: { surveyId: true } }))
    .surveyId;

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDb();
  organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
});

describe("deleting a survey that creatives open", () => {
  test("is refused while a non-archived creative links it, naming that one only", async () => {
    const surveyId = await createSurvey();
    const tab = await createCreative("Feedback tab", surveyId);
    await createCreative("Old tab", surveyId, new Date());

    const refusal = await deleteSurvey(surveyId).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
    expect((refusal as SurveyLinkedCreativesError).creatives).toEqual([{ id: tab, name: "Feedback tab" }]);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(1);
    expect(await surveyIdOf(tab)).toBe(surveyId);
  });

  test("goes through when only archived creatives open it, unlinking them first", async () => {
    const surveyId = await createSurvey();
    const archived = await createCreative("Old tab", surveyId, new Date());
    const elsewhere = await createCreative("Other tab", await createSurvey());
    const onCreativesUnlinked = vi.fn();

    await deleteSurvey(surveyId, { onCreativesUnlinked });

    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await surveyIdOf(archived)).toBeNull();
    expect(await surveyIdOf(elsewhere)).not.toBeNull();
    expect(onCreativesUnlinked).toHaveBeenCalledWith([{ id: archived, name: "Old tab" }], { organizationId });
  });
});

describe("a survey a Pop-up shows", () => {
  test("can't be deleted, the refusal naming the Pop-up", async () => {
    const surveyId = await createSurvey();
    const popup = await createPopup("Spring sale", surveyId, "survey");

    const refusal = await deleteSurvey(surveyId).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
    expect((refusal as SurveyLinkedCreativesError).creatives).toEqual([{ id: popup, name: "Spring sale" }]);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(1);
  });

  test("publishes without a trigger of its own", async () => {
    const surveyId = await createSurvey();
    await createPopup("Spring sale", surveyId, "survey");

    expect(
      await isAppSurveyBlockedFromPublishing({
        surveyId,
        workspaceId,
        type: "app",
        status: "inProgress",
        triggers: [],
      })
    ).toBe(false);
  });

  test("can't become a link survey while a non-archived Pop-up shows it; a Button or an archived one don't count", async () => {
    const surveyId = await createSurvey();
    await createPopup("Newsletter", surveyId, "button");
    await createPopup("Old sale", surveyId, "survey", new Date());
    await createCreative("Feedback tab", surveyId);

    await expect(assertNoPopupsShowingSurvey(prisma, { surveyId, workspaceId })).resolves.toBeUndefined();

    const popup = await createPopup("Spring sale", surveyId, "survey");
    const refusal = await assertNoPopupsShowingSurvey(prisma, { surveyId, workspaceId }).catch(
      (error: unknown) => error
    );

    expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
    expect(refusal).toMatchObject({
      blockedChange: "linkType",
      creatives: [{ id: popup, name: "Spring sale" }],
    });
  });
});

describe("the 30-day archive purge", () => {
  test("purges a survey creatives still open, unlinking every one with a system audit entry", async () => {
    const surveyId = await createSurvey({ archivedAt: new Date(Date.now() - 31 * DAY) });
    const tab = await createCreative("Feedback tab", surveyId);
    const archived = await createCreative("Old tab", surveyId, new Date());

    expect(await purgeExpiredArchivedSurveys()).toBe(1);

    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await surveyIdOf(tab)).toBeNull();
    expect(await surveyIdOf(archived)).toBeNull();
    for (const creativeId of [tab, archived]) {
      expect(queueAuditEventWithoutRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "updated",
          targetType: "creative",
          targetId: creativeId,
          userType: "system",
          organizationId,
          oldObject: { surveyId },
          newObject: { surveyId: null },
        })
      );
    }
  });

  test("unlinks and audits every creative even when more open the survey than one read returns", async () => {
    const surveyId = await createSurvey({ archivedAt: new Date(Date.now() - 31 * DAY) });
    const count = LINKED_CREATIVES_READ_LIMIT + 1;
    await prisma.creative.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        name: `Tab ${String(index).padStart(3, "0")}`,
        type: "feedbackButton" as const,
        status: "inProgress" as const,
        workspaceId,
        surveyId,
        content: {},
        styling: {},
      })),
    });

    expect(await purgeExpiredArchivedSurveys()).toBe(1);

    expect(await prisma.creative.count({ where: { workspaceId, surveyId: { not: null } } })).toBe(0);
    const creativeAudits = vi
      .mocked(queueAuditEventWithoutRequest)
      .mock.calls.filter(([event]) => event.targetType === "creative");
    expect(creativeAudits).toHaveLength(count);
  });
});

describe("findSurveyOutboundBlockers", () => {
  test("lists the survey's non-archived creatives as creative blockers, and nothing else of theirs", async () => {
    const surveyId = await createSurvey();
    const tab = await createCreative("Feedback tab", surveyId);
    await createCreative("Old tab", surveyId, new Date());
    await createCreative("Other tab", await createSurvey());

    expect(await findSurveyOutboundBlockers(surveyId, workspaceId)).toEqual([
      { id: tab, name: "Feedback tab", type: "creative" },
    ]);
  });
});

describe("deleting a Pop-up that creatives open", () => {
  const createLinkedPopup = async () =>
    (
      await prisma.creative.create({
        data: { name: "Beta pop-up", type: "popup", workspaceId, content: {}, styling: {} },
      })
    ).id;
  const createOpener = async (name: string, popupId: string, archivedAt: Date | null = null) =>
    (
      await prisma.creative.create({
        data: { name, type: "banner", workspaceId, popupId, archivedAt, content: {}, styling: {} },
      })
    ).id;
  const popupIdOf = async (creativeId: string) =>
    (await prisma.creative.findUniqueOrThrow({ where: { id: creativeId }, select: { popupId: true } }))
      .popupId;

  test("is refused while a non-archived opener links it, naming that one only", async () => {
    const popupId = await createLinkedPopup();
    const banner = await createOpener("Sign-up banner", popupId);
    await createOpener("Old banner", popupId, new Date());

    const refusal = await deleteCreative(popupId, workspaceId, "popup").catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(PopupLinkedCreativesError);
    expect((refusal as PopupLinkedCreativesError).creatives).toEqual([
      { id: banner, name: "Sign-up banner" },
    ]);
    expect(await prisma.creative.count({ where: { id: popupId } })).toBe(1);
    expect(await popupIdOf(banner)).toBe(popupId);
  });

  test("goes through when only archived openers link it, unlinking them first", async () => {
    const popupId = await createLinkedPopup();
    const old = await createOpener("Old banner", popupId, new Date());

    expect(await deleteCreative(popupId, workspaceId, "popup")).toEqual([{ id: old, name: "Old banner" }]);
    expect(await prisma.creative.count({ where: { id: popupId } })).toBe(0);
    expect(await popupIdOf(old)).toBeNull();
  });

  test("the foreign key refuses deleting a Pop-up an opener still links, but not deleting its workspace", async () => {
    const popupId = await createLinkedPopup();
    const banner = await createOpener("Sign-up banner", popupId);

    await expect(prisma.creative.delete({ where: { id: popupId } })).rejects.toThrow(/foreign key/i);

    await prisma.workspace.delete({ where: { id: workspaceId } });
    expect(await prisma.creative.count({ where: { id: { in: [popupId, banner] } } })).toBe(0);
  });
});

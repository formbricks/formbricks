import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TApiOwner, seedOwner } from "@/integration/api-routes";
import { resetDb } from "@/integration/reset-db";
import { assertNewlyAttachedSurveysAttachable } from "@/lib/survey/visibility/outbound";
import { type TWebhookSaveGuard, updateWebhook } from "@/modules/integrations/webhooks/lib/webhook";

/**
 * ENG-7147 against real Postgres: a webhook save checks the surveys it adds against the row it locks, so a
 * save racing another one can't restore a foreign survey id the other save removed.
 */
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

const guard: TWebhookSaveGuard = (tx, stored) =>
  assertNewlyAttachedSurveysAttachable(stored.workspaceId, surveyIdsSent, stored.surveyIds, tx);
let surveyIdsSent: string[] = [];

let owner: TApiOwner;
let foreignSurveyId: string;
let webhookId: string;

beforeEach(async () => {
  await resetDb();
  owner = await seedOwner();
  const stranger = await seedOwner("stranger");
  foreignSurveyId = (
    await prisma.survey.create({
      data: { name: "Foreign", type: "link", status: "inProgress", workspaceId: stranger.workspaceId },
    })
  ).id;
  // A legacy row: stored before the guard existed, holding another workspace's survey.
  webhookId = (
    await prisma.webhook.create({
      data: {
        name: "Legacy",
        url: "https://example.com/legacy",
        source: "user",
        triggers: ["responseFinished"],
        surveyIds: [foreignSurveyId],
        workspaceId: owner.workspaceId,
      },
    })
  ).id;
});

const storedSurveyIds = async () =>
  (await prisma.webhook.findUniqueOrThrow({ where: { id: webhookId } })).surveyIds;

describe("updateWebhook with the attach guard", () => {
  test("keeps a legacy foreign id an edit doesn't add, and refuses it once it was removed", async () => {
    surveyIdsSent = [foreignSurveyId];
    await expect(
      updateWebhook(webhookId, { name: "Renamed", surveyIds: surveyIdsSent }, guard)
    ).resolves.toBe(true);

    surveyIdsSent = [];
    await updateWebhook(webhookId, { surveyIds: surveyIdsSent }, guard);
    surveyIdsSent = [foreignSurveyId];
    await expect(updateWebhook(webhookId, { surveyIds: surveyIdsSent }, guard)).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
    expect(await storedSurveyIds()).toEqual([]);
  });

  test("waits for a save holding the row, then checks against what that save committed", async () => {
    let releaseHolder!: () => void;
    let holderLocked!: () => void;
    const locked = new Promise<void>((resolve) => (holderLocked = resolve));
    const release = new Promise<void>((resolve) => (releaseHolder = resolve));

    // Save B: locks the row and removes the foreign id, committing only when released.
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Webhook" WHERE "id" = ${webhookId} FOR UPDATE`;
      await tx.webhook.update({ where: { id: webhookId }, data: { surveyIds: [] } });
      holderLocked();
      await release;
    });
    await locked;

    // Save A: read its baseline while the id was still stored, and sends it back.
    surveyIdsSent = [foreignSurveyId];
    let settled = false;
    const staleSave = updateWebhook(webhookId, { surveyIds: surveyIdsSent }, guard).finally(() => {
      settled = true;
    });
    staleSave.catch(() => undefined);
    // Without the row lock, the save would have read the old row and finished by now.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    releaseHolder();
    await holder;

    await expect(staleSave).rejects.toBeInstanceOf(ResourceNotFoundError);
    expect(await storedSurveyIds()).toEqual([]);
  });
});

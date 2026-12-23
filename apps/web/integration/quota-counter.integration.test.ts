import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ZSurveyQuotaInput } from "@formbricks/types/quota";
import { updateResponseWithQuotaEvaluation as edit } from "@/app/api/v1/management/responses/[responseId]/lib/response";
import { createResponseWithQuotaEvaluation as submit } from "@/app/api/v1/management/responses/lib/response";
import { startWhileLocked, waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { seedEndingQuota, seedInviteSurvey } from "@/integration/survey-invite-fixture";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { createQuota, getQuotas, updateQuota } from "@/modules/ee/quotas/lib/quotas";

beforeEach(async () => {
  await resetDb();
});

// Compare every quota, including ones that dropped out of the live count altogether.
const expectCounters = async (surveyId: string) => {
  const quotas = await prisma.surveyQuota.findMany({ where: { surveyId } });
  const live = await prisma.responseQuotaLink.groupBy({
    by: ["quotaId"],
    where: {
      quota: { surveyId },
      status: "screenedIn",
      OR: [{ quota: { countPartialSubmissions: true } }, { response: { finished: true } }],
    },
    _count: { responseId: true },
  });
  for (const quota of quotas) {
    const count = live.find((row) => row.quotaId === quota.id)?._count.responseId ?? 0;
    expect(quota.screenedInCount, quota.name).toBe(count);
  }
};

test("a repeated partial save counts once and failing the condition removes that contribution", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const data = { segment: "premium" };
  const response = await submit({ workspaceId, surveyId, data, finished: false });
  await expectCounters(surveyId);
  await edit(response.id, surveyId, { data, finished: false });
  await expectCounters(surveyId);
  await edit(response.id, surveyId, { data: { segment: "basic" } });
  await expectCounters(surveyId);
  expect(await prisma.responseQuotaLink.count({ where: { responseId: response.id } })).toBe(0);
});

test("changing the partial setting recounts existing links in both directions", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const input = ZSurveyQuotaInput.parse(quota);
  const data = { segment: "premium" };
  await submit({ workspaceId, surveyId, data, finished: false });
  await expectCounters(surveyId);
  await submit({ workspaceId, surveyId, data, finished: true });
  await expectCounters(surveyId);
  await updateQuota({ ...input, countPartialSubmissions: false }, quota.id);
  await expectCounters(surveyId);
  expect(await updateQuota(input, quota.id)).not.toHaveProperty("screenedInCount");
  await expectCounters(surveyId);
});

test("a settings edit waits for a submission and recounts its committed link", async () => {
  const { surveyId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const quotaContext = await loadQuotaEvaluationContext(surveyId);
  await startWhileLocked(
    async (tx) => {
      const data = { segment: "premium" };
      const response = await tx.response.create({ data: { surveyId, data, finished: false } });
      await evaluateResponseQuotas({
        tx,
        quotaContext,
        responseId: response.id,
        surveyId,
        data,
        responseFinished: false,
      });
      const stored = await tx.surveyQuota.findUniqueOrThrow({ where: { id: quota.id } });
      expect(stored.screenedInCount).toBe(1);
    },
    () => updateQuota({ ...ZSurveyQuotaInput.parse(quota), countPartialSubmissions: false }, quota.id)
  );
  await expectCounters(surveyId);
}, 20_000);

test("finishing counts existing and new finished-only links once and leaves partial counts alone", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const input = ZSurveyQuotaInput.parse(quota);
  const existing = await createQuota({ ...input, name: "Existing link" });
  await createQuota({ ...input, name: "New link", countPartialSubmissions: false });
  const response = await submit({ workspaceId, surveyId, data: { segment: "premium" }, finished: false });
  await expectCounters(surveyId);
  await updateQuota({ ...input, name: existing.name, countPartialSubmissions: false }, existing.id);
  await expectCounters(surveyId);
  for (const finished of [true, true, false]) {
    await edit(response.id, surveyId, { finished });
    await expectCounters(surveyId);
  }
  expect(await prisma.responseQuotaLink.count({ where: { responseId: response.id } })).toBe(3);
});

test("screening out a response on completion removes only its previous contribution", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const input = ZSurveyQuotaInput.parse(quota);
  const other = await createQuota({ ...input, name: "Finished only" });
  const data = { segment: "premium" };
  const response = await submit({ workspaceId, surveyId, data, finished: false });
  await expectCounters(surveyId);
  await submit({ workspaceId, surveyId, data, finished: true });
  await expectCounters(surveyId);
  await updateQuota({ ...input, limit: 1 }, quota.id);
  await expectCounters(surveyId);
  await updateQuota({ ...input, name: other.name, limit: 1, countPartialSubmissions: false }, other.id);
  await expectCounters(surveyId);
  await edit(response.id, surveyId, { finished: true });
  await expectCounters(surveyId);
  expect(
    await prisma.responseQuotaLink.count({ where: { responseId: response.id, status: "screenedOut" } })
  ).toBe(2);
});

test("endSurvey counts a previously linked finished-only quota", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  await seedEndingQuota({ surveyId });
  const input = {
    surveyId,
    name: "Everyone",
    limit: 10,
    action: "continueSurvey" as const,
    endingCardId: null,
    logic: { connector: "and" as const, conditions: [] },
    countPartialSubmissions: true,
  };
  const quota = await createQuota(input);
  const response = await submit({ workspaceId, surveyId, data: {}, finished: false });
  await expectCounters(surveyId);
  await updateQuota({ ...input, countPartialSubmissions: false }, quota.id);
  await expectCounters(surveyId);
  const ended = await edit(response.id, surveyId, { data: { segment: "vip" } });
  expect(ended.finished).toBe(true);
  await expectCounters(surveyId);
});

test("rolling back screening restores both the link and the counter", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const response = await submit({ workspaceId, surveyId, data: {}, finished: false });
  const quotaContext = await loadQuotaEvaluationContext(surveyId);
  await expect(
    prisma.$transaction(async (tx) => {
      await evaluateResponseQuotas({
        tx,
        quotaContext,
        responseId: response.id,
        surveyId,
        data: { segment: "premium" },
        responseFinished: false,
      });
      const quota = await tx.surveyQuota.findFirstOrThrow({ where: { surveyId } });
      expect(quota.screenedInCount).toBe(1);
      throw new Error("roll back screening");
    })
  ).rejects.toThrow("roll back screening");
  expect(await prisma.responseQuotaLink.count({ where: { responseId: response.id } })).toBe(0);
  await expectCounters(surveyId);
});

test("a submission waiting behind a toggle uses the committed setting for its delta", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const response = await startWhileLocked(
    (tx) => tx.surveyQuota.update({ where: { id: quota.id }, data: { countPartialSubmissions: false } }),
    () => submit({ workspaceId, surveyId, data: { segment: "premium" }, finished: false })
  );
  expect(await prisma.responseQuotaLink.count({ where: { responseId: response.id } })).toBe(1);
  await expectCounters(surveyId);
  await edit(response.id, surveyId, { finished: true });
  await expectCounters(surveyId);
}, 20_000);

// A link insert takes KEY SHARE on its quota. Once the editor is waiting on that lock,
// the submission still has to be able to take NO KEY UPDATE for its counter.
test("renaming while toggling cannot deadlock a submission between its link and counter writes", async () => {
  const { surveyId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const editInput = { ...ZSurveyQuotaInput.parse(quota), name: "Renamed", countPartialSubmissions: false };
  let editing: ReturnType<typeof updateQuota> | undefined;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SurveyQuota" WHERE id = ${quota.id} FOR KEY SHARE`;
      editing = updateQuota(editInput, quota.id);
      void editing.catch(() => undefined);
      await waitForBlockOn(tx);
      await tx.$queryRaw`SELECT id FROM "SurveyQuota" WHERE id = ${quota.id} FOR NO KEY UPDATE NOWAIT`;
    });
  } finally {
    await editing;
  }
  expect(await getQuotas(surveyId)).toMatchObject([{ name: "Renamed", countPartialSubmissions: false }]);
}, 20_000);

test("completion still counts an existing link if quota definitions could not load", async () => {
  const { surveyId, workspaceId } = await seedInviteSurvey();
  const [quota] = await getQuotas(surveyId);
  const data = { segment: "premium" };
  const response = await submit({ workspaceId, surveyId, data, finished: false });
  await updateQuota({ ...ZSurveyQuotaInput.parse(quota), countPartialSubmissions: false }, quota.id);
  await expectCounters(surveyId);
  await prisma.$transaction(async (tx) => {
    await tx.response.update({ where: { id: response.id }, data: { finished: true } });
    await evaluateResponseQuotas({
      tx,
      quotaContext: null,
      responseId: response.id,
      surveyId,
      data,
      wasFinished: false,
      responseFinished: true,
    });
  });
  expect(await prisma.responseQuotaLink.count({ where: { responseId: response.id } })).toBe(1);
  await expectCounters(surveyId);
});

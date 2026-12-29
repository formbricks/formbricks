import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  WORKFLOW_SAMPLE_LAST_CALL_SOURCE,
  WORKFLOW_SAMPLE_LAST_TEST_SUFFIX,
  ZWorkflowRunData,
  ZWorkflowTriggerRunPayload,
} from "@formbricks/workflows";
import { resetDb } from "@/integration/reset-db";
import { getOrganizationUsage } from "@/modules/organization/usage/lib/usage";
import { runWorkflowRunRetention } from "./run-retention";

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsWorkflowsEnabled: vi.fn(() => Promise.resolve(true)),
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

describe("workflow run retention (real Postgres)", () => {
  let organizationId: string;
  let workspaceId: string;
  let workflowId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "ACME Inc." } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Retail Banking", organizationId } })).id;
    workflowId = (
      await prisma.workflow.create({
        data: { name: "Notify the team", workspaceId, definition: { nodes: [], edges: [] } as never },
      })
    ).id;
  });

  const addRun = async ({
    finishedDaysAgo,
    createdDaysAgo = finishedDaysAgo ?? 1,
    isDryRun = false,
    webhook = true,
  }: {
    finishedDaysAgo: number | null;
    createdDaysAgo?: number;
    isDryRun?: boolean;
    webhook?: boolean;
  }) => {
    const triggeredAt = ago(createdDaysAgo).toISOString();
    const run = await prisma.workflowRun.create({
      data: {
        workflowId,
        workspaceId,
        isDryRun,
        status: finishedDaysAgo === null ? "running" : "failed",
        triggerType: webhook ? "webhook" : "response.completed",
        triggerPayload: (webhook
          ? { type: "webhook", workspaceId, payload: { email: "jane@example.com" }, triggeredAt }
          : {
              type: "response.completed",
              workspaceId,
              surveyId: "clsurvey0000000000000000",
              responseId: "clresponse00000000000000",
              data: { email: "jane@example.com" },
              triggeredAt,
            }) as never,
        data: { steps: [{ stepId: "send", stepType: "send_email", status: "failed" }] } as never,
        error: "Could not send to jane@example.com",
        callerIp: webhook ? "203.0.113.7" : null,
        createdAt: ago(createdDaysAgo),
        startedAt: ago(createdDaysAgo),
        finishedAt: finishedDaysAgo === null ? null : ago(finishedDaysAgo),
        logs: {
          create: {
            sequence: 0,
            stepId: "send",
            stepType: "send_email",
            status: "failed",
            input: { to: "jane@example.com" },
            output: { recipient: "jane@example.com" },
            error: "Mailbox jane@example.com is full",
          },
        },
      },
    });
    return run.id;
  };

  const readRun = (id: string) => prisma.workflowRun.findUnique({ where: { id }, include: { logs: true } });

  test("clears an old run's content and keeps its record", async () => {
    const webhookRun = await addRun({ finishedDaysAgo: 91 });
    const responseRun = await addRun({ finishedDaysAgo: 120, webhook: false });
    const before = await readRun(webhookRun);

    const result = await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    expect(result.runContentCleared).toBe(2);
    const after = await readRun(webhookRun);
    expect(after).toMatchObject({
      status: "failed",
      triggerType: "webhook",
      workflowId,
      workspaceId,
      createdAt: before?.createdAt,
      startedAt: before?.startedAt,
      finishedAt: before?.finishedAt,
      updatedAt: before?.updatedAt,
      error: null,
      callerIp: null,
      contentDeletedAt: NOW,
      contentRetentionDays: 90,
    });
    expect(after?.triggerPayload).toEqual({
      type: "webhook",
      workspaceId,
      payload: {},
      triggeredAt: ago(91).toISOString(),
    });
    expect(after?.data).toEqual({});
    expect(after?.logs).toEqual([
      expect.objectContaining({ status: "failed", input: {}, output: {}, error: null }),
    ]);
    // The run resource still parses what is left.
    expect(ZWorkflowTriggerRunPayload.safeParse(after?.triggerPayload).success).toBe(true);
    expect(ZWorkflowRunData.safeParse(after?.data).success).toBe(true);

    const response = await readRun(responseRun);
    expect(response?.triggerPayload).toEqual({
      type: "response.completed",
      workspaceId,
      surveyId: "clsurvey0000000000000000",
      responseId: "clresponse00000000000000",
      triggeredAt: ago(120).toISOString(),
    });
    expect(ZWorkflowTriggerRunPayload.safeParse(response?.triggerPayload).success).toBe(true);
  });

  test("keeps the content of recent runs and of runs that have not finished", async () => {
    const recent = await addRun({ finishedDaysAgo: 89 });
    const unfinished = await addRun({ finishedDaysAgo: null, createdDaysAgo: 200 });

    await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    for (const id of [recent, unfinished]) {
      const run = await readRun(id);
      expect(run?.contentDeletedAt).toBeNull();
      expect(run?.callerIp).toBe("203.0.113.7");
      expect(run?.logs[0].input).toEqual({ to: "jane@example.com" });
    }
  });

  test("is safe to rerun: a second pass changes nothing", async () => {
    const id = await addRun({ finishedDaysAgo: 100 });
    await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });
    const first = await readRun(id);

    const later = new Date(NOW.getTime() + DAY);
    const result = await runWorkflowRunRetention({ now: later, retentionDays: 30 });

    expect(result.runContentCleared).toBe(0);
    expect(await readRun(id)).toEqual(first);
  });

  test("drains in bounded batches", async () => {
    for (let i = 0; i < 5; i += 1) await addRun({ finishedDaysAgo: 100 + i });

    const first = await runWorkflowRunRetention({ now: NOW, retentionDays: 90, batchSize: 2, maxBatches: 2 });
    const second = await runWorkflowRunRetention({
      now: NOW,
      retentionDays: 90,
      batchSize: 2,
      maxBatches: 2,
    });

    expect(first.runContentCleared).toBe(4);
    expect(second.runContentCleared).toBe(1);
  });

  test("leaves usage counts for an old range unchanged", async () => {
    await addRun({ finishedDaysAgo: 100 });
    await addRun({ finishedDaysAgo: 120, webhook: false });
    await addRun({ finishedDaysAgo: 5 });
    const usage = () =>
      getOrganizationUsage({
        organizationId,
        range: { from: ago(365), to: ago(30) },
        timeZone: "UTC",
        now: NOW,
      });
    const before = await usage();
    expect(before.totals.workflowRunCount).toBe(2);

    await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    expect(await usage()).toEqual(before);
  });

  /** A Schedule firing, `createdDaysAgo` days ago: a run that finished, or a skipped row (ADR 0084). */
  const addScheduleRun = async ({ createdDaysAgo, skipped }: { createdDaysAgo: number; skipped: boolean }) =>
    (
      await prisma.workflowRun.create({
        data: {
          workflowId,
          workspaceId,
          status: skipped ? "skipped" : "completed",
          triggerType: "schedule",
          triggerPayload: {
            type: "schedule",
            workspaceId,
            scheduledAt: "2026-08-03T09:00:00+02:00",
            date: "2026-08-03",
            timeZone: "Europe/Berlin",
            triggeredAt: ago(createdDaysAgo).toISOString(),
            ...(skipped
              ? {
                  skip: {
                    reason: "previous_run_unfinished",
                    count: 1,
                    firstScheduledAt: "2026-08-03T09:00:00+02:00",
                    lastScheduledAt: "2026-08-03T09:00:00+02:00",
                  },
                }
              : {}),
          } as never,
          createdAt: ago(createdDaysAgo),
          finishedAt: skipped ? null : ago(createdDaysAgo),
        },
      })
    ).id;

  test("deletes skipped rows whole after the retention period, and keeps newer ones", async () => {
    const old = await addScheduleRun({ createdDaysAgo: 91, skipped: true });
    const fresh = await addScheduleRun({ createdDaysAgo: 89, skipped: true });

    const result = await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    expect(result.skippedRunsDeleted).toBe(1);
    expect(await readRun(old)).toBeNull();
    expect(await readRun(fresh)).not.toBeNull();
  });

  test("a cleared Schedule run keeps its scheduled time, so its payload still parses", async () => {
    const runId = await addScheduleRun({ createdDaysAgo: 100, skipped: false });

    await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    const run = await readRun(runId);
    expect(run?.contentDeletedAt).not.toBeNull();
    expect(ZWorkflowTriggerRunPayload.parse(run?.triggerPayload)).toMatchObject({
      type: "schedule",
      scheduledAt: "2026-08-03T09:00:00+02:00",
    });
  });

  test("a skipped row is not counted as usage", async () => {
    await addScheduleRun({ createdDaysAgo: 5, skipped: true });
    await addScheduleRun({ createdDaysAgo: 5, skipped: false });

    const usage = await getOrganizationUsage({
      organizationId,
      range: { from: ago(30), to: NOW },
      timeZone: "UTC",
      now: NOW,
    });

    expect(usage.totals.workflowRunCount).toBe(1);
  });

  test("deletes Test runs older than 7 days and keeps newer ones", async () => {
    const old = await addRun({ finishedDaysAgo: 8, isDryRun: true });
    const fresh = await addRun({ finishedDaysAgo: 6, isDryRun: true });

    const result = await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    expect(result.testRunsDeleted).toBe(1);
    expect(await readRun(old)).toBeNull();
    expect(await prisma.workflowRunLog.count({ where: { runId: old } })).toBe(0);
    expect(await readRun(fresh)).not.toBeNull();
  });

  test("deletes received calls and test answers not updated for the retention period, never what editors set", async () => {
    const addSample = (source: string) =>
      prisma.workflowSample.create({
        data: { workflowId, workspaceId, source, sample: { email: "jane@example.com" } as never },
      });
    const staleCall = await addSample(WORKFLOW_SAMPLE_LAST_CALL_SOURCE);
    const staleTest = await addSample(`http-step${WORKFLOW_SAMPLE_LAST_TEST_SUFFIX}`);
    const freshTest = await addSample(`other-step${WORKFLOW_SAMPLE_LAST_TEST_SUFFIX}`);
    // Set by editors (ADRs 0052 and 0054): kept however old.
    const expectedPayload = await addSample("trigger");
    const expectedResponse = await addSample("http-step");
    // `updatedAt` is client-managed by Prisma, so age the rows directly.
    const aged = [staleCall.id, staleTest.id, expectedPayload.id, expectedResponse.id];
    for (const id of aged) {
      await prisma.$executeRaw`UPDATE "WorkflowSample" SET "updated_at" = ${ago(91)} WHERE "id" = ${id}`;
    }

    const result = await runWorkflowRunRetention({ now: NOW, retentionDays: 90 });

    expect(result.samplesDeleted).toBe(2);
    const left = await prisma.workflowSample.findMany({ where: { workflowId }, select: { id: true } });
    expect(left.map((row) => row.id).sort()).toEqual(
      [freshTest.id, expectedPayload.id, expectedResponse.id].sort()
    );
  });
});

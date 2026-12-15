import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { admitHttpRequestDelivery, admitWorkflowRun } from "./run-admission";
import { WORKFLOW_RUN_WAITED_TOO_LONG_ERROR } from "./run-errors";

/**
 * The cap per organization against real Postgres (ADR 0087): what a worker that picks up a run job
 * decides from the rows, and the rows it leaves. Two workers at once can only be told apart from one
 * by a real database with the claims in flight together.
 */

const NOW = new Date("2026-12-04T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;

let workspaceId: string;
let workflowId: string;

const seedWorkspace = async (name: string) => {
  const organization = await prisma.organization.create({ data: { name } });
  const workspace = await prisma.workspace.create({ data: { name, organizationId: organization.id } });
  const workflow = await prisma.workflow.create({
    data: {
      name: "Notify the team",
      workspaceId: workspace.id,
      definition: { nodes: [], edges: [] } as never,
    },
  });
  return { organizationId: organization.id, workspaceId: workspace.id, workflowId: workflow.id };
};

const addRun = async (
  input: {
    status?: "queued" | "running" | "completed";
    isDryRun?: boolean;
    createdAt?: Date;
    startedAt?: Date | null;
    nextAttemptAt?: Date | null;
    updatedAt?: Date;
    inWorkspace?: { workspaceId: string; workflowId: string };
  } = {}
) => {
  const target = input.inWorkspace
    ? { workspaceId: input.inWorkspace.workspaceId, workflowId: input.inWorkspace.workflowId }
    : { workspaceId, workflowId };
  const run = await prisma.workflowRun.create({
    data: {
      ...target,
      status: input.status ?? "queued",
      isDryRun: input.isDryRun ?? false,
      triggerType: "webhook",
      triggerPayload: {
        type: "webhook",
        workspaceId: target.workspaceId,
        payload: {},
        triggeredAt: NOW.toISOString(),
      } as never,
      createdAt: input.createdAt ?? new Date(NOW.getTime() - 60_000),
      startedAt: input.startedAt ?? (input.status === "running" ? new Date(NOW.getTime() - 30_000) : null),
      nextAttemptAt: input.nextAttemptAt ?? null,
      ...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
    },
  });
  return run.id;
};

/** A "Don't wait" HTTP request of a finished run: sending, with or without its slot (`deliveryStartedAt`). */
const addSendingRequest = async (input: { withSlot: boolean; isDryRun?: boolean }) => {
  const runId = await addRun({ status: "completed", isDryRun: input.isDryRun });
  await prisma.workflowRunLog.create({
    data: {
      runId,
      sequence: 0,
      stepId: "notify",
      stepType: "http_request",
      status: "running",
      startedAt: new Date(NOW.getTime() - 10_000),
      output: {
        mode: "dont_wait",
        delivery: "sending",
        request: { method: "POST", url: "https://example.com/hook", headers: [] },
        ...(input.withSlot ? { deliveryStartedAt: new Date(NOW.getTime() - 5_000).toISOString() } : {}),
      },
    },
  });
};

const admit = (runId: string, organizationConcurrency: number, now = NOW) =>
  admitWorkflowRun({ runId, workspaceId, attempt: 1, now, organizationConcurrency });

const readRun = (id: string) => prisma.workflowRun.findUniqueOrThrow({ where: { id } });

describe("admitting a workflow run under its organization's cap (real Postgres)", () => {
  beforeEach(async () => {
    await resetDb();
    ({ workspaceId, workflowId } = await seedWorkspace("ACME Inc."));
  });

  test("a run under the cap is claimed: running, started now, no next check", async () => {
    await addRun({ status: "running" });
    const runId = await addRun();

    const admission = await admit(runId, 2);

    expect(admission).toEqual({ kind: "admitted", startedAt: NOW });
    expect(await readRun(runId)).toMatchObject({
      status: "running",
      startedAt: NOW,
      attempt: 1,
      nextAttemptAt: null,
    });
  });

  test("a run over the cap stays queued and records its next check, 5 s at first", async () => {
    await addRun({ status: "running" });
    await addRun({ status: "running" });
    const runId = await addRun();

    const admission = await admit(runId, 2);

    expect(admission).toEqual({ kind: "wait", delayMs: 5_000, nextCheckAt: new Date(NOW.getTime() + 5_000) });
    expect(await readRun(runId)).toMatchObject({
      status: "queued",
      startedAt: null,
      nextAttemptAt: new Date(NOW.getTime() + 5_000),
    });
  });

  test("each further check waits twice as long, up to a minute", async () => {
    await addRun({ status: "running" });
    const runId = await addRun();

    const delays: number[] = [];
    let now = NOW;
    for (let check = 0; check < 6; check++) {
      const admission = await admit(runId, 1, now);
      if (admission.kind !== "wait") throw new Error(`expected wait, got ${admission.kind}`);
      delays.push(admission.delayMs);
      now = admission.nextCheckAt;
    }

    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  test("a waiting run takes the slot that frees", async () => {
    const holder = await addRun({ status: "running" });
    const runId = await addRun();
    expect((await admit(runId, 1)).kind).toBe("wait");

    await prisma.workflowRun.update({ where: { id: holder }, data: { status: "completed" } });
    const admission = await admit(runId, 1, new Date(NOW.getTime() + 5_000));

    expect(admission.kind).toBe("admitted");
    expect(await readRun(runId)).toMatchObject({ status: "running", nextAttemptAt: null });
  });

  test("a run that is already running passes, also over the cap, and keeps its start", async () => {
    await addRun({ status: "running" });
    const startedAt = new Date(NOW.getTime() - 90_000);
    const runId = await addRun({ status: "running", startedAt });

    const admission = await admit(runId, 1);

    expect(admission).toEqual({ kind: "admitted", startedAt });
    expect(await readRun(runId)).toMatchObject({ status: "running", startedAt });
  });

  test('"Don\'t wait" requests being sent count toward the cap; one still waiting for its slot does not', async () => {
    await addSendingRequest({ withSlot: true });
    await addSendingRequest({ withSlot: false });
    const runId = await addRun();

    expect((await admit(runId, 1)).kind).toBe("wait");
    expect((await admit(runId, 2, new Date(NOW.getTime() + 5_000))).kind).toBe("admitted");
  });

  test("Test runs and other organizations' runs don't count", async () => {
    await addRun({ status: "running", isDryRun: true });
    await addSendingRequest({ withSlot: true, isDryRun: true });
    const other = await seedWorkspace("Other Org");
    await addRun({ status: "running", inWorkspace: other });
    await addRun({ status: "running", inWorkspace: other });
    const runId = await addRun();

    expect((await admit(runId, 1)).kind).toBe("admitted");
  });

  test("a run that has waited 24 hours fails with its own error instead of waiting again", async () => {
    await addRun({ status: "running" });
    const runId = await addRun({
      createdAt: new Date(NOW.getTime() - 24 * HOUR - 1),
      nextAttemptAt: new Date(NOW.getTime() - 60_000),
    });

    const admission = await admit(runId, 1);

    expect(admission).toEqual({ kind: "waited_too_long" });
    expect(await readRun(runId)).toMatchObject({
      status: "failed",
      error: WORKFLOW_RUN_WAITED_TOO_LONG_ERROR,
      finishedAt: NOW,
    });
  });

  test("a run that is no longer queued or running is left alone", async () => {
    const runId = await addRun({ status: "completed" });

    expect(await admit(runId, 5)).toEqual({ kind: "not_claimable" });
    expect((await readRun(runId)).status).toBe("completed");
  });

  test("a burst of workers at once fills the cap exactly and no further", async () => {
    const CAP = 3;
    const runIds = await Promise.all(Array.from({ length: 20 }, () => addRun()));

    const admissions = await Promise.all(runIds.map((runId) => admit(runId, CAP)));

    expect(admissions.filter((admission) => admission.kind === "admitted")).toHaveLength(CAP);
    expect(admissions.filter((admission) => admission.kind === "wait")).toHaveLength(20 - CAP);
    expect(await prisma.workflowRun.count({ where: { workspaceId, status: "running" } })).toBe(CAP);
  });

  test("two workers at once can't both take the last slot", async () => {
    await addRun({ status: "running" });
    const first = await addRun();
    const second = await addRun();

    const admissions = await Promise.all([admit(first, 2), admit(second, 2)]);

    expect(admissions.map((admission) => admission.kind).sort()).toEqual(["admitted", "wait"]);
    expect(await prisma.workflowRun.count({ where: { workspaceId, status: "running" } })).toBe(2);
  });
});

describe("admitting a \"Don't wait\" HTTP request under its organization's cap (real Postgres)", () => {
  beforeEach(async () => {
    await resetDb();
    ({ workspaceId, workflowId } = await seedWorkspace("ACME Inc."));
  });

  /** A finished run's request handed to its job: sending, no slot yet, started `startedAgoMs` ago. */
  const addWaitingRequest = async (startedAgoMs = 1_000) => {
    const runId = await addRun({ status: "completed" });
    const output = {
      mode: "dont_wait",
      delivery: "sending",
      request: { method: "POST", url: "https://example.com/hook", headers: [] },
    };
    await prisma.workflowRunLog.create({
      data: {
        runId,
        sequence: 0,
        stepId: "notify",
        stepType: "http_request",
        status: "running",
        startedAt: new Date(NOW.getTime() - startedAgoMs),
        output,
      },
    });
    return { runId, output, startedAt: new Date(NOW.getTime() - startedAgoMs) };
  };

  const admitRequest = (
    request: Awaited<ReturnType<typeof addWaitingRequest>>,
    organizationConcurrency: number
  ) =>
    admitHttpRequestDelivery({
      runId: request.runId,
      stepId: "notify",
      workspaceId,
      output: request.output,
      startedAt: request.startedAt,
      now: NOW,
      organizationConcurrency,
    });

  const readOutput = async (runId: string) =>
    (await prisma.workflowRunLog.findFirstOrThrow({ where: { runId, stepId: "notify" } })).output as Record<
      string,
      unknown
    >;

  test("under the cap the request takes its slot: its row is stamped with when it got it", async () => {
    const request = await addWaitingRequest();

    expect(await admitRequest(request, 1)).toEqual({ kind: "admitted" });
    expect(await readOutput(request.runId)).toMatchObject({
      delivery: "sending",
      deliveryStartedAt: NOW.toISOString(),
    });
  });

  test("over the cap it stays sending without a slot, and waits longer the longer it has waited", async () => {
    await addRun({ status: "running" });
    const fresh = await addWaitingRequest(0);
    const older = await addWaitingRequest(30_000);

    expect(await admitRequest(fresh, 1)).toEqual({ kind: "wait", delayMs: 5_000 });
    expect(await admitRequest(older, 1)).toEqual({ kind: "wait", delayMs: 60_000 });
    expect(await readOutput(fresh.runId)).not.toHaveProperty("deliveryStartedAt");
  });

  test("a request that has waited 24 hours for its slot is not sent", async () => {
    await addRun({ status: "running" });
    const request = await addWaitingRequest(24 * HOUR);

    expect(await admitRequest(request, 1)).toEqual({ kind: "waited_too_long" });
    expect(await readOutput(request.runId)).not.toHaveProperty("deliveryStartedAt");
  });

  test("a request another delivery already stamped is not taken again", async () => {
    const request = await addWaitingRequest();
    expect((await admitRequest(request, 5)).kind).toBe("admitted");

    expect(await admitRequest(request, 5)).toEqual({ kind: "not_claimable" });
  });
});

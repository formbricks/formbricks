import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  type JobHandlerOverrides,
  type JobsRuntimeHandle,
  ONE_SHOT_JOB_NAMES,
  startJobsRuntime,
} from "@formbricks/jobs";
import { resetDb } from "@/integration/reset-db";
import { toJobHandlerOverride } from "@/lib/jobs/handler-override";
import type { WorkflowHttpCallResult } from "../http-request/send-http-request";
import type { WorkflowRunEffects } from "./effects";
import { createWorkflowRunJobHandler } from "./process-workflow-run-job";

/**
 * A workflow run executed by a real jobs runtime on a real Redis queue against real Postgres (spec 5.5,
 * Testing Decisions seam 2): what only exists once queue, worker and database are wired together. A run
 * over its organization's cap is put back without using an attempt and starts when a slot frees; a run
 * whose server stops between steps is handed to another runtime and continues from its stored step
 * results; a run job left on the shared queue by a previous release still runs.
 */

const ANSWER: WorkflowHttpCallResult = {
  response: { status: 200, contentType: "application/json", bodyText: '{"ok":true}', truncated: false },
  error: null,
  attempts: 1,
};

/** Two HTTP request steps that wait for their answer, so a step boundary can be watched. */
const definition = {
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: ["first", "second"].map((id) => ({
    id,
    type: "action",
    actionType: "http_request",
    config: {
      method: "GET",
      url: `https://api.example.com/${id}`,
      queryParameters: [],
      headers: [],
      body: "",
      responseMode: "wait",
      continueOnError: false,
    },
  })),
  edges: [
    { id: "trigger-first", source: "trigger", target: "first" },
    { id: "first-second", source: "first", target: "second" },
  ],
};

const waitFor = async (condition: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("condition_not_met");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

describe("a workflow run on the workflow-runs queue (real Redis and Postgres)", () => {
  const prefix = `{formbricks:jobs:workflow-runs-it:${randomUUID()}}`;
  const runtimes: JobsRuntimeHandle[] = [];
  let workspaceId: string;
  let workflowId: string;

  /** Calls the test can hold open, to stop a run in the middle of a step. */
  const calls: { url: string; release: () => void }[] = [];
  let holdCalls = false;
  const effects: WorkflowRunEffects = {
    sendEmail: vi.fn(() => Promise.resolve(true)),
    sendHttpRequest: async (call) => {
      if (!holdCalls) {
        calls.push({ url: call.url, release: () => undefined });
        return ANSWER;
      }
      return new Promise<WorkflowHttpCallResult>((resolve) => {
        calls.push({ url: call.url, release: () => resolve(ANSWER) });
      });
    },
    enqueueHttpRequestDelivery: null,
    createSurveyInvite: vi.fn(),
  };

  const start = async (options: { organizationConcurrency?: number; isStopping?: () => boolean } = {}) => {
    const handler = createWorkflowRunJobHandler(effects, {
      organizationConcurrency: options.organizationConcurrency ?? 5,
      timeLimitMs: 300_000,
      now: () => new Date(),
    });
    // Through the adapter the app registers its handlers with, so what a handler returns reaches the
    // runtime here exactly as it does in the app.
    const overrides: JobHandlerOverrides = {
      [ONE_SHOT_JOB_NAMES.workflowRun]: toJobHandlerOverride(handler),
    };
    const runtime = await startJobsRuntime({
      redisUrl: process.env.REDIS_URL ?? "",
      prefix,
      manageSignals: false,
      jobHandlerOverrides: overrides,
      ...(options.isStopping ? { isStopping: options.isStopping } : {}),
    });
    runtimes.push(runtime);
    return runtime;
  };

  const addRun = async (status: "queued" | "running" = "queued") =>
    (
      await prisma.workflowRun.create({
        data: {
          workflowId,
          workspaceId,
          status,
          triggerType: "webhook",
          triggerPayload: {
            type: "webhook",
            workspaceId,
            payload: { orderId: "o_1" },
            triggeredAt: new Date().toISOString(),
          } as never,
          startedAt: status === "running" ? new Date() : null,
        },
      })
    ).id;

  const enqueueRun = (runtime: JobsRuntimeHandle, runId: string, queueName = "workflow-runs") =>
    runtime.queues[queueName as keyof typeof runtime.queues].add(
      ONE_SHOT_JOB_NAMES.workflowRun,
      { workflowRunId: runId, workflowId, workspaceId },
      { jobId: runId, attempts: 3 }
    );

  const readRun = (id: string) =>
    prisma.workflowRun.findUniqueOrThrow({
      where: { id },
      include: { logs: { orderBy: { sequence: "asc" } } },
    });

  beforeEach(async () => {
    await resetDb();
    calls.length = 0;
    holdCalls = false;
    const organization = await prisma.organization.create({ data: { name: "ACME Inc." } });
    workspaceId = (
      await prisma.workspace.create({ data: { name: "Retail Banking", organizationId: organization.id } })
    ).id;
    workflowId = (
      await prisma.workflow.create({
        data: { name: "Order follow-up", workspaceId, definition: definition as never },
      })
    ).id;
  });

  afterEach(async () => {
    // Let every run finish first: obliterating a queue under an active job, or closing a worker that
    // waits for one, would hang.
    holdCalls = false;
    for (const call of calls) call.release();
    const [first] = runtimes;
    await waitFor(async () => !first || (await first.queues["workflow-runs"].getActiveCount()) === 0).catch(
      () => undefined
    );
    await first?.queues["workflow-runs"].obliterate({ force: true }).catch(() => undefined);
    await first?.queue.obliterate({ force: true }).catch(() => undefined);
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  });

  test("a run over its organization's cap waits queued without using an attempt, and starts when a slot frees", async () => {
    const holder = await addRun("running");
    const runId = await addRun();
    const runtime = await start({ organizationConcurrency: 1 });

    const job = await enqueueRun(runtime, runId);
    await waitFor(async () => (await job.getState()) === "delayed");

    const waiting = await readRun(runId);
    expect(waiting.status).toBe("queued");
    expect(waiting.nextAttemptAt).toBeInstanceOf(Date);
    expect(calls).toHaveLength(0);

    // The slot frees; the delay ends (promoted here rather than waited out).
    await prisma.workflowRun.update({ where: { id: holder }, data: { status: "completed" } });
    const delayed = await runtime.queues["workflow-runs"].getJob(runId);
    await delayed?.promote();
    await waitFor(async () => (await readRun(runId)).status === "completed");

    const finished = await readRun(runId);
    expect(finished.nextAttemptAt).toBeNull();
    // Waiting used no attempt: the run executed on its first.
    expect(finished.attempt).toBe(1);
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.example.com/first",
      "https://api.example.com/second",
    ]);
  }, 30_000);

  test("a run whose server stops between steps continues on another runtime from its stored results, with its clock", async () => {
    let stopping = false;
    holdCalls = true;
    const stoppingRuntime = await start({ isStopping: () => stopping });
    const runId = await addRun();

    await enqueueRun(stoppingRuntime, runId);
    await waitFor(() => calls.length === 1);
    const startedAt = (await readRun(runId)).startedAt;

    // Told to stop while the first step waits: it finishes that step and starts no further one.
    stopping = true;
    holdCalls = false;
    calls[0].release();
    await waitFor(async () => (await stoppingRuntime.queues["workflow-runs"].getWaitingCount()) === 1);
    const handedOver = await readRun(runId);
    expect(handedOver.status).toBe("running");
    expect(handedOver.logs.map((log) => [log.stepId, log.status])).toEqual([["first", "succeeded"]]);

    await start();
    await waitFor(async () => (await readRun(runId)).status === "completed");

    const finished = await readRun(runId);
    expect(finished.startedAt).toEqual(startedAt);
    expect(finished.logs.map((log) => [log.stepId, log.status])).toEqual([
      ["first", "succeeded"],
      ["second", "succeeded"],
    ]);
    // The first call went out once, on the stopping runtime; the second on the other one.
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.example.com/first",
      "https://api.example.com/second",
    ]);
  }, 30_000);

  test("with a run waiting on a slow HTTP step, a job on the shared queue that arrives afterwards starts at once", async () => {
    holdCalls = true;
    const runtime = await start();
    const runId = await addRun();
    await enqueueRun(runtime, runId);
    await waitFor(() => calls.length === 1);

    // The default queue's one slot (BULLMQ_WORKER_CONCURRENCY 1) is free: the run holds a slot of its own.
    const other = await runtime.queue.add("system.test-log", { message: "response pipeline stand-in" });
    await waitFor(async () => (await other.getState()) === "completed");

    expect((await readRun(runId)).status).toBe("running");
  }, 30_000);

  test("a run job a previous release left on the shared queue still runs", async () => {
    const runtime = await start();
    const runId = await addRun();

    await enqueueRun(runtime, runId, "background-jobs");
    await waitFor(async () => (await readRun(runId)).status === "completed");

    expect(calls).toHaveLength(2);
  }, 30_000);
});

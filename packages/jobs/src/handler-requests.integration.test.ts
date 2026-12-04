import { QueueEvents } from "bullmq";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { createWorkerConnection } from "./connection";
import { JOB_NAMES, WORKFLOW_RUNS_QUEUE_NAME } from "./constants";
import { type JobExecutionContext, type JobHandler, putJobBackFirst, putJobBackLater } from "./contracts";
import { createJobsQueue } from "./queue";
import { type JobsRuntimeHandle, startJobsRuntime } from "./runtime";

/**
 * What a job handler can ask the runtime for (ADR 0087, 0088), against a real Redis and real BullMQ
 * workers: its job put back after a delay or at the front of the line, neither using an attempt, and a
 * signal that its process is stopping. Opt-in by URL so ordinary unit runs never touch a Redis.
 */
const redisUrl = process.env.JOBS_INTEGRATION_TEST_REDIS_URL;

const runIds = ["cm8cmpnjj000108jfdr9wrun1", "cm8cmpnjj000108jfdr9wrun2", "cm8cmpnjj000108jfdr9wrun3"];
const jobData = (workflowRunId: string) => ({
  workflowRunId,
  workflowId: "cm8cmpnjj000108jfdr9wflw1",
  workspaceId: "cm8cmpnjj000108jfdr9wksp1",
});

type THandled = { runId: string; attempt: number; at: number; stopping: boolean };

describe.skipIf(!redisUrl)("job handler requests", () => {
  const prefix = `{jobs-handler-requests-${randomUUID()}}`;
  const connection = redisUrl ? createWorkerConnection({ redisUrl }) : undefined;
  const queue = connection
    ? createJobsQueue({ connection, prefix, queueName: WORKFLOW_RUNS_QUEUE_NAME })
    : undefined;
  const runtimes: JobsRuntimeHandle[] = [];

  const start = async (
    handler: JobHandler<unknown>,
    options: { workflowRunsConcurrency?: number; isStopping?: () => boolean } = {}
  ): Promise<JobsRuntimeHandle> => {
    const runtime = await startJobsRuntime({
      redisUrl: redisUrl!,
      prefix,
      manageSignals: false,
      jobHandlerOverrides: { [JOB_NAMES.workflowRun]: handler },
      ...options,
    });
    runtimes.push(runtime);
    return runtime;
  };

  const record =
    (handled: THandled[]) =>
    (data: unknown, context: JobExecutionContext): THandled => {
      const entry = {
        runId: (data as { workflowRunId: string }).workflowRunId,
        attempt: context.attempt,
        at: Date.now(),
        stopping: context.isStopping?.() ?? false,
      };
      handled.push(entry);
      return entry;
    };

  const waitFor = async (condition: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!(await condition())) {
      if (Date.now() > deadline) throw new Error("condition_not_met");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
    await queue!.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue?.close();
    await connection?.quit();
  });

  test("a job put back after a delay waits in the delayed set and runs again without using an attempt", async () => {
    const handled: THandled[] = [];
    const seen = record(handled);
    await start((data, context) => {
      seen(data, context);
      return Promise.resolve(handled.length === 1 ? putJobBackLater(300) : undefined);
    });

    const job = await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[0]), { attempts: 3 });
    await waitFor(() => handled.length === 1);
    await waitFor(() => handled.length === 2);

    expect(handled.map((entry) => entry.attempt)).toEqual([1, 1]);
    expect(handled[1].at - handled[0].at).toBeGreaterThanOrEqual(300);
    const events = new QueueEvents(WORKFLOW_RUNS_QUEUE_NAME, { connection: connection!, prefix });
    try {
      await job.waitUntilFinished(events, 5_000).catch(() => undefined);
    } finally {
      await events.close();
    }
    const finished = await queue!.getJob(job.id!);
    expect(await finished?.getState()).toBe("completed");
    // BullMQ counts the attempt that completed; the put-back counted none.
    expect(finished?.attemptsMade).toBe(1);
  });

  test("a job put back at the front is picked up again before the jobs that waited behind it", async () => {
    const handled: THandled[] = [];
    const seen = record(handled);
    // Both jobs wait before any worker exists, so the order is the queue's and not a race.
    await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[0]), { attempts: 3 });
    await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[1]), { attempts: 3 });
    await start(
      (data, context) => {
        const entry = seen(data, context);
        const firstRunOfFirstJob = entry.runId === runIds[0] && handled.length === 1;
        return Promise.resolve(firstRunOfFirstJob ? putJobBackFirst() : undefined);
      },
      { workflowRunsConcurrency: 1 }
    );

    await waitFor(() => handled.length === 3);
    expect(handled.map((entry) => [entry.runId, entry.attempt])).toEqual([
      [runIds[0], 1],
      [runIds[0], 1],
      [runIds[1], 1],
    ]);
  });

  test("a handler sees its process stopping once the host says so or the runtime starts closing", async () => {
    let hostStopping = false;
    const handled: THandled[] = [];
    const seen = record(handled);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observed: boolean[] = [];
    const runtime = await start(
      async (data, context) => {
        seen(data, context);
        observed.push(context.isStopping?.() ?? false);
        await gate;
        observed.push(context.isStopping?.() ?? false);
      },
      { isStopping: () => hostStopping }
    );

    await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[0]));
    await waitFor(() => handled.length === 1);
    hostStopping = true;
    release();
    await waitFor(() => observed.length === 2);
    expect(observed).toEqual([false, true]);

    // Without a host signal, closing the runtime is what stops it.
    observed = [];
    hostStopping = false;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const second = await start(async (_data, context) => {
      observed.push(context.isStopping?.() ?? false);
      await secondGate;
      observed.push(context.isStopping?.() ?? false);
    });
    await runtime.close();
    await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[1]));
    await waitFor(() => observed.length === 1);
    const closing = second.close();
    releaseSecond();
    await closing;
    expect(observed).toEqual([false, true]);
  });

  test("a stopping process that puts its job back at the front takes no more of it, and another process runs it", async () => {
    const handled: (THandled & { process: string })[] = [];
    let hostStopping = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Draining starts before the host closes the runtime, so the worker is still fetching: without the
    // pause it would take the job it just handed back.
    await start(
      async (data, context) => {
        handled.push({ ...record([])(data, context), process: "stopping" });
        await gate;
        return context.isStopping?.() ? putJobBackFirst() : undefined;
      },
      { isStopping: () => hostStopping }
    );

    await queue!.add(JOB_NAMES.workflowRun, jobData(runIds[0]), { attempts: 3 });
    await waitFor(() => handled.length === 1);
    hostStopping = true;
    release();
    // A fetch the worker had already started before the pause may take the job once more; after that it
    // takes nothing. Give it the time it would need to keep taking the job back, then count.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const takenWhileStopping = handled.length;
    expect(takenWhileStopping).toBeLessThanOrEqual(2);
    expect(await queue!.getWaitingCount()).toBe(1);
    await start((data, context) => {
      handled.push({ ...record([])(data, context), process: "other" });
      return Promise.resolve();
    });
    await waitFor(() => handled.some((entry) => entry.process === "other"));

    expect(handled.every((entry) => entry.attempt === 1)).toBe(true);
    expect(handled.filter((entry) => entry.process === "stopping")).toHaveLength(takenWhileStopping);
  });

  test("the workflow-runs worker works on as many jobs at once as its own setting says", async () => {
    let active = 0;
    let peak = 0;
    let finished = 0;
    await start(
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 200));
        active -= 1;
        finished += 1;
      },
      { workflowRunsConcurrency: 2 }
    );

    await Promise.all(runIds.map((runId) => queue!.add(JOB_NAMES.workflowRun, jobData(runId))));
    await waitFor(() => finished === runIds.length);
    expect(peak).toBe(2);
  });
});

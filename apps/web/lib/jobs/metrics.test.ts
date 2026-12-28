import { beforeEach, describe, expect, test, vi } from "vitest";
import { JOBS_QUEUE_NAMES, type TJobsQueueName } from "@formbricks/jobs";
import type { TJobsQueueStatusSource, TWaitingJob } from "./metrics";

const { instruments, callbacks, mockWarn } = vi.hoisted(() => ({
  instruments: new Map<string, { add: ReturnType<typeof vi.fn>; record: ReturnType<typeof vi.fn> }>(),
  callbacks: [] as ((result: { observe: (...args: unknown[]) => void }) => Promise<void>)[],
  mockWarn: vi.fn(),
}));

vi.mock("@opentelemetry/api", () => {
  const instrument = (name: string) => {
    const created = { name, add: vi.fn(), record: vi.fn() };
    instruments.set(name, created);
    return created;
  };
  return {
    metrics: {
      getMeter: () => ({
        createCounter: instrument,
        createGauge: instrument,
        createObservableGauge: instrument,
        addBatchObservableCallback: (callback: (typeof callbacks)[number]) => callbacks.push(callback),
      }),
    },
  };
});

vi.mock("@formbricks/logger", () => ({ logger: { warn: mockWarn } }));

const NOW = new Date("2026-12-15T12:00:00.000Z");

const instrument = (name: string) => {
  const found = instruments.get(name);
  if (!found) throw new Error(`no instrument ${name}`);
  return found;
};

const queue = (
  counts: Record<string, number> = {},
  oldest: TWaitingJob[] = []
): TJobsQueueStatusSource & {
  getJobCounts: ReturnType<typeof vi.fn>;
  getJobs: ReturnType<typeof vi.fn>;
} => ({
  getJobCounts: vi.fn().mockResolvedValue(counts),
  getJobs: vi.fn().mockResolvedValue(oldest),
});

const allQueues = (
  build: (queueName: TJobsQueueName) => TJobsQueueStatusSource
): Record<TJobsQueueName, TJobsQueueStatusSource> =>
  Object.fromEntries(JOBS_QUEUE_NAMES.map((queueName) => [queueName, build(queueName)])) as Record<
    TJobsQueueName,
    TJobsQueueStatusSource
  >;

/** Runs the registered batch callback once and returns what it observed, by instrument name. */
const collect = async () => {
  const observed: [string, number, Record<string, string> | undefined][] = [];
  await callbacks[0]({
    observe: (observable: unknown, value: unknown, attributes?: unknown) =>
      observed.push([
        (observable as { name: string }).name,
        value as number,
        attributes as Record<string, string> | undefined,
      ]),
  });
  return observed;
};

const loadMetrics = async () => {
  vi.resetModules();
  instruments.clear();
  callbacks.length = 0;
  return import("./metrics");
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

describe("observeJobsQueueStatus", () => {
  test("reports each state's count and the oldest waiting age for every queue, then the read time", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const workflowRuns = queue(
      { waiting: 4, active: 2, delayed: 1, failed: 3, paused: 0 },
      // Added 2 minutes ago with a 30-second delay, never run: it has waited 90 seconds.
      [{ timestamp: NOW.getTime() - 120_000, opts: { delay: 30_000 } }]
    );
    const queues = allQueues((queueName) => (queueName === "workflow-runs" ? workflowRuns : queue()));
    observeJobsQueueStatus(() => queues);

    const observed = await collect();

    expect(workflowRuns.getJobCounts).toHaveBeenCalledWith(
      "waiting",
      "active",
      "delayed",
      "failed",
      "paused"
    );
    // A bounded window from the end workers take from.
    expect(workflowRuns.getJobs).toHaveBeenCalledWith(["waiting"], 0, 49, true);
    expect(observed.filter(([, , attributes]) => attributes?.queue === "workflow-runs")).toEqual([
      ["formbricks_jobs_queue_jobs", 4, { queue: "workflow-runs", state: "waiting" }],
      ["formbricks_jobs_queue_jobs", 2, { queue: "workflow-runs", state: "active" }],
      ["formbricks_jobs_queue_jobs", 1, { queue: "workflow-runs", state: "delayed" }],
      ["formbricks_jobs_queue_jobs", 3, { queue: "workflow-runs", state: "failed" }],
      ["formbricks_jobs_queue_jobs", 0, { queue: "workflow-runs", state: "paused" }],
      ["formbricks_jobs_queue_oldest_waiting_age_seconds", 90, { queue: "workflow-runs" }],
    ]);
    // Every queue the runtime serves, each attribute from a fixed set.
    const reportedQueues = new Set(observed.flatMap(([, , attributes]) => attributes?.queue ?? []));
    expect([...reportedQueues].sort()).toEqual([...JOBS_QUEUE_NAMES].sort());
    for (const [, , attributes] of observed) {
      expect(Object.keys(attributes ?? {}).every((key) => key === "queue" || key === "state")).toBe(true);
    }
    expect(observed.at(-1)).toEqual([
      "formbricks_jobs_queue_status_last_read_timestamp_seconds",
      NOW.getTime() / 1000,
      undefined,
    ]);
  });

  test.each([
    // Put back behind the cap again and again for 3 hours: it last ran 40 seconds ago, and BullMQ
    // reset its delay when it came out of the delayed set.
    [
      "put back to wait many times",
      { timestamp: NOW.getTime() - 3 * 3_600_000, processedOn: NOW.getTime() - 40_000 },
    ],
    // Handed over by a stopping server after it ran for 2 minutes; added a day ago.
    ["handed over", { timestamp: NOW.getTime() - 86_400_000, processedOn: NOW.getTime() - 40_000 }],
    // Its worker died; BullMQ moved it back to waiting, keeping its creation time.
    ["recovered from a stall", { timestamp: NOW.getTime() - 3_600_000, processedOn: NOW.getTime() - 40_000 }],
  ])("a job %s counts from when it last ran, not from when it was added", async (_, job: TWaitingJob) => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const queues = allQueues((queueName) => (queueName === "workflow-runs" ? queue({}, [job]) : queue()));
    observeJobsQueueStatus(() => queues);

    const observed = await collect();

    expect(observed).toContainEqual([
      "formbricks_jobs_queue_oldest_waiting_age_seconds",
      40,
      { queue: "workflow-runs" },
    ]);
  });

  test("a job handed back ahead of older jobs does not hide their wait", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const nowMs = NOW.getTime();
    const handedBack: TWaitingJob = { timestamp: nowMs - 3_600_000, processedOn: nowMs - 2_000 };
    const waitingLonger: TWaitingJob = { timestamp: nowMs - 902_000 };
    observeJobsQueueStatus(() =>
      allQueues((queueName) =>
        queueName === "workflow-runs" ? queue({}, [handedBack, waitingLonger]) : queue()
      )
    );

    const observed = await collect();

    expect(observed).toContainEqual([
      "formbricks_jobs_queue_oldest_waiting_age_seconds",
      902,
      { queue: "workflow-runs" },
    ]);
  });

  test("an older job behind more than a page of handed-back jobs is still found", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const nowMs = NOW.getTime();
    const handedBack: TWaitingJob[] = Array.from({ length: 120 }, () => ({
      timestamp: nowMs - 3_600_000,
      processedOn: nowMs - 2_000,
    }));
    const waitingLonger: TWaitingJob = { timestamp: nowMs - 902_000 };
    const newer: TWaitingJob = { timestamp: nowMs - 1_000 };
    const list = [...handedBack, waitingLonger, newer];
    const workflowRuns = {
      getJobCounts: vi.fn().mockResolvedValue({}),
      getJobs: vi.fn((_types: "waiting"[], start: number, end: number) =>
        Promise.resolve(list.slice(start, end + 1))
      ),
    };
    observeJobsQueueStatus(() =>
      allQueues((queueName) => (queueName === "workflow-runs" ? workflowRuns : queue()))
    );

    const observed = await collect();

    expect(observed).toContainEqual([
      "formbricks_jobs_queue_oldest_waiting_age_seconds",
      902,
      { queue: "workflow-runs" },
    ]);
    // Three pages reach the never-run job; no further page is read.
    expect(workflowRuns.getJobs).toHaveBeenCalledTimes(3);
  });

  test("the read stops after its page cap even when every job has run", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const nowMs = NOW.getTime();
    const ran: TWaitingJob = { timestamp: nowMs - 3_600_000, processedOn: nowMs - 2_000 };
    const workflowRuns = {
      getJobCounts: vi.fn().mockResolvedValue({}),
      getJobs: vi.fn((_types: "waiting"[], start: number, end: number) =>
        Promise.resolve(Array.from({ length: end - start + 1 }, () => ran))
      ),
    };
    observeJobsQueueStatus(() =>
      allQueues((queueName) => (queueName === "workflow-runs" ? workflowRuns : queue()))
    );

    await collect();

    expect(workflowRuns.getJobs).toHaveBeenCalledTimes(10);
  });

  test("an empty queue has an oldest waiting age of 0", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    observeJobsQueueStatus(() => allQueues(() => queue()));

    const observed = await collect();

    expect(observed).toContainEqual([
      "formbricks_jobs_queue_oldest_waiting_age_seconds",
      0,
      { queue: "background-jobs" },
    ]);
  });

  test("a failed Redis read observes nothing, leaves the read time behind and warns once, without throwing", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    const queues = allQueues(() => queue());
    queues["workflow-runs"] = {
      getJobCounts: vi.fn().mockRejectedValue(new Error("Connection is closed.")),
      getJobs: vi.fn().mockResolvedValue([]),
    };
    observeJobsQueueStatus(() => queues);

    await expect(collect()).resolves.toEqual([]);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ component: "jobs", operation: "queue_status_metrics" }),
      "Could not read BullMQ queue status for metrics"
    );
  });

  test("a Redis read that never answers is given up after the timeout, like a failed one", async () => {
    vi.useRealTimers();
    const { observeJobsQueueStatus } = await loadMetrics();
    const queues = allQueues(() => queue());
    queues["workflow-runs"] = {
      getJobCounts: vi.fn(() => new Promise<Record<string, number>>(() => undefined)),
      getJobs: vi.fn().mockResolvedValue([]),
    };
    observeJobsQueueStatus(() => queues, 5);

    await expect(collect()).resolves.toEqual([]);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  test("observes nothing before the jobs runtime has started", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();
    observeJobsQueueStatus(() => undefined);

    await expect(collect()).resolves.toEqual([]);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  test("registers its callback once, however often the worker startup is retried", async () => {
    const { observeJobsQueueStatus } = await loadMetrics();

    observeJobsQueueStatus(() => undefined);
    observeJobsQueueStatus(() => undefined);

    expect(callbacks).toHaveLength(1);
  });
});

describe("jobsWorkerMetricHooks", () => {
  test("a finished job sets its queue's last-job time; a stalled one is counted by queue", async () => {
    const { jobsWorkerMetricHooks } = await loadMetrics();

    jobsWorkerMetricHooks.onJobFinished("workflow-runs");
    jobsWorkerMetricHooks.onJobStalled("background-jobs");

    expect(instrument("formbricks_jobs_worker_last_job_timestamp_seconds").record.mock.calls).toEqual([
      [NOW.getTime() / 1000, { queue: "workflow-runs" }],
    ]);
    expect(instrument("formbricks_jobs_stalled_total").add.mock.calls).toEqual([
      [1, { queue: "background-jobs" }],
    ]);
  });

  test("a failing metrics exporter never reaches the worker", async () => {
    const { jobsWorkerMetricHooks } = await loadMetrics();
    instrument("formbricks_jobs_worker_last_job_timestamp_seconds").record.mockImplementation(() => {
      throw new Error("exporter down");
    });
    instrument("formbricks_jobs_stalled_total").add.mockImplementation(() => {
      throw new Error("exporter down");
    });

    expect(() => jobsWorkerMetricHooks.onJobFinished("workflow-runs")).not.toThrow();
    expect(() => jobsWorkerMetricHooks.onJobStalled("workflow-runs")).not.toThrow();
  });
});

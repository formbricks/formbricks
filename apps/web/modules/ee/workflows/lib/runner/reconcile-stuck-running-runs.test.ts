import { mockCaptureWorkflowRunFailed } from "@/modules/ee/workflows/lib/analytics/__mocks__/run-failure";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import {
  failInterruptedTestRuns,
  failStuckSendingHttpRequests,
  reconcileStuckRunningWorkflowRuns,
} from "./reconcile-stuck-running-runs";

const { runFindMany, runUpdateMany, logUpdateMany, logFindMany, queryRaw } = vi.hoisted(() => ({
  runFindMany: vi.fn(),
  runUpdateMany: vi.fn(),
  logUpdateMany: vi.fn(),
  logFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));
const { warn, error } = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
const prismaMock = vi.hoisted(() => {
  const prisma: {
    workflowRun: { findMany: typeof runFindMany; updateMany: typeof runUpdateMany };
    workflowRunLog: { updateMany: typeof logUpdateMany; findMany: typeof logFindMany };
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
    $queryRaw: typeof queryRaw;
  } = {
    workflowRun: { findMany: runFindMany, updateMany: runUpdateMany },
    workflowRunLog: { updateMany: logUpdateMany, findMany: logFindMany },
    $transaction: async (fn) => fn(prisma),
    $queryRaw: queryRaw,
  };
  return prisma;
});

vi.mock("@formbricks/database", () => ({ prisma: prismaMock }));
vi.mock("@formbricks/logger", () => ({ logger: { warn, error } }));

const { mockRecordWorkflowRunFinished } = vi.hoisted(() => ({ mockRecordWorkflowRunFinished: vi.fn() }));
vi.mock("./run-metrics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-metrics")>()),
  recordWorkflowRunFinished: mockRecordWorkflowRunFinished,
}));

const NOW = new Date("2026-07-01T12:00:00.000Z");

// Which runs and rows each sweep picks, and what it leaves on them, is proven against Postgres in
// reconcile-runs.integration.test.ts. These cover what a database can't easily stage: one run or row
// failing to write in the middle of a batch.

const runRow = (id: string, logs: { id: string; stepType: string; output: object }[] = []) => ({
  id,
  workflowId: `wf_${id}`,
  workspaceId: `ws_${id}`,
  startedAt: new Date(NOW.getTime() - 10 * 60 * 1000),
  updatedAt: new Date(NOW.getTime() - 9 * 60 * 1000),
  triggerType: "response.completed",
  attempt: 3,
  logs,
});

const reconcile = () => reconcileStuckRunningWorkflowRuns({ now: NOW, timeLimitMs: 5 * 60 * 1000 });

beforeEach(() => {
  vi.clearAllMocks();
  runUpdateMany.mockResolvedValue({ count: 1 }); // claimed the run for failure
  logUpdateMany.mockResolvedValue({ count: 1 });
});

describe("reconcileStuckRunningWorkflowRuns", () => {
  test("reports a run it failed as interrupted, or by the time limit, like the runner does", async () => {
    runFindMany.mockResolvedValue([
      runRow("cut", [{ id: "log1", stepType: "send_email", output: {} }]),
      runRow("late"),
    ]);

    const result = await reconcile();

    expect(result).toEqual({ scanned: 2, recovered: 2, stepsSkipped: 1 });
    expect(mockCaptureWorkflowRunFailed.mock.calls.map(([facts]) => [facts.runId, facts.errorKind])).toEqual([
      ["cut", "interrupted"],
      ["late", "time_limit"],
    ]);
    // Each counted once as a failed live run, from its start to the repair.
    const finished = {
      status: "failed",
      triggerType: "response.completed",
      isDryRun: false,
      startedAt: runRow("any").startedAt,
      finishedAt: NOW,
    };
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([[finished], [finished]]);
  });

  test("leaves a run that lost the status-guard race untouched (owner finalized it concurrently)", async () => {
    runFindMany.mockResolvedValue([runRow("run1", [{ id: "log1", stepType: "send_email", output: {} }])]);
    runUpdateMany.mockResolvedValue({ count: 0 }); // run no longer `running`

    const result = await reconcile();

    expect(logUpdateMany).not.toHaveBeenCalled(); // never skip steps of a run we didn't claim
    expect(warn).not.toHaveBeenCalled();
    // Losing the claim means another writer owns the verdict: it reports, this sweep must not.
    expect(mockCaptureWorkflowRunFailed).not.toHaveBeenCalled();
    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
    expect(result).toEqual({ scanned: 1, recovered: 0, stepsSkipped: 0 });
  });

  test("isolates a per-run recovery failure and continues the sweep", async () => {
    runFindMany.mockResolvedValue([
      runRow("bad", [{ id: "log1", stepType: "send_email", output: {} }]),
      runRow("good", [{ id: "log2", stepType: "send_email", output: {} }]),
    ]);
    runUpdateMany.mockRejectedValueOnce(new Error("db down")).mockResolvedValue({ count: 1 });

    const result = await reconcile();

    expect(error).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ scanned: 2, recovered: 1, stepsSkipped: 1 });
    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledTimes(1);
  });

  test("does nothing when there are no stuck running runs", async () => {
    runFindMany.mockResolvedValue([]);

    const result = await reconcile();

    expect(runUpdateMany).not.toHaveBeenCalled();
    expect(logUpdateMany).not.toHaveBeenCalled();
    expect(result).toEqual({ scanned: 0, recovered: 0, stepsSkipped: 0 });
  });
});

describe("failStuckSendingHttpRequests", () => {
  const sendingRow = (id: string) => ({
    id,
    runId: `run_${id}`,
    stepId: "call",
    hasSlot: true,
    output: { mode: "dont_wait", delivery: "sending", request: { method: "POST", url: "https://x.example" } },
  });

  test("logs a database error by name and code, never its message, and goes on with the batch", async () => {
    queryRaw.mockResolvedValue([sendingRow("log1"), sendingRow("log2")]);
    // A Prisma message can quote the values it tried to write, here the step's recorded request.
    const dbError = new Prisma.PrismaClientKnownRequestError("value too long: https://x.example/secret", {
      code: "P2000",
      clientVersion: "test",
    });
    logUpdateMany.mockRejectedValueOnce(dbError).mockResolvedValueOnce({ count: 1 });

    const result = await failStuckSendingHttpRequests({ now: NOW });

    expect(result).toEqual({ scanned: 2, failed: 1 });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        errName: "PrismaClientKnownRequestError",
        code: "P2000",
        workflowRunId: "run_log1",
      }),
      expect.any(String)
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret");
  });

  test("lets an unexpected error through instead of swallowing it", async () => {
    queryRaw.mockResolvedValue([sendingRow("log1")]);
    logUpdateMany.mockRejectedValueOnce(new TypeError("boom"));

    await expect(failStuckSendingHttpRequests({ now: NOW })).rejects.toThrow("boom");
  });
});

describe("failInterruptedTestRuns", () => {
  const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60 * 1000);
  interface FakeRun {
    id: string;
    workspaceId: string;
    isDryRun: boolean;
    status: string;
    createdAt: Date;
    error?: string;
  }
  let runs: FakeRun[];
  const run = (id: string, isDryRun: boolean, status: string, createdAt: Date): FakeRun => ({
    id,
    workspaceId: `ws_${id}`,
    isDryRun,
    status,
    createdAt,
  });

  // The runs table as the sweep's filters see it, so the test checks which runs it ends, not its query.
  type RunWhere = {
    id?: string | { in: string[] };
    workspaceId?: string;
    isDryRun?: boolean;
    status?: { in: string[] };
    createdAt?: { lt: Date };
  };
  const idMatches = (where: RunWhere, id: string) =>
    where.id === undefined || (typeof where.id === "string" ? where.id === id : where.id.in.includes(id));
  const matching = (where: RunWhere) =>
    runs.filter(
      (row) =>
        idMatches(where, row.id) &&
        (where.workspaceId === undefined || row.workspaceId === where.workspaceId) &&
        (where.isDryRun === undefined || row.isDryRun === where.isDryRun) &&
        (where.status === undefined || where.status.in.includes(row.status)) &&
        (where.createdAt === undefined || row.createdAt < where.createdAt.lt)
    );
  const skippedStepRuns = () =>
    logUpdateMany.mock.calls.map((call) => (call[0] as { where: { runId: string } }).where.runId).sort();

  beforeEach(() => {
    runs = [
      run("test_queued", true, "queued", minutesAgo(11)),
      run("test_running", true, "running", minutesAgo(30)),
      run("test_young", true, "running", minutesAgo(9)),
      run("test_done", true, "completed", minutesAgo(60)),
      run("real_queued", false, "queued", minutesAgo(120)),
      run("real_running", false, "running", minutesAgo(120)),
    ];
    runFindMany.mockImplementation(
      ({
        where,
        orderBy,
        take,
      }: {
        where: RunWhere;
        orderBy?: { createdAt: "asc" | "desc" };
        take?: number;
      }) => {
        const hit = matching(where);
        if (orderBy) {
          const direction = orderBy.createdAt === "asc" ? 1 : -1;
          hit.sort((a, b) => direction * (a.createdAt.getTime() - b.createdAt.getTime()));
        }
        return Promise.resolve(
          hit.slice(0, take).map(({ id, workspaceId, status, createdAt }) => ({
            id,
            workspaceId,
            triggerType: "webhook",
            startedAt: status === "queued" ? null : createdAt,
          }))
        );
      }
    );
    runUpdateMany.mockImplementation(({ where, data }: { where: RunWhere; data: Partial<FakeRun> }) => {
      const hit = matching(where);
      for (const row of hit) Object.assign(row, data);
      return Promise.resolve({ count: hit.length });
    });
    logUpdateMany.mockResolvedValue({ count: 1 });
  });

  const statusOf = (id: string) => runs.find((row) => row.id === id);

  test("fails a Test run still queued or running after 10 minutes, in one sweep", async () => {
    const result = await failInterruptedTestRuns({ now: NOW });

    for (const id of ["test_queued", "test_running"]) {
      expect(statusOf(id)).toMatchObject({ status: "failed", error: "Test run was interrupted" });
    }
    expect(skippedStepRuns()).toEqual(["test_queued", "test_running"]);
    expect(logUpdateMany.mock.calls[0][0].where.status).toBe("running");
    expect(logUpdateMany.mock.calls[0][0].data).toEqual({
      status: "skipped",
      error: "Test run was interrupted",
      finishedAt: NOW,
    });
    expect(result).toEqual({ scanned: 2, failed: 2 });
    // Counted as failed Test runs, oldest first; the queued one never started.
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [
        {
          status: "failed",
          triggerType: "webhook",
          isDryRun: true,
          startedAt: minutesAgo(30),
          finishedAt: NOW,
        },
      ],
      [{ status: "failed", triggerType: "webhook", isDryRun: true, startedAt: null, finishedAt: NOW }],
    ]);
  });

  test("writes each run only within the workspace it was found in", async () => {
    await failInterruptedTestRuns({ now: NOW });

    for (const [args] of runUpdateMany.mock.calls) {
      expect(args.where.workspaceId).toBe(`ws_${args.where.id as string}`);
    }
    for (const [args] of logUpdateMany.mock.calls) {
      expect(args.where.run).toEqual({ workspaceId: `ws_${args.where.runId as string}` });
    }
  });

  test("leaves a Test run younger than 10 minutes, a finished one, and every real run untouched", async () => {
    await failInterruptedTestRuns({ now: NOW });

    expect(statusOf("test_young")?.status).toBe("running");
    expect(statusOf("test_done")?.status).toBe("completed");
    expect(statusOf("real_queued")?.status).toBe("queued");
    expect(statusOf("real_running")?.status).toBe("running");
  });

  test("is not reported as a workflow failure", async () => {
    await failInterruptedTestRuns({ now: NOW });

    expect(mockCaptureWorkflowRunFailed).not.toHaveBeenCalled();
  });

  test("ends at most 250 runs per sweep, oldest first, and leaves the rest for the next one", async () => {
    // Seeded newest first, so only a scan that asks for the oldest first ends the oldest run.
    runs = Array.from({ length: 251 }, (_, index) =>
      run(`test_${index.toString()}`, true, "running", minutesAgo(50 + index))
    );

    const result = await failInterruptedTestRuns({ now: NOW });

    expect(result).toEqual({ scanned: 250, failed: 250 });
    expect(statusOf("test_250")?.status).toBe("failed");
    expect(statusOf("test_0")?.status).toBe("running");
  });

  test("a run that can't be written rolls back alone and stays eligible; the others still end", async () => {
    logUpdateMany.mockImplementation(({ where }: { where: { runId: string } }) => {
      if (where.runId === "test_running") return Promise.reject(new Error("lock timeout"));
      return Promise.resolve({ count: 1 });
    });
    const transaction = prismaMock.$transaction;
    const snapshot = new Map<string, FakeRun>();
    prismaMock.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
      for (const row of runs) snapshot.set(row.id, { ...row });
      try {
        return await fn(prismaMock);
      } catch (caught) {
        runs = runs.map((row) => snapshot.get(row.id) ?? row);
        throw caught;
      }
    };

    try {
      const result = await failInterruptedTestRuns({ now: NOW });

      expect(statusOf("test_queued")?.status).toBe("failed");
      expect(statusOf("test_running")?.status).toBe("running");
      expect(result).toEqual({ scanned: 2, failed: 1 });
      // The run rolled back is not counted.
      expect(mockRecordWorkflowRunFinished).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ workflowRunId: "test_running" }),
        "Could not mark an interrupted Test run failed"
      );
    } finally {
      prismaMock.$transaction = transaction;
    }
  });

  test("does nothing when no Test run was interrupted", async () => {
    runs = runs.filter((row) => !["test_queued", "test_running"].includes(row.id));

    const result = await failInterruptedTestRuns({ now: NOW });

    expect(runUpdateMany).not.toHaveBeenCalled();
    expect(logUpdateMany).not.toHaveBeenCalled();
    expect(result).toEqual({ scanned: 0, failed: 0 });
  });
});

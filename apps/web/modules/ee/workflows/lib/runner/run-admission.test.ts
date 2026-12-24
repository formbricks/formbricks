import { beforeEach, describe, expect, test, vi } from "vitest";
import { admitHttpRequestDelivery, admitWorkflowRun } from "./run-admission";
import { WORKFLOW_RUN_WAITED_TOO_LONG_ERROR } from "./run-errors";

const { db, tx } = vi.hoisted(() => {
  const transaction = {
    $executeRaw: vi.fn(),
    workflowRun: { findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    workflowRunLog: { count: vi.fn(), updateMany: vi.fn() },
  };
  return {
    tx: transaction,
    db: {
      workspace: { findUnique: vi.fn() },
      $transaction: vi.fn(async (fn: (client: typeof transaction) => Promise<unknown>) => fn(transaction)),
    },
  };
});

vi.mock("@formbricks/database", () => ({ prisma: db }));

const { mockRecordWorkflowRunFinished } = vi.hoisted(() => ({ mockRecordWorkflowRunFinished: vi.fn() }));
vi.mock("./run-metrics", () => ({ recordWorkflowRunFinished: mockRecordWorkflowRunFinished }));

const NOW = new Date("2026-12-04T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** The organization's slots in use: `runs` real runs in `running` plus `requests` "Don't wait" sends. */
const slotsInUse = (runs: number, requests = 0) => {
  tx.workflowRun.count.mockResolvedValue(runs);
  tx.workflowRunLog.count.mockResolvedValue(requests);
};

const queuedRun = (overrides: Record<string, unknown> = {}) => ({
  status: "queued",
  startedAt: null,
  createdAt: ago(60_000),
  nextAttemptAt: null,
  updatedAt: ago(60_000),
  triggerType: "webhook",
  isDryRun: false,
  ...overrides,
});

const admit = () =>
  admitWorkflowRun({ runId: "run_1", workspaceId: "ws_1", attempt: 2, now: NOW, organizationConcurrency: 3 });

beforeEach(() => {
  vi.clearAllMocks();
  db.workspace.findUnique.mockResolvedValue({ organizationId: "org_1" });
  tx.workflowRun.findFirst.mockResolvedValue(queuedRun());
  tx.workflowRun.updateMany.mockResolvedValue({ count: 1 });
  tx.workflowRunLog.updateMany.mockResolvedValue({ count: 1 });
  slotsInUse(0);
});

describe("admitWorkflowRun", () => {
  test("is not claimable when the workspace is gone", async () => {
    db.workspace.findUnique.mockResolvedValue(null);

    expect(await admit()).toEqual({ kind: "not_claimable" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test("takes the organization's lock before it counts, with the admission time limits", async () => {
    await admit();

    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 10_000 });
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.workflowRun.count.mock.invocationCallOrder[0]
    );
  });

  test("a run under the cap is claimed: running, started now, with its attempt and no next check", async () => {
    slotsInUse(1, 1);

    expect(await admit()).toEqual({ kind: "admitted", startedAt: NOW });
    expect(tx.workflowRun.updateMany).toHaveBeenCalledWith({
      where: { id: "run_1", workspaceId: "ws_1", status: "queued" },
      data: { status: "running", startedAt: NOW, attempt: 2, nextAttemptAt: null },
    });
  });

  test("a run that is already running passes over the cap and keeps its start", async () => {
    const startedAt = ago(30_000);
    tx.workflowRun.findFirst.mockResolvedValue(queuedRun({ status: "running", startedAt }));
    slotsInUse(9);

    expect(await admit()).toEqual({ kind: "admitted", startedAt });
    expect(tx.workflowRun.updateMany).not.toHaveBeenCalled();
  });

  test("a running run without a recorded start passes as started now", async () => {
    tx.workflowRun.findFirst.mockResolvedValue(queuedRun({ status: "running", startedAt: null }));

    expect(await admit()).toEqual({ kind: "admitted", startedAt: NOW });
  });

  test.each([
    ["finished", queuedRun({ status: "completed" })],
    ["gone", null],
  ])("a run that is %s is left alone", async (_, run) => {
    tx.workflowRun.findFirst.mockResolvedValue(run);

    expect(await admit()).toEqual({ kind: "not_claimable" });
    expect(tx.workflowRun.updateMany).not.toHaveBeenCalled();
  });

  test("is not claimable when another delivery claimed the run between the read and the claim", async () => {
    tx.workflowRun.updateMany.mockResolvedValue({ count: 0 });

    expect(await admit()).toEqual({ kind: "not_claimable" });
  });

  test("runs and requests being sent count together toward the cap", async () => {
    slotsInUse(2, 1);

    expect(await admit()).toMatchObject({ kind: "wait" });
  });

  test("a run over the cap stays queued and records its first check 5 s from now", async () => {
    slotsInUse(3);

    expect(await admit()).toEqual({
      kind: "wait",
      delayMs: 5_000,
      nextCheckAt: new Date(NOW.getTime() + 5_000),
    });
    expect(tx.workflowRun.updateMany).toHaveBeenCalledWith({
      where: { id: "run_1", workspaceId: "ws_1", status: "queued" },
      data: { nextAttemptAt: new Date(NOW.getTime() + 5_000), updatedAt: NOW },
    });
  });

  test.each([
    [5_000, 10_000],
    [40_000, 60_000],
  ])("after a wait of %i ms the next check waits %i ms", async (previousMs, expectedMs) => {
    slotsInUse(3);
    const updatedAt = ago(previousMs);
    tx.workflowRun.findFirst.mockResolvedValue(
      queuedRun({ updatedAt, nextAttemptAt: new Date(updatedAt.getTime() + previousMs) })
    );

    expect(await admit()).toMatchObject({ kind: "wait", delayMs: expectedMs });
  });

  test("a run that has waited 24 hours behind the cap fails with its own error", async () => {
    slotsInUse(3);
    tx.workflowRun.findFirst.mockResolvedValue(queuedRun({ createdAt: ago(24 * HOUR) }));

    expect(await admit()).toEqual({ kind: "waited_too_long" });
    expect(tx.workflowRun.updateMany).toHaveBeenCalledWith({
      where: { id: "run_1", workspaceId: "ws_1", status: "queued" },
      data: {
        status: "failed",
        error: WORKFLOW_RUN_WAITED_TOO_LONG_ERROR,
        lastErrorAt: NOW,
        finishedAt: NOW,
      },
    });
    // Counted once, as failed, after the transaction: it never started, so without a start.
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [{ status: "failed", triggerType: "webhook", isDryRun: false, startedAt: null, finishedAt: NOW }],
    ]);
  });

  test("a run that waited 24 hours but left the queue meanwhile is not claimable", async () => {
    slotsInUse(3);
    tx.workflowRun.findFirst.mockResolvedValue(queuedRun({ createdAt: ago(25 * HOUR) }));
    tx.workflowRun.updateMany.mockResolvedValue({ count: 0 });

    expect(await admit()).toEqual({ kind: "not_claimable" });
    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test("a failure the transaction could not commit is not counted", async () => {
    slotsInUse(3);
    tx.workflowRun.findFirst.mockResolvedValue(queuedRun({ createdAt: ago(24 * HOUR) }));
    db.$transaction.mockImplementationOnce(async (fn: (client: typeof tx) => Promise<unknown>) => {
      await fn(tx);
      throw new Error("commit failed");
    });

    await expect(admit()).rejects.toThrow("commit failed");
    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test.each([
    ["admitted", 0],
    ["told to wait", 3],
  ])("a run that is %s is not counted as finished", async (_, runs) => {
    slotsInUse(runs);

    await admit();

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });
});

describe("admitHttpRequestDelivery", () => {
  const deliver = (startedAt: Date | null = ago(1_000)) =>
    admitHttpRequestDelivery({
      runId: "run_1",
      stepId: "step_1",
      workspaceId: "ws_1",
      output: { delivery: "sending", url: "https://example.com" },
      startedAt,
      now: NOW,
      organizationConcurrency: 2,
    });

  test("is not claimable when the workspace is gone", async () => {
    db.workspace.findUnique.mockResolvedValue(null);

    expect(await deliver()).toEqual({ kind: "not_claimable" });
  });

  test("under the cap the request takes its slot by stamping its row with when it got it", async () => {
    slotsInUse(1);

    expect(await deliver()).toEqual({ kind: "admitted" });
    expect(tx.workflowRunLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ runId: "run_1", stepId: "step_1", run: { workspaceId: "ws_1" } }),
        data: {
          output: { delivery: "sending", url: "https://example.com", deliveryStartedAt: NOW.toISOString() },
        },
      })
    );
  });

  test("a request another delivery already stamped is not taken again", async () => {
    tx.workflowRunLog.updateMany.mockResolvedValue({ count: 0 });

    expect(await deliver()).toEqual({ kind: "not_claimable" });
  });

  test("over the cap it stays sending, unstamped, and waits longer the longer it has waited", async () => {
    slotsInUse(1, 1);

    expect(await deliver(ago(20_000))).toEqual({ kind: "wait", delayMs: 40_000 });
    expect(tx.workflowRunLog.updateMany).not.toHaveBeenCalled();
  });

  test("over the cap without a hand-off time it waits the first delay", async () => {
    slotsInUse(2);

    expect(await deliver(null)).toEqual({ kind: "wait", delayMs: 5_000 });
  });

  test("a request that has waited 24 hours for its slot is not sent", async () => {
    slotsInUse(2);

    expect(await deliver(ago(24 * HOUR))).toEqual({ kind: "waited_too_long" });
  });
});

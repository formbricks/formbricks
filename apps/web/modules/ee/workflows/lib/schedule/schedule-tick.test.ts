import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import type { TWorkflowScheduleSkip } from "@formbricks/workflows";
import { runWorkflowScheduleTick, toScheduleIdempotencyKey } from "./schedule-tick";

const { db, tx, recordMeter, markDispatched, logger } = vi.hoisted(() => {
  const transaction = {
    workflowSchedule: { updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    workflowRun: {
      create:
        vi.fn<
          (args: {
            data: { idempotencyKey: string; triggerPayload: { skip?: TWorkflowScheduleSkip } };
          }) => Promise<{ id: string; createdAt: Date }>
        >(),
    },
  };
  return {
    tx: transaction,
    db: {
      workflowSchedule: { findMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(async (fn: (client: typeof transaction) => Promise<unknown>) => fn(transaction)),
    },
    recordMeter: vi.fn(),
    markDispatched: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  };
});

vi.mock("@formbricks/database", () => ({ prisma: db }));
vi.mock("@formbricks/logger", () => ({ logger }));
vi.mock("@/modules/ee/billing/lib/metering", () => ({ recordWorkflowRunCreatedMeterEvent: recordMeter }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsWorkflowsEnabled: vi.fn() }));
vi.mock("../runner/dispatch", () => ({ dispatchWorkflowRunViaJobs: vi.fn() }));
vi.mock("../runner/mark-dispatched", () => ({ markWorkflowRunDispatched: markDispatched }));

const at = (iso: string) => new Date(iso);

const scheduleConfig = { timeZone: "Europe/Berlin", schedule: { type: "every_n_minutes", minutes: 10 } };

type TScheduleRow = {
  id: string;
  workflowId: string;
  nextRunAt: Date;
  status?: string;
  triggerType?: string;
  timeZone?: string;
};

/** A due schedule row as the tick reads it: an enabled Schedule workflow every 10 minutes, Berlin time. */
const dueSchedule = ({
  id,
  workflowId,
  nextRunAt,
  status = "enabled",
  triggerType = "schedule",
  timeZone = scheduleConfig.timeZone,
}: TScheduleRow) => ({
  id,
  workflowId,
  workspaceId: "ws_1",
  nextRunAt,
  workflow: {
    status,
    versions: [
      {
        id: `version_${workflowId}`,
        definition: { trigger: { triggerType, config: { ...scheduleConfig, timeZone } } },
      },
    ],
    workspace: { organizationId: "org_1", organization: { billing: { stripeCustomerId: "cus_1" } } },
  },
});

const dispatch =
  vi.fn<(input: { workflowRunId: string; workflowId: string; workspaceId: string }) => Promise<void>>();
const licensed = vi.fn((_organizationId: string) => Promise.resolve(true));

const tick = (now: Date, overrides: Partial<Parameters<typeof runWorkflowScheduleTick>[0]> = {}) =>
  runWorkflowScheduleTick({ now, dispatch, isWorkflowsEnabled: licensed, ...overrides });

/** The `data` of every run row the tick created, in order. */
const createdRuns = () => tx.workflowRun.create.mock.calls.map(([args]) => args.data);

beforeEach(() => {
  vi.clearAllMocks();
  db.workflowSchedule.findMany.mockResolvedValue([]);
  tx.workflowSchedule.updateMany.mockResolvedValue({ count: 1 });
  tx.workflowSchedule.findUnique.mockResolvedValue({ lastRun: null });
  tx.workflowRun.create.mockImplementation(({ data }) =>
    Promise.resolve({
      id: `run_${data.idempotencyKey}`,
      createdAt: at("2026-12-04T09:00:31.000Z"),
    })
  );
  dispatch.mockResolvedValue(undefined);
  licensed.mockResolvedValue(true);
});

describe("toScheduleIdempotencyKey", () => {
  test("names the firing by its UTC minute, so every tick for one firing claims the same key", () => {
    expect(toScheduleIdempotencyKey(at("2026-12-04T09:00:42.123Z"))).toBe("schedule:2026-12-04T09:00Z");
  });
});

describe("runWorkflowScheduleTick", () => {
  test("reports nothing started and no lag when no schedule is due", async () => {
    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toEqual({ started: 0, skipped: 0, oldestDueLagMs: null });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test("a due firing moves the next run on only from the time it read, queues one run and dispatches it", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toEqual({ started: 1, skipped: 0, oldestDueLagMs: 30_000 });
    expect(tx.workflowSchedule.updateMany).toHaveBeenCalledWith({
      where: { id: "s1", nextRunAt: at("2026-12-04T09:00:00.000Z") },
      data: { nextRunAt: at("2026-12-04T09:10:00.000Z") },
    });
    expect(createdRuns()).toEqual([
      {
        workflowId: "wf_1",
        workspaceId: "ws_1",
        workflowVersionId: "version_wf_1",
        triggerType: "schedule",
        status: "queued",
        idempotencyKey: "schedule:2026-12-04T09:00Z",
        triggerPayload: {
          type: "schedule",
          workspaceId: "ws_1",
          scheduledAt: "2026-12-04T10:00:00+01:00",
          date: "2026-12-04",
          timeZone: "Europe/Berlin",
          triggeredAt: "2026-12-04T09:00:30.000Z",
        },
      },
    ]);
    const runId = "run_schedule:2026-12-04T09:00Z";
    expect(tx.workflowSchedule.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: { lastRunId: runId },
    });
    expect(recordMeter).toHaveBeenCalledWith(
      expect.objectContaining({ stripeCustomerId: "cus_1", workflowRunId: runId })
    );
    expect(dispatch).toHaveBeenCalledWith({ workflowRunId: runId, workflowId: "wf_1", workspaceId: "ws_1" });
    expect(markDispatched).toHaveBeenCalledWith(runId, "ws_1", expect.any(Date), { workflowId: "wf_1" });
  });

  test("starts no run when another tick already moved the next run on", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);
    tx.workflowSchedule.updateMany.mockResolvedValue({ count: 0 });

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toMatchObject({ started: 0, skipped: 0 });
    expect(tx.workflowRun.create).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test.each(["queued", "running"])(
    "a firing behind a %s run starts none and records one skipped row naming the run it waited on",
    async (status) => {
      db.workflowSchedule.findMany.mockResolvedValue([
        dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:10:00.000Z") }),
      ]);
      tx.workflowSchedule.findUnique.mockResolvedValue({
        lastRun: {
          status,
          triggerPayload: { type: "schedule", scheduledAt: "2026-12-04T10:00:00+01:00" },
        },
      });

      const result = await tick(at("2026-12-04T09:10:30.000Z"));

      expect(result).toMatchObject({ started: 0, skipped: 1 });
      expect(createdRuns()).toEqual([
        expect.objectContaining({
          status: "skipped",
          idempotencyKey: "schedule:2026-12-04T09:10Z",
          triggerPayload: expect.objectContaining({
            scheduledAt: "2026-12-04T10:10:00+01:00",
            skip: {
              reason: "previous_run_unfinished",
              count: 1,
              firstScheduledAt: "2026-12-04T10:10:00+01:00",
              lastScheduledAt: "2026-12-04T10:10:00+01:00",
              previousScheduledAt: "2026-12-04T10:00:00+01:00",
            },
          }),
        }),
      ]);
      expect(tx.workflowSchedule.update).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(recordMeter).not.toHaveBeenCalled();
    }
  );

  test("a skipped row behind an unfinished run of another trigger names no previous scheduled time", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:10:00.000Z") }),
    ]);
    tx.workflowSchedule.findUnique.mockResolvedValue({
      lastRun: { status: "running", triggerPayload: { type: "response.completed" } },
    });

    await tick(at("2026-12-04T09:10:30.000Z"));

    expect(createdRuns()[0].triggerPayload.skip).not.toHaveProperty("previousScheduledAt");
  });

  test("a firing behind a finished run starts a run", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:10:00.000Z") }),
    ]);
    tx.workflowSchedule.findUnique.mockResolvedValue({
      lastRun: { status: "completed", triggerPayload: { type: "schedule", scheduledAt: "x" } },
    });

    const result = await tick(at("2026-12-04T09:10:30.000Z"));

    expect(result).toMatchObject({ started: 1, skipped: 0 });
    expect(createdRuns()).toEqual([expect.objectContaining({ status: "queued" })]);
  });

  test("after a gap, the first missed firing runs with its own time and the rest become one skipped row", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);

    const result = await tick(at("2026-12-04T09:35:00.000Z"));

    expect(result).toEqual({ started: 1, skipped: 3, oldestDueLagMs: 35 * 60_000 });
    expect(tx.workflowSchedule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { nextRunAt: at("2026-12-04T09:40:00.000Z") } })
    );
    const [run, dropped] = createdRuns();
    expect(run).toMatchObject({ status: "queued", idempotencyKey: "schedule:2026-12-04T09:00Z" });
    expect(dropped).toMatchObject({
      status: "skipped",
      idempotencyKey: "schedule:2026-12-04T09:10Z",
      triggerPayload: {
        scheduledAt: "2026-12-04T10:10:00+01:00",
        skip: {
          reason: "not_running",
          count: 3,
          firstScheduledAt: "2026-12-04T10:10:00+01:00",
          lastScheduledAt: "2026-12-04T10:30:00+01:00",
          previousScheduledAt: "2026-12-04T10:00:00+01:00",
        },
      },
    });
  });

  test("missed firings behind a skipped firing name no previous scheduled time", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);
    tx.workflowSchedule.findUnique.mockResolvedValue({
      lastRun: { status: "queued", triggerPayload: { type: "schedule", scheduledAt: "earlier" } },
    });

    const result = await tick(at("2026-12-04T09:25:00.000Z"));

    expect(result).toMatchObject({ started: 0, skipped: 3 });
    const [, dropped] = createdRuns();
    expect(dropped.triggerPayload.skip).toMatchObject({ reason: "not_running", count: 2 });
    expect(dropped.triggerPayload.skip).not.toHaveProperty("previousScheduledAt");
  });

  test.each([
    ["a disabled workflow", { status: "disabled" }],
    ["a workflow whose trigger is no longer Schedule", { triggerType: "response.completed" }],
  ])(
    "removes the schedule row of %s, only if no tick moved it meanwhile, and starts nothing",
    async (_, row) => {
      db.workflowSchedule.findMany.mockResolvedValue([
        dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z"), ...row }),
      ]);

      const result = await tick(at("2026-12-04T09:00:30.000Z"));

      expect(result).toMatchObject({ started: 0, skipped: 0 });
      expect(db.workflowSchedule.deleteMany).toHaveBeenCalledWith({
        where: { id: "s1", nextRunAt: at("2026-12-04T09:00:00.000Z") },
      });
      expect(db.$transaction).not.toHaveBeenCalled();
    }
  );

  test("without the workflows licence a firing writes no run but its next run still moves on", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);
    licensed.mockResolvedValue(false);

    const result = await tick(at("2026-12-04T09:25:00.000Z"));

    expect(result).toMatchObject({ started: 0, skipped: 0 });
    expect(licensed).toHaveBeenCalledWith("org_1");
    expect(db.workflowSchedule.updateMany).toHaveBeenCalledWith({
      where: { id: "s1", nextRunAt: at("2026-12-04T09:00:00.000Z") },
      data: { nextRunAt: at("2026-12-04T09:30:00.000Z") },
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test("a meter call that hasn't answered holds up neither the dispatch nor the next schedule", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
      dueSchedule({ id: "s2", workflowId: "wf_2", nextRunAt: at("2026-12-04T09:00:10.000Z") }),
    ]);
    // A Stripe call that never settles: awaited, the tick would never return.
    recordMeter.mockReturnValue(new Promise(() => {}));

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toMatchObject({ started: 2 });
    expect(recordMeter).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ workflowId: "wf_1" }));
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ workflowId: "wf_2" }));
  });

  test("a run that fails to dispatch still counts as started and is left queued for the reconciler", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
    ]);
    dispatch.mockRejectedValue(new Error("redis down"));

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toMatchObject({ started: 1 });
    expect(markDispatched).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ workflowRunId: "run_schedule:2026-12-04T09:00Z" }),
      expect.any(String)
    );
  });

  test.each([
    [
      "a key the database already holds",
      () =>
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        }),
    ],
    [
      "rows the client refuses",
      () => new Prisma.PrismaClientValidationError("bad", { clientVersion: "test" }),
    ],
  ])("logs a firing refused for %s and goes on to the next schedule", async (_, makeError) => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
      dueSchedule({ id: "s2", workflowId: "wf_2", nextRunAt: at("2026-12-04T09:00:10.000Z") }),
    ]);
    db.$transaction.mockRejectedValueOnce(makeError());

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toMatchObject({ started: 1, skipped: 0 });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ workflowId: "wf_2" }));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: "wf_1" }),
      "Scheduled workflow firing failed"
    );
  });

  test("logs a schedule whose time zone the runtime doesn't know and goes on to the next one", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({
        id: "s1",
        workflowId: "wf_1",
        nextRunAt: at("2026-12-04T09:00:00.000Z"),
        timeZone: "Not/AZone",
      }),
      dueSchedule({ id: "s2", workflowId: "wf_2", nextRunAt: at("2026-12-04T09:00:10.000Z") }),
    ]);

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result).toMatchObject({ started: 1 });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: "wf_1" }),
      "Scheduled workflow firing failed"
    );
  });

  test.each([
    [
      "an exhausted connection pool",
      new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection", {
        code: "P2024",
        clientVersion: "test",
      }),
    ],
    ["an unexpected error", new Error("database is down")],
  ])("fails the tick on %s, so the next minute's tick tries again", async (_, error) => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
      dueSchedule({ id: "s2", workflowId: "wf_2", nextRunAt: at("2026-12-04T09:00:10.000Z") }),
    ]);
    db.$transaction.mockRejectedValueOnce(error);

    await expect(tick(at("2026-12-04T09:00:30.000Z"))).rejects.toBe(error);
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("stops once the time budget is spent and leaves the remaining schedules due", async () => {
    db.workflowSchedule.findMany.mockResolvedValue([
      dueSchedule({ id: "s1", workflowId: "wf_1", nextRunAt: at("2026-12-04T09:00:00.000Z") }),
      dueSchedule({ id: "s2", workflowId: "wf_2", nextRunAt: at("2026-12-04T09:00:10.000Z") }),
    ]);
    // Start, before s1, then before s2: the second check is past the 1 s budget.
    const clock = [0, 10, 1_500];
    const elapsed = () => clock.shift() ?? 1_500;

    const result = await tick(at("2026-12-04T09:00:30.000Z"), { timeBudgetMs: 1_000, elapsed });

    expect(result).toMatchObject({ started: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ workflowId: "wf_1" }));
  });

  test("reads the due schedules oldest first, at most one batch", async () => {
    await tick(at("2026-12-04T09:00:30.000Z"), { batchSize: 5 });

    expect(db.workflowSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { nextRunAt: { lte: at("2026-12-04T09:00:30.000Z") } },
        orderBy: { nextRunAt: "asc" },
        take: 5,
      })
    );
  });
});

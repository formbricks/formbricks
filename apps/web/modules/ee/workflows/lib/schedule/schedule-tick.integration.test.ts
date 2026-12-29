import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { WORKFLOW_SCHEDULE_LIMITS } from "@formbricks/workflows";
import { createWorkflowsService } from "@formbricks/workflows/server";
import { resetDb } from "@/integration/reset-db";
import { recordWorkflowRunCreatedMeterEvent } from "@/modules/ee/billing/lib/metering";
import { workflowBrandKitStore } from "../brand-kit-store";
import { runWorkflowScheduleTick } from "./schedule-tick";

vi.mock("@/modules/ee/billing/lib/metering", () => ({
  recordWorkflowRunCreatedMeterEvent: vi.fn(() => Promise.resolve()),
}));

/**
 * The Schedule trigger against real Postgres (spec 5.4, ADR 0083, ADR 0084), with a clock the test sets:
 * the rows a tick leaves, also with two ticks at once, and what enable and disable write. Two ticks or
 * two enables at once can only be told apart from one by a real database with both in flight.
 */

const MINUTE = 60_000;
const at = (iso: string) => new Date(iso);

const scheduleTrigger = {
  id: "trigger",
  type: "trigger",
  triggerType: "schedule",
  config: { timeZone: "Europe/Berlin", schedule: { type: "every_n_minutes", minutes: 10 } },
};

const scheduleDefinition = {
  schemaVersion: 1,
  trigger: scheduleTrigger,
  nodes: [
    {
      id: "notify",
      type: "action",
      actionType: "send_email",
      config: {
        from: "noreply@example.com",
        to: "ops@example.com",
        replyTo: [],
        subject: "Snapshot of #recall:schedule.date/fallback:#",
        body: "<p>Queue snapshot</p>",
        attachResponseData: false,
      },
    },
  ],
  edges: [{ id: "e1", source: "trigger", target: "notify" }],
  entryNodeId: "trigger",
};

let organizationId: string;
let workspaceId: string;

const seedWorkspace = async () => {
  const organization = await prisma.organization.create({ data: { name: "ACME Inc." } });
  const workspace = await prisma.workspace.create({
    data: { name: "Retail Banking", organizationId: organization.id },
  });
  organizationId = organization.id;
  workspaceId = workspace.id;
};

/** An enabled Schedule workflow with its version and its schedule's row, due at `nextRunAt`. */
const seedScheduledWorkflow = async (nextRunAt: Date) => {
  const workflow = await prisma.workflow.create({
    data: {
      name: "Branch queue snapshot",
      workspaceId,
      status: "enabled",
      definition: scheduleDefinition as never,
    },
  });
  const version = await prisma.workflowVersion.create({
    data: { workflowId: workflow.id, workspaceId, version: 1, definition: scheduleDefinition as never },
  });
  await prisma.workflowSchedule.create({ data: { workflowId: workflow.id, workspaceId, nextRunAt } });
  return { workflowId: workflow.id, versionId: version.id };
};

const dispatch = vi.fn(() => Promise.resolve());
const licensed = vi.fn((_organizationId: string) => Promise.resolve(true));

const tick = (now: Date) => runWorkflowScheduleTick({ now, dispatch, isWorkflowsEnabled: licensed });

const runsOf = (workflowId: string) =>
  prisma.workflowRun.findMany({ where: { workflowId }, orderBy: { createdAt: "asc" } });

const scheduleOf = (workflowId: string) => prisma.workflowSchedule.findUnique({ where: { workflowId } });

describe("the Schedule trigger's tick (real Postgres)", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    await seedWorkspace();
  });

  test("a firing starts exactly one queued run with its scheduled time, and moves the next run on", async () => {
    const { workflowId, versionId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));

    const result = await tick(at("2026-12-04T09:00:20.000Z"));

    const runs = await runsOf(workflowId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "queued",
      triggerType: "schedule",
      workflowVersionId: versionId,
      isDryRun: false,
      idempotencyKey: "schedule:2026-12-04T09:00Z",
      triggerPayload: {
        type: "schedule",
        workspaceId,
        scheduledAt: "2026-12-04T10:00:00+01:00",
        date: "2026-12-04",
        timeZone: "Europe/Berlin",
      },
    });
    expect(await scheduleOf(workflowId)).toMatchObject({
      nextRunAt: at("2026-12-04T09:10:00.000Z"),
      lastRunId: runs[0].id,
    });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ workflowRunId: runs[0].id, workflowId, workspaceId });
    expect(recordWorkflowRunCreatedMeterEvent).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ started: 1, skipped: 0, oldestDueLagMs: 20_000 });
  });

  test("two ticks at once, and a retried tick, still start one run per firing", async () => {
    const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    const now = at("2026-12-04T09:00:20.000Z");

    await Promise.all([tick(now), tick(now)]);
    await tick(now);

    expect(await runsOf(workflowId)).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  test("nothing is due before the scheduled time", async () => {
    const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));

    await tick(at("2026-12-04T08:59:59.000Z"));

    expect(await runsOf(workflowId)).toEqual([]);
  });

  test("after a gap, the first missed firing runs once with its own time and the rest are one skipped row", async () => {
    const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T06:00:00.000Z"));

    const result = await tick(at("2026-12-04T06:55:00.000Z"));

    const [late, skipped] = await runsOf(workflowId);
    expect(late).toMatchObject({
      status: "queued",
      triggerPayload: { scheduledAt: "2026-12-04T07:00:00+01:00" },
    });
    expect(skipped).toMatchObject({
      status: "skipped",
      startedAt: null,
      finishedAt: null,
      triggerPayload: {
        type: "schedule",
        scheduledAt: "2026-12-04T07:10:00+01:00",
        skip: {
          reason: "not_running",
          count: 5,
          firstScheduledAt: "2026-12-04T07:10:00+01:00",
          lastScheduledAt: "2026-12-04T07:50:00+01:00",
          previousScheduledAt: "2026-12-04T07:00:00+01:00",
        },
      },
    });
    expect(await runsOf(workflowId)).toHaveLength(2);
    expect((await scheduleOf(workflowId))?.nextRunAt).toEqual(at("2026-12-04T07:00:00.000Z"));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ started: 1, skipped: 5, oldestDueLagMs: 55 * MINUTE });
  });

  test("a firing behind a run that is still queued or running starts none and leaves one skipped row", async () => {
    for (const status of ["queued", "running"] as const) {
      await resetDb();
      vi.clearAllMocks();
      await seedWorkspace();
      const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
      await tick(at("2026-12-04T09:00:10.000Z"));
      const [previous] = await runsOf(workflowId);
      await prisma.workflowRun.update({ where: { id: previous.id }, data: { status } });

      await tick(at("2026-12-04T09:10:10.000Z"));

      const runs = await runsOf(workflowId);
      expect(runs).toHaveLength(2);
      expect(runs[1]).toMatchObject({
        status: "skipped",
        idempotencyKey: "schedule:2026-12-04T09:10Z",
        triggerPayload: {
          scheduledAt: "2026-12-04T10:10:00+01:00",
          skip: {
            reason: "previous_run_unfinished",
            count: 1,
            firstScheduledAt: "2026-12-04T10:10:00+01:00",
            lastScheduledAt: "2026-12-04T10:10:00+01:00",
            previousScheduledAt: "2026-12-04T10:00:00+01:00",
          },
        },
      });
      expect(await scheduleOf(workflowId)).toMatchObject({
        nextRunAt: at("2026-12-04T09:20:00.000Z"),
        lastRunId: previous.id,
      });
      // The skipped firing is never queued or billed.
      expect(dispatch).toHaveBeenCalledOnce();
      expect(recordWorkflowRunCreatedMeterEvent).toHaveBeenCalledOnce();
    }
  });

  test("a firing behind a finished run starts a run", async () => {
    const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    await tick(at("2026-12-04T09:00:10.000Z"));
    const [previous] = await runsOf(workflowId);
    await prisma.workflowRun.update({ where: { id: previous.id }, data: { status: "completed" } });

    await tick(at("2026-12-04T09:10:10.000Z"));

    expect((await runsOf(workflowId)).map((run) => run.status)).toEqual(["completed", "queued"]);
  });

  test("without the workflows licence a firing starts no run and writes no row, and the next run moves on", async () => {
    const { workflowId } = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    licensed.mockResolvedValue(false);

    await tick(at("2026-12-04T09:30:10.000Z"));

    expect(licensed).toHaveBeenCalledWith(organizationId);
    expect(await runsOf(workflowId)).toEqual([]);
    expect((await scheduleOf(workflowId))?.nextRunAt).toEqual(at("2026-12-04T09:40:00.000Z"));
    licensed.mockResolvedValue(true);
  });

  test("a firing the database refuses is logged and the tick goes on to the next schedule", async () => {
    const refused = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    const next = await seedScheduledWorkflow(at("2026-12-04T09:00:20.000Z"));
    // A row already holding the firing's key: the run's insert hits the unique constraint.
    await prisma.workflowRun.create({
      data: {
        workflowId: refused.workflowId,
        workspaceId,
        triggerType: "schedule",
        status: "completed",
        idempotencyKey: "schedule:2026-12-04T09:00Z",
        triggerPayload: {
          type: "schedule",
          workspaceId,
          scheduledAt: "2026-12-04T10:00:00+01:00",
          date: "2026-12-04",
          timeZone: "Europe/Berlin",
          triggeredAt: "2026-12-04T09:00:00.000Z",
        },
      },
    });

    const result = await tick(at("2026-12-04T09:00:30.000Z"));

    expect(result.started).toBe(1);
    expect(await runsOf(next.workflowId)).toHaveLength(1);
    // The refused firing stays due, for the next tick to try again.
    expect((await scheduleOf(refused.workflowId))?.nextRunAt).toEqual(at("2026-12-04T09:00:00.000Z"));
  });

  test("an infrastructure error, such as an exhausted connection pool, fails the tick", async () => {
    await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    const exhausted = new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection", {
      code: "P2024",
      clientVersion: "test",
    });

    await expect(
      runWorkflowScheduleTick({
        now: at("2026-12-04T09:00:30.000Z"),
        dispatch,
        isWorkflowsEnabled: async () => Promise.reject(exhausted),
      })
    ).rejects.toBe(exhausted);
  });

  test("stops at the batch size, oldest first, and leaves the rest due for the next tick", async () => {
    const early = await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    const late = await seedScheduledWorkflow(at("2026-12-04T09:00:20.000Z"));

    await runWorkflowScheduleTick({
      now: at("2026-12-04T09:00:30.000Z"),
      dispatch,
      isWorkflowsEnabled: licensed,
      batchSize: 1,
    });

    expect(await runsOf(early.workflowId)).toHaveLength(1);
    expect(await runsOf(late.workflowId)).toEqual([]);
    expect((await scheduleOf(late.workflowId))?.nextRunAt).toEqual(at("2026-12-04T09:00:20.000Z"));
  });
});

describe("enabling and disabling a Schedule workflow (real Postgres)", () => {
  const service = createWorkflowsService({
    prisma,
    webhookTokens: { issue: () => ({ hash: "hash", encrypted: "encrypted" }), reveal: () => "token" },
    brandKits: workflowBrandKitStore,
  });

  const createDraft = async () =>
    (
      await prisma.workflow.create({
        data: { name: "Weekly check-in", workspaceId, definition: scheduleDefinition as never },
      })
    ).id;

  // Enables the draft as the handler does: with the `updatedAt` it was read at.
  const enable = async (workflowId: string) => {
    const { updatedAt } = await prisma.workflow.findUniqueOrThrow({
      where: { id: workflowId },
      select: { updatedAt: true },
    });
    return service.enableWorkflow(
      { workflowId, workspaceId },
      { definition: scheduleDefinition as never, publishedBy: null, expectedUpdatedAt: updatedAt }
    );
  };

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    await seedWorkspace();
  });

  test("enable inserts the schedule's row with the next time strictly after now and starts no run", async () => {
    const workflowId = await createDraft();
    const before = Date.now();

    const enabled = await enable(workflowId);

    const schedule = await scheduleOf(workflowId);
    expect(schedule?.nextRunAt.getTime()).toBeGreaterThan(before);
    expect(schedule?.nextRunAt.getTime()).toBeLessThanOrEqual(before + 10 * MINUTE);
    expect(enabled.schedule?.nextRunAt).toEqual(schedule?.nextRunAt);
    expect(await runsOf(workflowId)).toEqual([]);
  });

  test("disable and archive delete the row, so nothing fires and time spent disabled is not missed", async () => {
    const workflowId = await createDraft();
    await enable(workflowId);

    await service.disableWorkflow({ workflowId, workspaceId });
    expect(await scheduleOf(workflowId)).toBeNull();
    await tick(new Date(Date.now() + 60 * MINUTE));
    expect(await runsOf(workflowId)).toEqual([]);

    const reEnabledAt = Date.now();
    await enable(workflowId);
    expect((await scheduleOf(workflowId))?.nextRunAt.getTime()).toBeGreaterThan(reEnabledAt);

    await service.setStatus({ workflowId, workspaceId }, "archived");
    expect(await scheduleOf(workflowId)).toBeNull();
  });

  test("a run still waiting after disable keeps blocking the schedule once it is enabled again", async () => {
    const workflowId = await createDraft();
    await enable(workflowId);
    const firstDueAt = (await scheduleOf(workflowId))!.nextRunAt;
    await tick(new Date(firstDueAt.getTime() + 10_000));
    const [waiting] = await runsOf(workflowId);
    expect(waiting.status).toBe("queued");
    // A Test run is never a schedule's run, so it doesn't block.
    await prisma.workflowRun.create({
      data: {
        workflowId,
        workspaceId,
        triggerType: "schedule",
        isDryRun: true,
        status: "queued",
        triggerPayload: waiting.triggerPayload as never,
      },
    });

    await service.disableWorkflow({ workflowId, workspaceId });
    await enable(workflowId);

    expect((await scheduleOf(workflowId))?.lastRunId).toBe(waiting.id);
    // The test's clock ran ahead of the real one; the next firing is the one after the waiting run's.
    const nextDueAt = new Date(firstDueAt.getTime() + 10 * MINUTE);
    await prisma.workflowSchedule.update({ where: { workflowId }, data: { nextRunAt: nextDueAt } });
    await tick(new Date(nextDueAt.getTime() + 10_000));
    const live = (await runsOf(workflowId)).filter((run) => !run.isDryRun);
    expect(live.map((run) => run.status)).toEqual(["queued", "skipped"]);
    expect(live[1].triggerPayload).toMatchObject({ skip: { reason: "previous_run_unfinished" } });
  });

  test("enable after a finished schedule run leaves the schedule free to start the next run", async () => {
    const workflowId = await createDraft();
    await enable(workflowId);
    const firstDueAt = (await scheduleOf(workflowId))!.nextRunAt;
    await tick(new Date(firstDueAt.getTime() + 10_000));
    const [finished] = await runsOf(workflowId);
    await prisma.workflowRun.update({ where: { id: finished.id }, data: { status: "completed" } });

    await service.disableWorkflow({ workflowId, workspaceId });
    await enable(workflowId);

    expect((await scheduleOf(workflowId))?.lastRunId).toBeNull();
  });

  test("deleting the workflow deletes its schedule", async () => {
    const workflowId = await createDraft();
    await enable(workflowId);

    await service.deleteWorkflow({ workflowId, workspaceId });

    expect(await prisma.workflowSchedule.count()).toBe(0);
  });

  test("the 51st enabled Schedule workflow is refused, naming the limit, also with two enables at once", async () => {
    for (let index = 0; index < WORKFLOW_SCHEDULE_LIMITS.maxEnabledPerWorkspace - 1; index += 1) {
      await seedScheduledWorkflow(at("2026-12-04T09:00:00.000Z"));
    }
    const [first, second] = [await createDraft(), await createDraft()];

    const results = await Promise.allSettled([enable(first), enable(second)]);

    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refusal = results.find((result) => result.status === "rejected");
    expect(refusal?.reason).toMatchObject({
      status: 422,
      message:
        "Could not enable the workflow: this workspace already has 50 enabled workflows with a Schedule trigger. Disable one of them first.",
    });
    expect(await prisma.workflowSchedule.count({ where: { workspaceId } })).toBe(50);
    // The refused workflow stayed a draft: the whole enable rolled back.
    const statuses = await prisma.workflow.findMany({
      where: { id: { in: [first, second] } },
      select: { status: true },
    });
    expect(statuses.map((workflow) => workflow.status).sort()).toEqual(["draft", "enabled"]);
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { WorkflowNotExecutableError } from "../errors";
import type { TWorkflowExecutableDefinition } from "../types/document";
import type {
  WorkflowRunListRow,
  WorkflowScheduleDelegate,
  WorkflowScheduleRunDelegate,
  WorkflowsDb,
  WorkflowsTransaction,
} from "./ports";
import {
  WORKFLOW_SCHEDULE_LIMIT_FIELD,
  insertWorkflowSchedule,
  withScheduleTriggerPayloads,
} from "./workflow-schedules";

const workflowId = "cm9zr4t2b000208l8h2m1aq3c";
const workspaceId = "cm9zr4mps000008l8btfy1vtz";
const NOW = new Date("2026-12-04T09:10:00.000Z");

const tx = {
  $executeRaw: vi.fn<WorkflowsTransaction["$executeRaw"]>(),
  workflowSchedule: {
    count: vi.fn<WorkflowScheduleDelegate["count"]>(),
    upsert: vi.fn<WorkflowScheduleDelegate["upsert"]>(),
  },
  workflowRun: { findFirst: vi.fn<WorkflowScheduleRunDelegate["findFirst"]>() },
};

const definitionWith = (trigger: Record<string, unknown>) =>
  ({ trigger: { id: "trigger", type: "trigger", ...trigger } }) as unknown as TWorkflowExecutableDefinition;

const scheduleDefinition = definitionWith({
  triggerType: "schedule",
  config: { timeZone: "Europe/Berlin", schedule: { type: "every_n_minutes", minutes: 10 } },
});

const enable = (definition = scheduleDefinition) =>
  insertWorkflowSchedule(tx as unknown as WorkflowsTransaction, { workflowId, workspaceId }, definition, NOW);

beforeEach(() => {
  vi.clearAllMocks();
  tx.workflowSchedule.count.mockResolvedValue(0);
  tx.workflowRun.findFirst.mockResolvedValue(null);
});

describe("insertWorkflowSchedule", () => {
  test("writes nothing for a workflow whose trigger is not Schedule", async () => {
    await enable(definitionWith({ triggerType: "webhook", config: {} }));

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.workflowSchedule.upsert).not.toHaveBeenCalled();
  });

  test("inserts the row with the next time strictly after now, so enabling starts no run", async () => {
    await enable();

    expect(tx.workflowSchedule.upsert).toHaveBeenCalledWith({
      where: { workflowId },
      create: { workflowId, workspaceId, nextRunAt: new Date("2026-12-04T09:20:00.000Z"), lastRunId: null },
      update: { nextRunAt: new Date("2026-12-04T09:20:00.000Z"), lastRunId: null },
    });
  });

  test("takes the workspace's lock before it counts the enabled schedules, leaving this workflow out", async () => {
    await enable();

    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.workflowSchedule.count.mock.invocationCallOrder[0]
    );
    expect(tx.workflowSchedule.count).toHaveBeenCalledWith({
      where: { workspaceId, workflowId: { not: workflowId } },
    });
  });

  test("a run the schedule started before it was disabled, still waiting, becomes its last run", async () => {
    tx.workflowRun.findFirst.mockResolvedValue({ id: "run_waiting" });

    await enable();

    expect(tx.workflowRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workflowId,
          workspaceId,
          triggerType: "schedule",
          isDryRun: false,
          status: { in: ["queued", "running"] },
        },
      })
    );
    expect(tx.workflowSchedule.upsert.mock.calls[0][0]).toMatchObject({
      update: { lastRunId: "run_waiting" },
    });
  });

  test("refuses the 51st enabled Schedule workflow, naming the limit, and writes no row", async () => {
    tx.workflowSchedule.count.mockResolvedValue(50);

    const refusal = await enable().catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(WorkflowNotExecutableError);
    expect((refusal as WorkflowNotExecutableError).message).toContain("already has 50 enabled workflows");
    expect((refusal as WorkflowNotExecutableError).invalidParams).toEqual([
      expect.objectContaining({ name: WORKFLOW_SCHEDULE_LIMIT_FIELD, code: "limit_exceeded" }),
    ]);
    expect(tx.workflowSchedule.upsert).not.toHaveBeenCalled();
  });

  test("lets the 50th enabled Schedule workflow through", async () => {
    tx.workflowSchedule.count.mockResolvedValue(49);

    await enable();

    expect(tx.workflowSchedule.upsert).toHaveBeenCalled();
  });
});

describe("withScheduleTriggerPayloads", () => {
  const findMany = vi.fn<WorkflowsDb["workflowRun"]["findMany"]>();
  const db = { workflowRun: { findMany } } as unknown as WorkflowsDb;
  const row = (id: string, triggerType: string) => ({ id, triggerType }) as unknown as WorkflowRunListRow;

  test("reads nothing when the page has no Schedule run", async () => {
    const runs = [row("run_1", "webhook")];

    expect(await withScheduleTriggerPayloads(db, runs)).toBe(runs);
    expect(findMany).not.toHaveBeenCalled();
  });

  test("leaves a Schedule run whose payload could not be read as it was", async () => {
    findMany.mockResolvedValue([]);
    const runs = [row("run_1", "schedule")];

    expect(await withScheduleTriggerPayloads(db, runs)).toEqual(runs);
  });
});

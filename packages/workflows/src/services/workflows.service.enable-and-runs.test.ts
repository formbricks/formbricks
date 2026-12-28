import {
  definition,
  findUnique,
  makeRow,
  runCreate,
  runFindMany,
  runFindUnique,
  service,
  surveyId,
  update,
  updateMany,
  versionCreate,
  versionFindFirst,
  workspaceId,
} from "./__mocks__/workflows.service-setup";
import { describe, expect, test } from "vitest";
import { WorkflowConflictError, WorkflowInvalidInputError, staleWorkflowError } from "../errors";
import type { TWorkflowTriggerRunPayload } from "../types/runs";
import type { WorkflowRunListRow, WorkflowRunRow, WorkflowRunWithLogsRow } from "./ports";

const runId = "cm9zr4w9d000308l8c5n8xk7e";

const makeRunRow = (overrides: Partial<WorkflowRunRow> = {}): WorkflowRunRow => ({
  id: runId,
  createdAt: new Date("2026-06-12T10:00:00.000Z"),
  updatedAt: new Date("2026-06-12T10:01:00.000Z"),
  workflowId: "cm9zr4t2b000208l8h2m1aq3c",
  workspaceId,
  workflowVersionId: null,
  responseId: null,
  status: "completed",
  triggerType: "response.completed",
  surveyId,
  isDryRun: false,
  attempt: 0,
  error: null,
  startedAt: null,
  finishedAt: null,
  ...overrides,
});

// The runs list query joins the workflow name; list rows are WorkflowRunListRow, not bare WorkflowRunRow.
const makeRunListRow = (overrides: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow => ({
  ...makeRunRow(),
  workflow: { name: "Test Workflow" },
  ...overrides,
});

const makeRunDetail = (overrides: Partial<WorkflowRunWithLogsRow> = {}): WorkflowRunWithLogsRow => ({
  ...makeRunRow(),
  triggerPayload: { triggeredAt: "2026-06-12T10:00:00.000Z" } as unknown as TWorkflowTriggerRunPayload,
  data: { steps: [] },
  idempotencyKey: null,
  nextAttemptAt: null,
  lastErrorAt: null,
  callerIp: null,
  contentDeletedAt: null,
  contentRetentionDays: null,
  workflowVersion: null,
  logs: [],
  ...overrides,
});

describe("enableWorkflow", () => {
  /** When the handler read the draft it enables. */
  const READ_AT = new Date("2026-12-10T10:00:00.000Z");

  test("guards the transition then snapshots version max+1 in one transaction", async () => {
    updateMany.mockResolvedValue({ count: 1 });
    versionFindFirst.mockResolvedValue({ version: 3 });
    findUnique.mockResolvedValue(makeRow({ status: "enabled" }));

    const result = await service.enableWorkflow(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
      { definition, publishedBy: "cm9zr52kh000508l8e3q7bw9j", expectedUpdatedAt: READ_AT }
    );

    // The status guard runs inside the transaction, scoped to draft/disabled rows only.
    expect(updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: "cm9zr4t2b000208l8h2m1aq3c",
        workspaceId,
        status: { in: ["draft", "disabled"] },
        updatedAt: READ_AT,
      },
      data: { status: "enabled" },
    });
    expect(versionCreate.mock.calls[0][0].data).toMatchObject({
      workflowId: "cm9zr4t2b000208l8h2m1aq3c",
      workspaceId,
      version: 4,
      publishedBy: "cm9zr52kh000508l8e3q7bw9j",
    });
    expect(result.status).toBe("enabled");
  });

  test("uses version 1 when no prior version exists and stores null publishedBy", async () => {
    updateMany.mockResolvedValue({ count: 1 });
    versionFindFirst.mockResolvedValue(null);
    findUnique.mockResolvedValue(makeRow({ status: "enabled" }));

    await service.enableWorkflow(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
      { definition, publishedBy: null, expectedUpdatedAt: READ_AT }
    );

    expect(versionCreate.mock.calls[0][0].data.version).toBe(1);
    expect(versionCreate.mock.calls[0][0].data.publishedBy).toBeNull();
  });

  test("rejects with a conflict (and writes no version) when the guard matches no row", async () => {
    updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.enableWorkflow(
        { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
        { definition, publishedBy: null, expectedUpdatedAt: READ_AT }
      )
    ).rejects.toBeInstanceOf(WorkflowConflictError);
    expect(versionCreate).not.toHaveBeenCalled();
  });

  test("refuses a draft rewritten since it was read, as stale, and writes no version", async () => {
    // A kit delete moved the draft's Send email steps after the handler read it (ENG-7915).
    updateMany.mockResolvedValue({ count: 0 });
    const movedAt = new Date("2026-12-10T10:00:05.000Z");
    findUnique.mockResolvedValue(makeRow({ status: "draft", updatedAt: movedAt }));

    const enabling = service.enableWorkflow(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
      { definition, publishedBy: null, expectedUpdatedAt: READ_AT }
    );

    await expect(enabling).rejects.toEqual(staleWorkflowError(movedAt));
    expect(versionCreate).not.toHaveBeenCalled();
  });

  test("maps a simultaneous-enable unique violation (P2002) to a conflict error", async () => {
    updateMany.mockResolvedValue({ count: 1 });
    versionFindFirst.mockResolvedValue({ version: 1 });
    versionCreate.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    await expect(
      service.enableWorkflow(
        { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
        { definition, publishedBy: null, expectedUpdatedAt: READ_AT }
      )
    ).rejects.toBeInstanceOf(WorkflowConflictError);
  });

  test("rethrows non-unique transaction errors unchanged", async () => {
    updateMany.mockResolvedValue({ count: 1 });
    const boom = new Error("connection reset");
    versionFindFirst.mockRejectedValue(boom);

    await expect(
      service.enableWorkflow(
        { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId },
        { definition, publishedBy: null, expectedUpdatedAt: READ_AT }
      )
    ).rejects.toBe(boom);
  });
});

describe("disableWorkflow", () => {
  test("sets status to disabled by composite key", async () => {
    update.mockResolvedValue(makeRow({ status: "disabled" }));
    await service.disableWorkflow({ workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId });
    const args = update.mock.calls[0][0];
    expect(args.where).toEqual({ id_workspaceId: { id: "cm9zr4t2b000208l8h2m1aq3c", workspaceId } });
    expect(args.data).toEqual({ status: "disabled" });
  });
});

describe("listWorkflowRuns", () => {
  test("scopes to the workspace, orders newest-first with an id tie-breaker, and over-fetches by one", async () => {
    runFindMany.mockResolvedValue([makeRunListRow()]);

    await service.listWorkflowRuns({ workspaceId, limit: 20 });

    const args = runFindMany.mock.calls[0][0];
    expect(args.where).toEqual({ workspaceId });
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(args.take).toBe(21);
    // List omits the large JSON columns and joins the workflow name (omit + include compose in Prisma).
    expect(args.omit).toEqual({ triggerPayload: true, data: true, testRunDefinition: true });
    expect(args.include).toEqual({ workflow: { select: { name: true } } });
  });

  test("reads back only the trigger payload of the page's Schedule runs", async () => {
    const payload = {
      type: "schedule",
      workspaceId,
      scheduledAt: "2026-12-04T10:00:00+01:00",
      date: "2026-12-04",
      timeZone: "Europe/Berlin",
      triggeredAt: "2026-12-04T09:00:10.000Z",
    } as TWorkflowTriggerRunPayload;
    runFindMany
      .mockResolvedValueOnce([
        makeRunListRow({ id: "run_schedule", triggerType: "schedule" }),
        makeRunListRow({ id: "run_webhook", triggerType: "webhook" }),
      ])
      .mockResolvedValueOnce([makeRunListRow({ id: "run_schedule", triggerPayload: payload })]);

    const { runs } = await service.listWorkflowRuns({ workspaceId, limit: 20 });

    expect(runFindMany).toHaveBeenCalledTimes(2);
    expect(runFindMany.mock.calls[1][0].where).toEqual({ id: { in: ["run_schedule"] } });
    expect(runs.map((run) => run.triggerPayload)).toEqual([payload, undefined]);
  });

  test("applies workflowId, responseId, statusIn, triggerTypeIn, and isDryRun filters", async () => {
    runFindMany.mockResolvedValue([]);

    await service.listWorkflowRuns({
      workspaceId,
      limit: 20,
      workflowId: "cm9zr4t2b000208l8h2m1aq3c",
      responseId: "cm9zr5resp0000000000000000",
      statusIn: ["failed", "completed"],
      triggerTypeIn: ["webhook"],
      isDryRun: true,
    });

    expect(runFindMany.mock.calls[0][0].where).toEqual({
      workspaceId,
      workflowId: "cm9zr4t2b000208l8h2m1aq3c",
      responseId: "cm9zr5resp0000000000000000",
      status: { in: ["failed", "completed"] },
      triggerType: { in: ["webhook"] },
      isDryRun: true,
    });
  });

  test("leaves out runs of unreadable surveys in SQL, keeping runs with no survey", async () => {
    runFindMany.mockResolvedValue([]);
    const cursor = Buffer.from(
      JSON.stringify({ version: 1, value: "2026-06-12T10:00:00.000Z", id: "cm9zr5a0000000000000000002" }),
      "utf8"
    ).toString("base64url");

    await service.listWorkflowRuns({ workspaceId, limit: 20, cursor, excludeSurveyIds: ["s-1", "s-2"] });

    const { where } = runFindMany.mock.calls[0][0];
    // Nested under AND so the cursor's own OR survives; `IS NULL OR NOT IN` because NOT IN drops nulls.
    expect(where.AND).toEqual([{ OR: [{ surveyId: null }, { surveyId: { notIn: ["s-1", "s-2"] } }] }]);
    expect(where.OR).toHaveLength(2);
  });

  test("adds no survey clause when nothing is excluded", async () => {
    runFindMany.mockResolvedValue([]);
    await service.listWorkflowRuns({ workspaceId, limit: 20, excludeSurveyIds: [] });
    expect(runFindMany.mock.calls[0][0].where).toEqual({ workspaceId });
  });

  test("isDryRun: false is forwarded (excludes dry runs), not dropped", async () => {
    runFindMany.mockResolvedValue([]);
    await service.listWorkflowRuns({ workspaceId, limit: 20, isDryRun: false });
    expect(runFindMany.mock.calls[0][0].where.isDryRun).toBe(false);
  });

  test("combines responseId with isDryRun: false (both forwarded)", async () => {
    runFindMany.mockResolvedValue([]);
    await service.listWorkflowRuns({
      workspaceId,
      limit: 20,
      responseId: "cm9zr5resp0000000000000000",
      isDryRun: false,
    });
    expect(runFindMany.mock.calls[0][0].where).toEqual({
      workspaceId,
      responseId: "cm9zr5resp0000000000000000",
      isDryRun: false,
    });
  });

  test("returns no cursor when the page is not full", async () => {
    runFindMany.mockResolvedValue([makeRunListRow()]);
    const page = await service.listWorkflowRuns({ workspaceId, limit: 20 });
    expect(page.runs).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  test("trims the over-fetched row and emits a next cursor from the last returned row", async () => {
    const older = makeRunListRow({
      id: "cm9zr5b0000000000000000001",
      createdAt: new Date("2026-06-12T09:00:00.000Z"),
    });
    const newest = makeRunListRow({
      id: "cm9zr5a0000000000000000002",
      createdAt: new Date("2026-06-12T10:00:00.000Z"),
    });
    // limit 1 → service over-fetches 2; only the first is returned, cursor points at it.
    runFindMany.mockResolvedValue([newest, older]);

    const page = await service.listWorkflowRuns({ workspaceId, limit: 1 });

    expect(page.runs).toHaveLength(1);
    expect(page.runs[0].id).toBe(newest.id);
    const { nextCursor } = page;
    if (nextCursor === null) {
      throw new Error("expected nextCursor to be present");
    }
    const decoded = JSON.parse(Buffer.from(nextCursor, "base64url").toString("utf8")) as {
      value: string;
      id: string;
    };
    expect(decoded).toEqual({ version: 1, value: "2026-06-12T10:00:00.000Z", id: newest.id });
  });

  test("at the page-size boundary (limit+1 rows) trims the extra row and points the cursor at the last kept row", async () => {
    const rows = [
      makeRunListRow({ id: "cm9zr5c0000000000000000003", createdAt: new Date("2026-06-12T10:00:00.000Z") }),
      makeRunListRow({ id: "cm9zr5c0000000000000000002", createdAt: new Date("2026-06-12T09:00:00.000Z") }),
      makeRunListRow({ id: "cm9zr5c0000000000000000001", createdAt: new Date("2026-06-12T08:00:00.000Z") }),
    ];
    // limit 2 → service over-fetches 3; exactly `limit` rows are returned and hasMore is true.
    runFindMany.mockResolvedValue(rows);

    const page = await service.listWorkflowRuns({ workspaceId, limit: 2 });

    expect(page.runs).toHaveLength(2);
    expect(page.runs.map((r) => r.id)).toEqual([rows[0].id, rows[1].id]);
    const { nextCursor } = page;
    if (nextCursor === null) {
      throw new Error("expected nextCursor to be present");
    }
    const decoded = JSON.parse(Buffer.from(nextCursor, "base64url").toString("utf8")) as {
      value: string;
      id: string;
    };
    expect(decoded).toEqual({ version: 1, value: "2026-06-12T09:00:00.000Z", id: rows[1].id });
  });

  test("decodes an incoming cursor into a keyset where-clause (older rows only)", async () => {
    runFindMany.mockResolvedValue([]);
    const cursor = Buffer.from(
      JSON.stringify({ version: 1, value: "2026-06-12T10:00:00.000Z", id: "cm9zr5a0000000000000000002" }),
      "utf8"
    ).toString("base64url");

    await service.listWorkflowRuns({ workspaceId, limit: 20, cursor });

    expect(runFindMany.mock.calls[0][0].where).toEqual({
      workspaceId,
      OR: [
        { createdAt: { lt: new Date("2026-06-12T10:00:00.000Z") } },
        { createdAt: new Date("2026-06-12T10:00:00.000Z"), id: { lt: "cm9zr5a0000000000000000002" } },
      ],
    });
  });

  test("rejects a malformed cursor before hitting the database", async () => {
    await expect(service.listWorkflowRuns({ workspaceId, limit: 20, cursor: "garbage" })).rejects.toThrow(
      WorkflowInvalidInputError
    );
    expect(runFindMany).not.toHaveBeenCalled();
  });
});

describe("createTestRun", () => {
  test("saves a queued dry run with no version and the draft it runs, so nothing bills or dispatches it", async () => {
    runCreate.mockResolvedValue({ id: runId });
    const triggerPayload = {
      type: "webhook" as const,
      workspaceId: "cm9zr4mps000008l8btfy1vtz",
      payload: { order: 1 },
      triggeredAt: "2026-11-13T10:00:00.000Z",
    };

    const result = await service.createTestRun(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId: "cm9zr4mps000008l8btfy1vtz" },
      { triggerPayload, definition }
    );

    expect(result).toEqual({ id: runId });
    expect(runCreate).toHaveBeenCalledWith({
      data: {
        workflowId: "cm9zr4t2b000208l8h2m1aq3c",
        workspaceId: "cm9zr4mps000008l8btfy1vtz",
        workflowVersionId: null,
        status: "queued",
        triggerType: "webhook",
        isDryRun: true,
        attempt: 0,
        triggerPayload,
        testRunDefinition: definition,
      },
      select: { id: true },
    });
  });

  test("records a response run's survey and response, so the runs list's survey filter covers it", async () => {
    runCreate.mockResolvedValue({ id: runId });

    await service.createTestRun(
      { workflowId: "cm9zr4t2b000208l8h2m1aq3c", workspaceId: "cm9zr4mps000008l8btfy1vtz" },
      {
        triggerPayload: {
          type: "response.completed",
          workspaceId: "cm9zr4mps000008l8btfy1vtz",
          surveyId: "cm9zr4q7i000108l84gozfggr",
          responseId: "cm9zr5res000000000000000a",
          data: {},
          triggeredAt: "2026-11-13T10:00:00.000Z",
        },
        definition,
      }
    );

    expect(runCreate.mock.calls[0][0].data).toMatchObject({
      triggerType: "response.completed",
      surveyId: "cm9zr4q7i000108l84gozfggr",
      responseId: "cm9zr5res000000000000000a",
      isDryRun: true,
    });
  });
});

describe("getWorkflowRun", () => {
  test("loads a run by id and eager-loads its logs ordered by sequence", async () => {
    const detail = makeRunDetail({ logs: [] });
    runFindUnique.mockResolvedValue(detail);

    const result = await service.getWorkflowRun(runId);

    expect(runFindUnique.mock.calls[0][0]).toEqual({
      where: { id: runId },
      include: {
        logs: { orderBy: { sequence: "asc" } },
        workflowVersion: { select: { version: true } },
      },
    });
    expect(result).toBe(detail);
  });

  test("returns null when the run does not exist", async () => {
    runFindUnique.mockResolvedValue(null);
    expect(await service.getWorkflowRun(runId)).toBeNull();
  });
});

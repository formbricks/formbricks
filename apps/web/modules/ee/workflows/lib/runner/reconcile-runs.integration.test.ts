import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import type { WorkflowRunDispatch } from "./dispatch";
import { reconcileOrphanedWorkflowRuns } from "./reconcile-orphaned-runs";
import {
  failStuckSendingHttpRequests,
  reconcileStuckRunningWorkflowRuns,
} from "./reconcile-stuck-running-runs";
import {
  WORKFLOW_HTTP_REQUEST_STUCK_SENDING_ERROR,
  WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR,
  WORKFLOW_RUN_INTERRUPTED_ERROR,
  WORKFLOW_RUN_TIME_LIMIT_ERROR,
  WORKFLOW_RUN_WAITED_TOO_LONG_ERROR,
} from "./run-errors";

vi.mock("@/modules/ee/workflows/lib/analytics/run-failure", () => ({
  captureWorkflowRunFailed: vi.fn(() => Promise.resolve()),
}));

/**
 * The jobs that repair runs (spec 5.5, "The jobs that repair runs") against real Postgres, with a
 * clock the test sets: which rows each rule picks by its query, and what it leaves on them.
 */

const NOW = new Date("2026-12-04T10:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const TIME_LIMIT_MS = 5 * MINUTE;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let workspaceId: string;
let workflowId: string;

const triggerPayload = () =>
  ({ type: "webhook", workspaceId, payload: {}, triggeredAt: NOW.toISOString() }) as never;

const addRun = async (input: {
  status: "queued" | "running" | "completed";
  createdAt?: Date;
  startedAt?: Date | null;
  nextAttemptAt?: Date | null;
  dispatchedAt?: Date | null;
}) =>
  (
    await prisma.workflowRun.create({
      data: {
        workflowId,
        workspaceId,
        status: input.status,
        triggerType: "webhook",
        triggerPayload: triggerPayload(),
        createdAt: input.createdAt ?? ago(MINUTE),
        startedAt: input.startedAt ?? null,
        nextAttemptAt: input.nextAttemptAt ?? null,
        dispatchedAt: input.dispatchedAt ?? null,
      },
    })
  ).id;

const addStep = (
  runId: string,
  input: {
    stepId: string;
    stepType: string;
    status: "running" | "succeeded";
    output?: Record<string, unknown>;
    startedAt?: Date;
  }
) =>
  prisma.workflowRunLog.create({
    data: {
      runId,
      sequence: 0,
      stepId: input.stepId,
      stepType: input.stepType,
      status: input.status,
      output: input.output ?? {},
      startedAt: input.startedAt ?? ago(MINUTE),
    },
  });

const readRun = (id: string) =>
  prisma.workflowRun.findUniqueOrThrow({ where: { id }, include: { logs: { orderBy: { stepId: "asc" } } } });

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "ACME Inc." } });
  workspaceId = (
    await prisma.workspace.create({ data: { name: "Retail Banking", organizationId: organization.id } })
  ).id;
  workflowId = (
    await prisma.workflow.create({
      data: { name: "Notify the team", workspaceId, definition: { nodes: [], edges: [] } as never },
    })
  ).id;
});

describe("a run still running after its deadline (real Postgres)", () => {
  const reconcile = () => reconcileStuckRunningWorkflowRuns({ now: NOW, timeLimitMs: TIME_LIMIT_MS });

  test("is failed 2 minutes after its deadline, not before", async () => {
    const overdue = await addRun({ status: "running", startedAt: ago(TIME_LIMIT_MS + 2 * MINUTE + 1) });
    const withinGrace = await addRun({ status: "running", startedAt: ago(TIME_LIMIT_MS + MINUTE) });

    const result = await reconcile();

    expect(result.recovered).toBe(1);
    expect(await readRun(overdue)).toMatchObject({
      status: "failed",
      error: WORKFLOW_RUN_TIME_LIMIT_ERROR,
      finishedAt: NOW,
    });
    expect((await readRun(withinGrace)).status).toBe("running");
  });

  test("with a step that began and never finished, fails as interrupted and that step's outcome is unknown", async () => {
    const runId = await addRun({ status: "running", startedAt: ago(10 * MINUTE) });
    await addStep(runId, {
      stepId: "a-first",
      stepType: "http_request",
      status: "succeeded",
      output: { status: 200 },
    });
    await addStep(runId, {
      stepId: "b-email",
      stepType: "send_email",
      status: "running",
      output: { to: "x" },
    });

    await reconcile();

    const run = await readRun(runId);
    expect(run).toMatchObject({ status: "failed", error: WORKFLOW_RUN_INTERRUPTED_ERROR });
    expect(run.logs[0]).toMatchObject({ status: "succeeded", output: { status: 200 } });
    expect(run.logs[1]).toMatchObject({
      status: "skipped",
      error:
        "This step was in progress when the run was interrupted. The email may or may not have been sent, and the step is never run again.",
      output: { to: "x", outcomeUnknown: true },
      finishedAt: NOW,
    });
  });

  test("a \"Don't wait\" request still sending is its job's, not a step in progress: the run fails by the time limit and the request is left alone", async () => {
    const runId = await addRun({ status: "running", startedAt: ago(10 * MINUTE) });
    const sending = {
      mode: "dont_wait",
      delivery: "sending",
      request: { method: "GET", url: "https://x.test" },
    };
    await addStep(runId, { stepId: "call", stepType: "http_request", status: "running", output: sending });

    await reconcile();

    const run = await readRun(runId);
    expect(run).toMatchObject({ status: "failed", error: WORKFLOW_RUN_TIME_LIMIT_ERROR });
    expect(run.logs[0]).toMatchObject({ status: "running", output: sending });
  });
});

describe("queued runs (real Postgres)", () => {
  const dispatched: string[] = [];
  const reconcile = () =>
    reconcileOrphanedWorkflowRuns({
      now: NOW,
      dispatch: (input: WorkflowRunDispatch) => {
        dispatched.push(input.workflowRunId);
        return Promise.resolve();
      },
    });

  beforeEach(() => {
    dispatched.length = 0;
  });

  test("a run waiting behind the cap is left alone until its next check is overdue", async () => {
    const waiting = await addRun({
      status: "queued",
      createdAt: ago(HOUR),
      nextAttemptAt: new Date(NOW.getTime() + 30_000),
    });
    const overdue = await addRun({ status: "queued", createdAt: ago(HOUR), nextAttemptAt: ago(10 * MINUTE) });
    const lost = await addRun({
      status: "queued",
      createdAt: ago(10 * MINUTE),
      dispatchedAt: ago(10 * MINUTE),
    });

    await reconcile();

    expect(dispatched.sort()).toEqual([overdue, lost].sort());
    expect(dispatched).not.toContain(waiting);
  });

  test("a long line of waiting runs can't hide a run whose job was lost: the query leaves them out", async () => {
    const createdAt = ago(2 * HOUR);
    await prisma.workflowRun.createMany({
      data: Array.from({ length: 260 }, () => ({
        workflowId,
        workspaceId,
        status: "queued" as const,
        triggerType: "webhook",
        triggerPayload: triggerPayload(),
        createdAt,
        nextAttemptAt: new Date(NOW.getTime() + 60_000),
      })),
    });
    const lost = await addRun({ status: "queued", createdAt: ago(HOUR), dispatchedAt: ago(HOUR) });

    await reconcile();

    expect(dispatched).toEqual([lost]);
  });

  test("after 24 hours a run that waited behind the cap fails with its own error; one never picked up keeps today's", async () => {
    const waited = await addRun({
      status: "queued",
      createdAt: ago(25 * HOUR),
      nextAttemptAt: ago(10 * MINUTE),
    });
    const neverPickedUp = await addRun({
      status: "queued",
      createdAt: ago(25 * HOUR),
      dispatchedAt: ago(25 * HOUR),
    });

    await reconcile();

    expect(await readRun(waited)).toMatchObject({
      status: "failed",
      error: WORKFLOW_RUN_WAITED_TOO_LONG_ERROR,
    });
    expect(await readRun(neverPickedUp)).toMatchObject({
      status: "failed",
      error: "Workflow run was dispatched but never executed and exceeded the reconcile age ceiling",
    });
  });
});

describe('"Don\'t wait" requests still sending (real Postgres)', () => {
  const sendingOutput = (deliveryStartedAt?: Date) => ({
    mode: "dont_wait",
    delivery: "sending",
    request: { method: "GET", url: "https://x.test" },
    ...(deliveryStartedAt ? { deliveryStartedAt: deliveryStartedAt.toISOString() } : {}),
  });

  test("one still sending 10 minutes after it got its slot is failed as possibly sent; a younger one is left alone", async () => {
    const runId = await addRun({ status: "completed" });
    await addStep(runId, {
      stepId: "a-old",
      stepType: "http_request",
      status: "running",
      startedAt: ago(HOUR),
      output: sendingOutput(ago(11 * MINUTE)),
    });
    await addStep(runId, {
      stepId: "b-young",
      stepType: "http_request",
      status: "running",
      startedAt: ago(HOUR),
      output: sendingOutput(ago(9 * MINUTE)),
    });

    const result = await failStuckSendingHttpRequests({ now: NOW });

    expect(result.failed).toBe(1);
    const [old, young] = (await readRun(runId)).logs;
    expect(old).toMatchObject({
      status: "failed",
      error: WORKFLOW_HTTP_REQUEST_STUCK_SENDING_ERROR,
      output: { delivery: "failed" },
    });
    expect(young).toMatchObject({ status: "running", output: { delivery: "sending" } });
  });

  test("one that only waited for its slot is never reported as possibly sent; after 24 hours it fails unsent", async () => {
    const runId = await addRun({ status: "completed" });
    await addStep(runId, {
      stepId: "a-waiting",
      stepType: "http_request",
      status: "running",
      startedAt: ago(2 * HOUR),
      output: sendingOutput(),
    });
    await addStep(runId, {
      stepId: "b-waited",
      stepType: "http_request",
      status: "running",
      startedAt: ago(24 * HOUR + MINUTE),
      output: sendingOutput(),
    });

    await failStuckSendingHttpRequests({ now: NOW });

    const [waiting, waited] = (await readRun(runId)).logs;
    expect(waiting).toMatchObject({ status: "running", output: { delivery: "sending" } });
    expect(waited).toMatchObject({
      status: "failed",
      error: WORKFLOW_HTTP_REQUEST_WAITED_TOO_LONG_ERROR,
      output: { delivery: "failed" },
    });
  });
});

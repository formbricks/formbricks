import {
  authorizeAllow,
  authorized,
  definition,
  deniedResponse,
  handlers,
  listUnreadableSurveyIds,
  makeCtx,
  makeRow,
  readJson,
  responseId,
  service,
  surveyId,
  workflowId,
  workspaceId,
} from "./__mocks__/workflows.handlers-setup";
import { describe, expect, test } from "vitest";
import { WorkflowInvalidInputError } from "../errors";
import type { WorkflowRunListRow, WorkflowRunRow, WorkflowRunWithLogsRow } from "../services/ports";
import type { TWorkflowTriggerRunPayload } from "../types/runs";

const runId = "cm9zr4w9d000308l8c5n8xk7e";

const makeRunRow = (overrides: Partial<WorkflowRunRow> = {}): WorkflowRunRow => ({
  id: runId,
  createdAt: new Date("2026-06-12T10:00:00.000Z"),
  updatedAt: new Date("2026-06-12T10:01:00.000Z"),
  workflowId,
  workspaceId,
  workflowVersionId: null,
  responseId: null,
  status: "completed",
  triggerType: "response.completed",
  surveyId,
  isDryRun: false,
  attempt: 0,
  error: null,
  startedAt: new Date("2026-06-12T10:00:30.000Z"),
  finishedAt: new Date("2026-06-12T10:01:00.000Z"),
  ...overrides,
});

// The runs list serializer reads workflow.name; list rows are WorkflowRunListRow, not bare WorkflowRunRow.
const makeRunListRow = (overrides: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow => ({
  ...makeRunRow(),
  workflow: { name: "My Workflow" },
  ...overrides,
});

// Mirrors the canonical run-data fixture's trigger payload (a valid TWorkflowTriggerRunPayload), so
// the handler's output validation against ZWorkflowRunResource passes.
const validTriggerPayload = {
  type: "response.completed",
  surveyId,
  responseId: "cm9zr4rsp000708l8bqccpfrx",
  endingCardId: "cm9zr4q7i000108l84gozfggr",
  workspaceId,
  data: { response: { email: "jane@example.com", score: 9 } },
  triggeredAt: "2026-06-09T12:01:00.000Z",
} as unknown as TWorkflowTriggerRunPayload;

const makeRunDetail = (overrides: Partial<WorkflowRunWithLogsRow> = {}): WorkflowRunWithLogsRow => ({
  ...makeRunRow(),
  triggerPayload: validTriggerPayload,
  data: { steps: [] },
  idempotencyKey: null,
  nextAttemptAt: null,
  lastErrorAt: null,
  callerIp: null,
  contentDeletedAt: null,
  contentRetentionDays: null,
  workflowVersion: null,
  logs: [
    {
      id: "cm9zr5log0000000000000000a",
      runId,
      sequence: 0,
      stepId: "send-email",
      stepType: "send_email",
      status: "succeeded",
      input: { to: "jane@example.com" },
      output: { messageId: "msg_1" },
      error: null,
      startedAt: new Date("2026-06-12T10:00:30.000Z"),
      finishedAt: new Date("2026-06-12T10:00:31.000Z"),
    },
  ],
  ...overrides,
});

describe("listRuns", () => {
  const runsRequest = (query: string): Request =>
    new Request(`http://localhost/api/v3/workflows/runs?${query}`);

  test("returns 200 with a cursor-paginated envelope of run summaries", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [makeRunListRow()], nextCursor: null });

    const res = await handlers.listRuns({ req: runsRequest(`workspaceId=${workspaceId}`), ctx: makeCtx() });

    expect(res.status).toBe(200);
    const body = await readJson<{
      data: { id: string; workflowName: string }[];
      meta: { limit: number; nextCursor: string | null };
    }>(res);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(runId);
    // The list serializer joins the workflow name onto each row (ZWorkflowRunListItem).
    expect(body.data[0].workflowName).toBe("My Workflow");
    expect(body.meta.limit).toBe(20);
    expect(body.meta.nextCursor).toBeNull();
    expect(authorizeAllow).toHaveBeenCalledWith(workspaceId, "read");
  });

  test("forwards workflowId / responseId / status / isDryRun filters to the service", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [], nextCursor: null });

    await handlers.listRuns({
      req: runsRequest(
        `workspaceId=${workspaceId}&workflowId=${workflowId}&responseId=${responseId}&filter[status][in]=failed,completed&filter[isDryRun][eq]=true`
      ),
      ctx: makeCtx(),
    });

    expect(service.listWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        workflowId,
        responseId,
        statusIn: ["failed", "completed"],
        isDryRun: true,
      })
    );
  });

  test("forwards isDryRun=false alongside a status filter (falsy boolean not dropped)", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [], nextCursor: null });

    await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&filter[isDryRun][eq]=false&filter[status][in]=failed`),
      ctx: makeCtx(),
    });

    expect(service.listWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, isDryRun: false, statusIn: ["failed"] })
    );
  });

  test("forwards a trigger filter, and refuses a trigger type that doesn't exist", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [], nextCursor: null });

    await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&filter[triggerType][in]=webhook`),
      ctx: makeCtx(),
    });
    expect(service.listWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, triggerTypeIn: ["webhook"] })
    );

    const res = await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&filter[triggerType][in]=cron`),
      ctx: makeCtx(),
    });
    expect(res.status).toBe(400);
  });

  test("returns an empty data array and null nextCursor for an empty page", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [], nextCursor: null });

    const res = await handlers.listRuns({ req: runsRequest(`workspaceId=${workspaceId}`), ctx: makeCtx() });

    expect(res.status).toBe(200);
    const body = await readJson<{ data: unknown[]; meta: { nextCursor: string | null } }>(res);
    expect(body.data).toEqual([]);
    expect(body.meta.nextCursor).toBeNull();
  });

  test("maps a WorkflowInvalidInputError from the service (e.g. malformed cursor) to 400", async () => {
    service.listWorkflowRuns.mockRejectedValue(new WorkflowInvalidInputError("malformed cursor"));

    const res = await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&cursor=not-base64url-json`),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(400);
    const body = await readJson<{ code: string }>(res);
    expect(body.code).toBe("bad_request");
  });

  test("rejects a missing workspaceId with 400 and never calls the service", async () => {
    const res = await handlers.listRuns({ req: runsRequest("limit=20"), ctx: makeCtx() });

    expect(res.status).toBe(400);
    expect(service.listWorkflowRuns).not.toHaveBeenCalled();
  });

  test("rejects an out-of-range limit with 400", async () => {
    const res = await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&limit=500`),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(400);
    expect(service.listWorkflowRuns).not.toHaveBeenCalled();
  });

  test("rejects limit below the minimum (limit=0) with 400", async () => {
    const res = await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&limit=0`),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(400);
    expect(service.listWorkflowRuns).not.toHaveBeenCalled();
  });

  test("accepts the minimum limit (limit=1)", async () => {
    service.listWorkflowRuns.mockResolvedValue({ runs: [makeRunListRow()], nextCursor: null });

    const res = await handlers.listRuns({
      req: runsRequest(`workspaceId=${workspaceId}&limit=1`),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(200);
    expect(service.listWorkflowRuns).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }));
  });

  test("returns the authorize denial (403) and never calls the service", async () => {
    authorizeAllow.mockResolvedValue(deniedResponse());

    const res = await handlers.listRuns({ req: runsRequest(`workspaceId=${workspaceId}`), ctx: makeCtx() });

    expect(res.status).toBe(403);
    expect(service.listWorkflowRuns).not.toHaveBeenCalled();
    expect(listUnreadableSurveyIds).not.toHaveBeenCalled();
  });

  // ENG-3282: runs carry their trigger survey's response data, so they follow its visibility.
  test("excludes runs of surveys the caller may not read in the query, with one lookup per page", async () => {
    listUnreadableSurveyIds.mockResolvedValue([surveyId]);
    service.listWorkflowRuns.mockResolvedValue({ runs: [], nextCursor: null });

    await handlers.listRuns({ req: runsRequest(`workspaceId=${workspaceId}`), ctx: makeCtx() });

    expect(listUnreadableSurveyIds).toHaveBeenCalledTimes(1);
    expect(listUnreadableSurveyIds).toHaveBeenCalledWith({
      workspaceId,
      organizationId: authorized.organizationId,
    });
    expect(service.listWorkflowRuns).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, excludeSurveyIds: [surveyId] })
    );
  });
});

describe("getRun", () => {
  test("returns 200 with the full run resource including ordered logs", async () => {
    service.getWorkflowRun.mockResolvedValue(makeRunDetail());

    const res = await handlers.getRun({ ctx: makeCtx(), params: { runId } });

    expect(res.status).toBe(200);
    const body = await readJson<{ data: { id: string; logs: { id: string }[]; triggerPayload: unknown } }>(
      res
    );
    expect(body.data.id).toBe(runId);
    expect(body.data.logs).toHaveLength(1);
    expect(body.data.triggerPayload).toMatchObject({ type: "response.completed", surveyId });
    expect(authorizeAllow).toHaveBeenCalledWith(workspaceId, "read");
  });

  test("returns 403 (not 404) when the run does not exist, without authorizing", async () => {
    service.getWorkflowRun.mockResolvedValue(null);

    const res = await handlers.getRun({ ctx: makeCtx(), params: { runId } });

    expect(res.status).toBe(403);
    expect(authorizeAllow).not.toHaveBeenCalled();
    const body = await readJson<{ code: string }>(res);
    expect(body.code).toBe("forbidden");
  });

  test("returns 403 for a run whose trigger survey the caller may not read", async () => {
    service.getWorkflowRun.mockResolvedValue(makeRunDetail());
    listUnreadableSurveyIds.mockResolvedValue([surveyId]);

    const res = await handlers.getRun({ ctx: makeCtx(), params: { runId } });

    expect(res.status).toBe(403);
    expect(listUnreadableSurveyIds).toHaveBeenCalledWith({
      workspaceId,
      organizationId: authorized.organizationId,
      surveyIds: [surveyId],
    });
    const body = await readJson<{ code: string; data?: unknown }>(res);
    expect(body.code).toBe("forbidden");
    expect(JSON.stringify(body)).not.toContain("jane@example.com");
  });

  test("returns a run without a trigger survey with no visibility lookup", async () => {
    service.getWorkflowRun.mockResolvedValue(makeRunDetail({ surveyId: null }));

    const res = await handlers.getRun({ ctx: makeCtx(), params: { runId } });

    expect(res.status).toBe(200);
    expect(listUnreadableSurveyIds).not.toHaveBeenCalled();
  });

  test("authorizes against the loaded run's workspace and returns its denial on mismatch", async () => {
    service.getWorkflowRun.mockResolvedValue(makeRunDetail({ workspaceId: "cm9zr4other00000000000000x" }));
    authorizeAllow.mockResolvedValue(deniedResponse());

    const res = await handlers.getRun({ ctx: makeCtx(), params: { runId } });

    expect(res.status).toBe(403);
    expect(authorizeAllow).toHaveBeenCalledWith("cm9zr4other00000000000000x", "read");
    const body = await readJson<{ code: string }>(res);
    expect(body.code).toBe("forbidden");
  });
});

// Negative controls for the authorization level itself. This PR lowered two handlers from
// "readWrite" to "read" after verifying they write nothing; without these, making the same move on a
// handler that DOES write would pass the whole suite — the level was previously asserted in only
// three places, all of them expecting "read".
describe("write handlers authorize at readWrite", () => {
  const jsonRequest = (method: string, body: unknown): Request =>
    new Request("http://localhost/api/v3/workflows/x", {
      method,
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });

  const params = { workflowId };

  const writeHandlers: [string, () => Promise<Response>][] = [
    [
      "create",
      () =>
        handlers.create({ req: jsonRequest("POST", { workspaceId, name: "n", definition }), ctx: makeCtx() }),
    ],
    ["patch", () => handlers.patch({ req: jsonRequest("PATCH", { name: "n" }), ctx: makeCtx(), params })],
    ["duplicate", () => handlers.duplicate({ req: jsonRequest("POST", {}), ctx: makeCtx(), params })],
    ["delete", () => handlers.delete({ ctx: makeCtx(), params })],
    ["archive", () => handlers.archive({ ctx: makeCtx(), params })],
    ["unarchive", () => handlers.unarchive({ ctx: makeCtx(), params })],
    ["enable", () => handlers.enable({ ctx: makeCtx(), params })],
    ["disable", () => handlers.disable({ ctx: makeCtx(), params })],
  ];

  test.each(writeHandlers)("%s authorizes at readWrite", async (_name, invoke) => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));
    service.createWorkflow.mockResolvedValue(makeRow());
    service.updateWorkflow.mockResolvedValue(makeRow());
    service.duplicateWorkflow.mockResolvedValue(makeRow());

    await invoke();

    expect(authorizeAllow).toHaveBeenCalledWith(workspaceId, "readWrite");
  });
});

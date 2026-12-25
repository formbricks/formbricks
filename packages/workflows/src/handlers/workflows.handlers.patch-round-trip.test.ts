import {
  definition,
  handlers,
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
import type { WorkflowRowWithLastRun } from "../services/ports";

describe("patch with a body round-tripped from GET (ENG-3080)", () => {
  const otherSurveyId = "cm9zr4q7i000108l8other001";
  const patchRequest = (body: unknown): Request =>
    new Request("http://localhost/api/v3/workflows/x", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });

  type TResource = Record<string, unknown> & { definition: typeof definition; updatedAt: string };

  /** What GET returns for the stored row: the body a read-modify-write client starts from. */
  const getResource = async (row: WorkflowRowWithLastRun): Promise<TResource> => {
    service.getWorkflowById.mockResolvedValue(row);
    const res = await handlers.get({ ctx: makeCtx(), params: { workflowId } });
    expect(res.status).toBe(200);
    return (await readJson<{ data: TResource }>(res)).data;
  };

  const patch = (body: unknown) =>
    handlers.patch({ req: patchRequest(body), ctx: makeCtx(), params: { workflowId } });

  type TProblem = { code: string; detail: string; invalid_params?: Record<string, unknown>[] };

  const storedWithRun = (overrides: Partial<WorkflowRowWithLastRun> = {}): WorkflowRowWithLastRun =>
    makeRow({
      createdBy: "cm9zr52kh000508l8e3q7bw9j",
      creator: { name: "Ada" },
      runs: [
        {
          id: "cm9zr4run000008l8run00001",
          workflowId,
          workspaceId,
          workflowVersionId: null,
          status: "completed",
          isDryRun: false,
          triggerType: "response.completed",
          surveyId,
          responseId,
          error: null,
          attempt: 1,
          createdAt: new Date("2026-06-12T10:00:00.000Z"),
          updatedAt: new Date("2026-06-12T10:00:01.000Z"),
          startedAt: new Date("2026-06-12T10:00:00.500Z"),
          finishedAt: new Date("2026-06-12T10:00:01.000Z"),
        },
      ],
      _count: { runs: 1 },
      ...overrides,
    });

  test("accepts the GET resource sent straight back, and changes nothing", async () => {
    const row = storedWithRun();
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(row);

    const res = await patch(resource);

    expect(res.status).toBe(200);
    expect((await readJson<{ data: TResource }>(res)).data).toEqual(resource);
    // With a definition, the guarded write comes first, then the content (see the race tests below).
    expect(service.updateWorkflow.mock.calls.map((call) => call[1])).toEqual([
      { expectedUpdatedAt: row.updatedAt },
      {
        name: row.name,
        description: row.description,
        definition: row.definition,
        // What the step's kits are kept from (ADR 0097).
        storedDefinition: row.definition,
        expectedUpdatedAt: row.updatedAt,
        issueWebhookToken: false,
      },
    ]);
  });

  test("accepts a GET resource with one field changed, and writes only what the body may write", async () => {
    const row = storedWithRun();
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(makeRow({ name: "Renamed" }));

    const res = await patch({ ...resource, name: "Renamed" });

    expect(res.status).toBe(200);
    const written = service.updateWorkflow.mock.calls[1][1];
    expect(written.name).toBe("Renamed");
    expect(Object.keys(written).sort()).toEqual(
      [
        "definition",
        "description",
        "expectedUpdatedAt",
        "issueWebhookToken",
        "name",
        "storedDefinition",
      ].sort()
    );
  });

  test("an enabled workflow's GET resource can be renamed once the definition is left out", async () => {
    const row = storedWithRun({ status: "enabled" });
    const { definition: _definition, ...resource } = await getResource(row);
    service.updateWorkflow.mockResolvedValue(makeRow({ status: "enabled", name: "Renamed" }));

    const res = await patch({ ...resource, name: "Renamed" });

    expect(res.status).toBe(200);
    expect(service.updateWorkflow.mock.calls[0][1]).toEqual({
      name: "Renamed",
      description: null,
      expectedUpdatedAt: row.updatedAt,
      issueWebhookToken: false,
    });
  });

  test("an enabled workflow's whole GET resource can be renamed: its unchanged definition is not an edit", async () => {
    const row = storedWithRun({ status: "enabled" });
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(makeRow({ status: "enabled", name: "Renamed" }));

    const res = await patch({ ...resource, name: "Renamed" });

    expect(res.status).toBe(200);
    expect(service.updateWorkflow.mock.calls[0][1]).toEqual({
      name: "Renamed",
      description: null,
      expectedUpdatedAt: row.updatedAt,
      issueWebhookToken: false,
    });
  });

  test("an enabled workflow's GET resource sent back with its definition only makes no write", async () => {
    const row = storedWithRun({ status: "enabled" });
    const resource = await getResource(row);

    const res = await patch({ definition: resource.definition, updatedAt: resource.updatedAt });

    expect(res.status).toBe(200);
    expect((await readJson<{ data: TResource }>(res)).data).toEqual(resource);
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("an enabled workflow still refuses a changed definition sent with its GET resource", async () => {
    const resource = await getResource(storedWithRun({ status: "enabled" }));

    const res = await patch({
      ...resource,
      definition: {
        ...resource.definition,
        nodes: [{ ...definition.nodes[0], id: "renamed-step" }],
        edges: [{ ...definition.edges[0], target: "renamed-step" }],
      },
    });

    expect(res.status).toBe(422);
    expect((await readJson<TProblem>(res)).code).toBe("invalid_workflow_state");
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("a stale updatedAt fails even when the rest of the body would change nothing", async () => {
    const resource = await getResource(storedWithRun({ status: "enabled" }));

    const res = await patch({ definition: resource.definition, updatedAt: "2026-06-01T00:00:00.000Z" });

    expect(res.status).toBe(409);
    expect((await readJson<TProblem>(res)).detail).toContain("2026-06-12T09:30:00.000Z");
  });

  test("a createdAt that only parses to the same instant is not the value GET returned", async () => {
    const resource = await getResource(storedWithRun());

    const res = await patch({ ...resource, createdAt: "June 11, 2026 09:30:00 UTC" });

    expect(res.status).toBe(422);
  });

  test.each([
    ["id", "cm9zr4t2b000208l8another1"],
    ["workspaceId", "cm9zr4mps000008l8another1"],
    ["createdBy", "cm9zr52kh000508l8another1"],
    ["createdAt", "2020-01-01T00:00:00.000Z"],
    ["status", "enabled"],
    ["triggerType", "webhook"],
    ["surveyId", otherSurveyId],
  ])(
    "changing the server-owned %s answers 422 read_only_field naming the submitted value",
    async (key, value) => {
      const resource = await getResource(storedWithRun());

      const res = await patch({ ...resource, [key]: value });

      expect(res.status).toBe(422);
      const problem = await readJson<TProblem>(res);
      expect(problem.code).toBe("unprocessable_content");
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({ name: key, code: "read_only_field", identifier: value }),
      ]);
      expect(service.updateWorkflow).not.toHaveBeenCalled();
    }
  );

  test("a changed status points the caller at the lifecycle operations", async () => {
    const resource = await getResource(storedWithRun());

    const res = await patch({ ...resource, status: "enabled" });

    const [issue] = (await readJson<TProblem>(res)).invalid_params ?? [];
    expect(issue.reason).toMatch(/enable/);
    expect(issue.reason).toMatch(/disable/);
  });

  test("a non-string server-owned value is refused without echoing it as an identifier", async () => {
    const resource = await getResource(storedWithRun());

    const res = await patch({ ...resource, id: 42 });

    expect(res.status).toBe(422);
    const [issue] = (await readJson<TProblem>(res)).invalid_params ?? [];
    expect(issue).toMatchObject({ name: "id", code: "read_only_field" });
    expect(issue).not.toHaveProperty("identifier");
  });

  test("runCount, lastRun and creator change on their own, so any echoed value is ignored", async () => {
    const row = storedWithRun();
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(row);

    const res = await patch({ ...resource, runCount: 7, lastRun: null, creator: { name: "Someone else" } });

    expect(res.status).toBe(200);
    expect(service.updateWorkflow.mock.calls[0][1]).not.toHaveProperty("runCount");
    expect(service.updateWorkflow.mock.calls[0][1]).not.toHaveProperty("lastRun");
    expect(service.updateWorkflow.mock.calls[0][1]).not.toHaveProperty("creator");
  });

  test("a trigger moved to another survey may echo the old derived surveyId, or the new one", async () => {
    const row = storedWithRun();
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(row);
    const moved = {
      ...resource.definition,
      trigger: { ...definition.trigger, config: { surveyId: otherSurveyId, endingCardIds: [] } },
    };

    expect((await patch({ ...resource, definition: moved })).status).toBe(200);
    expect((await patch({ ...resource, definition: moved, surveyId: otherSurveyId })).status).toBe(200);
  });

  test("a stale updatedAt fails with 409 before anything is written", async () => {
    const resource = await getResource(storedWithRun());

    const res = await patch({ ...resource, name: "Renamed", updatedAt: "2026-06-01T00:00:00.000Z" });

    expect(res.status).toBe(409);
    expect((await readJson<TProblem>(res)).code).toBe("conflict");
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("an updatedAt that is not an ISO 8601 date-time answers 422 read_only_field", async () => {
    const resource = await getResource(storedWithRun());

    const res = await patch({ ...resource, updatedAt: "1" });

    expect(res.status).toBe(422);
    expect((await readJson<TProblem>(res)).invalid_params).toEqual([
      expect.objectContaining({ name: "updatedAt", code: "read_only_field" }),
    ]);
  });

  test("a matching updatedAt becomes the write's precondition; no updatedAt writes as before", async () => {
    const row = storedWithRun();
    const resource = await getResource(row);
    service.updateWorkflow.mockResolvedValue(row);

    await patch({ name: "Renamed", updatedAt: resource.updatedAt });
    await patch({ name: "Renamed" });

    expect(service.updateWorkflow.mock.calls[0][1]).toEqual({
      name: "Renamed",
      expectedUpdatedAt: row.updatedAt,
      issueWebhookToken: false,
    });
    expect(service.updateWorkflow.mock.calls[1][1]).toEqual({ name: "Renamed", issueWebhookToken: false });
  });

  test("a body of only server-owned fields is still an empty patch", async () => {
    service.getWorkflowById.mockResolvedValue(storedWithRun());

    const res = await patch({ id: workflowId });

    expect(res.status).toBe(400);
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });
});

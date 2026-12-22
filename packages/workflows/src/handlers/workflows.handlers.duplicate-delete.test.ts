import {
  definition,
  handlers,
  makeCtx,
  makeRow,
  readJson,
  service,
  surveyId,
  verifyTriggerSurvey,
  workflowId,
  workspaceId,
} from "./__mocks__/workflows.handlers-setup";
import { describe, expect, test } from "vitest";

describe("duplicate", () => {
  const emptyPost = (): Request =>
    new Request("http://localhost/api/v3/workflows/x/duplicate", { method: "POST" });

  test("creates a copy and returns 201 with a Location header", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.duplicateWorkflow.mockResolvedValue(makeRow());

    const res = await handlers.duplicate({ req: emptyPost(), ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(201);
    expect(res.headers.get("Location")).toBe(`/api/v3/workflows/${workflowId}`);
    expect(service.duplicateWorkflow).toHaveBeenCalledWith(expect.objectContaining({ id: workflowId }), {
      name: undefined,
      createdBy: "cm9zr52kh000508l8e3q7bw9j",
    });
  });
});

describe("a stored definition that predates the save-time rules", () => {
  // 26 steps (over the limit of 25) and an If/else whose path the Variable path rule refuses: both
  // could be saved before the rules existed, so they must keep reading; writing them is refused.
  const emailNode = definition.nodes[0];
  const nodes = [
    {
      id: "check",
      type: "if_else" as const,
      config: {
        condition: {
          id: "g",
          connector: "and" as const,
          conditions: [{ id: "c1", left: { path: "data.q1" }, operator: "exists" as const }],
        },
      },
    },
    ...Array.from({ length: 25 }, (_, index) => ({ ...emailNode, id: `email-${index}` })),
  ];
  const edges = [
    { id: "e-check", source: "trigger", target: "check" },
    { id: "e-then", source: "check", target: "email-0", sourceHandle: "then" },
    ...nodes.slice(2).map((node, index) => ({ id: `e-${index}`, source: `email-${index}`, target: node.id })),
  ];
  const stored = { ...definition, nodes, edges };
  const emptyPost = (): Request =>
    new Request("http://localhost/api/v3/workflows/x/duplicate", { method: "POST" });

  test("reads with 200", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: stored }));

    const res = await handlers.get({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
  });

  test("disables and archives with 200", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled", definition: stored }));
    service.disableWorkflow.mockResolvedValue(makeRow({ status: "disabled", definition: stored }));
    expect((await handlers.disable({ ctx: makeCtx(), params: { workflowId } })).status).toBe(200);

    service.getWorkflowById.mockResolvedValue(makeRow({ status: "disabled", definition: stored }));
    service.setStatus.mockResolvedValue(makeRow({ status: "archived", definition: stored }));
    expect((await handlers.archive({ ctx: makeCtx(), params: { workflowId } })).status).toBe(200);
  });

  test("saving it is refused with 400", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: stored }));

    const res = await handlers.patch({
      req: new Request("http://localhost/api/v3/workflows/x", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ definition: stored }),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(400);
    const body = await readJson<{ invalid_params: unknown }>(res);
    expect(JSON.stringify(body.invalid_params)).toMatch(/at most 25 steps/);
    expect(JSON.stringify(body.invalid_params)).toMatch(/payload\., steps\., response\./);
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("duplicating it is refused with 400", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: stored }));

    const res = await handlers.duplicate({ req: emptyPost(), ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(400);
    expect(service.duplicateWorkflow).not.toHaveBeenCalled();
  });

  test("enabling it is refused with 422 workflow_not_executable", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "disabled", definition: stored }));

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    const body = await readJson<{ code: string; invalid_params: unknown }>(res);
    expect(body.code).toBe("workflow_not_executable");
    expect(JSON.stringify(body.invalid_params)).toMatch(/at most 25 steps/);
    expect(service.enableWorkflow).not.toHaveBeenCalled();
  });
});

describe("trigger survey attach-time guard (ENG-3283)", () => {
  const otherSurveyId = "cm9zr4q7i000108l84gozfggs";
  const restricted = { surveyExists: true, missingEndingCardIds: [], surveyNotWorkspaceVisible: true };
  const jsonRequest = (method: string, body: unknown): Request =>
    new Request("http://localhost/api/v3/workflows", {
      method,
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  const boundTo = (id: string) => ({
    ...definition,
    trigger: { ...definition.trigger, config: { surveyId: id, endingCardIds: [] } },
  });

  const expectRefused = async (res: Response) => {
    expect(res.status).toBe(422);
    const body = await readJson<{ code: string; invalid_params: Array<{ name: string }> }>(res);
    expect(body.code).toBe("workflow_not_executable");
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "definition.trigger.config.surveyId" }),
    ]);
  };

  test("create refuses a draft bound to a survey the workspace cannot see", async () => {
    verifyTriggerSurvey.mockResolvedValue(restricted);

    const res = await handlers.create({
      req: jsonRequest("POST", { workspaceId, name: "Notify team", definition }),
      ctx: makeCtx(),
    });

    await expectRefused(res);
    expect(verifyTriggerSurvey).toHaveBeenCalledWith({ workspaceId, surveyId, endingCardIds: [] });
    expect(service.createWorkflow).not.toHaveBeenCalled();
  });

  test("patch refuses pointing the trigger at a survey the workspace cannot see", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    verifyTriggerSurvey.mockResolvedValue(restricted);

    const res = await handlers.patch({
      req: jsonRequest("PATCH", { definition: boundTo(otherSurveyId) }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    await expectRefused(res);
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("patch keeps an existing binding editable: an unchanged trigger survey is not re-checked", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    service.updateWorkflow.mockResolvedValue(makeRow());
    verifyTriggerSurvey.mockResolvedValue(restricted);

    const res = await handlers.patch({
      req: jsonRequest("PATCH", { definition: boundTo(surveyId) }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(200);
    expect(verifyTriggerSurvey).not.toHaveBeenCalled();
  });

  test("duplicate refuses copying a workflow bound to a survey the workspace cannot see", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    verifyTriggerSurvey.mockResolvedValue(restricted);

    const res = await handlers.duplicate({
      req: new Request("http://localhost/api/v3/workflows/x/duplicate", { method: "POST" }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    await expectRefused(res);
    expect(service.duplicateWorkflow).not.toHaveBeenCalled();
  });

  test("a workspace-visible trigger survey is accepted on create", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());

    const res = await handlers.create({
      req: jsonRequest("POST", { workspaceId, name: "Notify team", definition }),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(201);
    expect(verifyTriggerSurvey).toHaveBeenCalledOnce();
  });
});

describe("delete", () => {
  test("hard-deletes and returns 204", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.deleteWorkflow.mockResolvedValue(undefined);

    const res = await handlers.delete({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(204);
    expect(service.deleteWorkflow).toHaveBeenCalledWith({ workflowId, workspaceId });
  });

  test("returns 403 for an unknown workflow without deleting", async () => {
    service.getWorkflowById.mockResolvedValue(null);

    const res = await handlers.delete({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(403);
    expect(service.deleteWorkflow).not.toHaveBeenCalled();
  });
});

describe("archive / unarchive", () => {
  test("archives a draft workflow", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    service.setStatus.mockResolvedValue(makeRow({ status: "archived" }));

    const res = await handlers.archive({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(service.setStatus).toHaveBeenCalledWith({ workflowId, workspaceId }, "archived");
  });

  test("rejects archiving an already-archived workflow with 422", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "archived" }));

    const res = await handlers.archive({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    expect(service.setStatus).not.toHaveBeenCalled();
  });

  test("unarchives an archived workflow back to draft", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "archived" }));
    service.setStatus.mockResolvedValue(makeRow({ status: "draft" }));

    const res = await handlers.unarchive({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(service.setStatus).toHaveBeenCalledWith({ workflowId, workspaceId }, "draft");
  });

  test("rejects unarchiving a non-archived workflow with 422", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));

    const res = await handlers.unarchive({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    expect(service.setStatus).not.toHaveBeenCalled();
  });
});

describe("a Switch step (ENG-7157)", () => {
  const emailNode = definition.nodes[0];
  const withSwitch = (cases: { id: string; name: string }[]) => ({
    ...definition,
    nodes: [
      {
        id: "route",
        type: "switch" as const,
        config: {
          left: { path: "response.plan" },
          cases: cases.map((switchCase) => ({
            ...switchCase,
            operator: "equals" as const,
            right: switchCase.id,
          })),
        },
      },
      { ...emailNode, id: "gold-email" },
      { ...emailNode, id: "default-email" },
    ],
    edges: [
      { id: "e1", source: "trigger", target: "route" },
      { id: "e2", source: "route", target: "gold-email", sourceHandle: "gold" },
      { id: "e3", source: "route", target: "default-email", sourceHandle: "default" },
    ],
  });
  const goldAndSilver = withSwitch([
    { id: "gold", name: "Gold" },
    { id: "silver", name: "Silver" },
  ]);

  test("is created with 201 and read back as written", async () => {
    service.createWorkflow.mockResolvedValue(makeRow({ definition: goldAndSilver }));

    const res = await handlers.create({
      req: new Request("http://localhost/api/v3/workflows", {
        method: "POST",
        body: JSON.stringify({ workspaceId, name: "Route by plan", definition: goldAndSilver }),
        headers: { "Content-Type": "application/json" },
      }),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(201);
    const body = await readJson<{ data: { definition: { nodes: { config: unknown }[] } } }>(res);
    expect(body.data.definition.nodes[0].config).toEqual(goldAndSilver.nodes[0].config);
  });

  test("a change to more than 10 cases is refused with 400", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: goldAndSilver }));
    const elevenCases = withSwitch(
      Array.from({ length: 11 }, (_, index) => ({
        id: index === 0 ? "gold" : `case-${index}`,
        name: `Case ${index}`,
      }))
    );

    const res = await handlers.patch({
      req: new Request(`http://localhost/api/v3/workflows/${workflowId}`, {
        method: "PATCH",
        body: JSON.stringify({ definition: elevenCases }),
        headers: { "Content-Type": "application/json" },
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(400);
    expect(JSON.stringify(await readJson(res))).toMatch(/at most 10 cases/);
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("is enabled with 200", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft", definition: goldAndSilver }));
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled", definition: goldAndSilver }));

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
  });

  test("enabling with an unnamed case is refused with 422 workflow_not_executable", async () => {
    const unnamed = withSwitch([
      { id: "gold", name: "Gold" },
      { id: "silver", name: "" },
    ]);
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft", definition: unnamed }));

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    expect(JSON.stringify(await readJson(res))).toMatch(/workflow_not_executable/);
    expect(service.enableWorkflow).not.toHaveBeenCalled();
  });
});

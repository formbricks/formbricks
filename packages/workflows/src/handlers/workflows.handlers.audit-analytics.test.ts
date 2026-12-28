import {
  authorizeAllow,
  definition,
  deniedResponse,
  handlers,
  logger,
  makeCtx,
  makeRow,
  service,
  verifyTriggerSurvey,
  workflowId,
  workspaceId,
} from "./__mocks__/workflows.handlers-setup";
import { describe, expect, test, vi } from "vitest";
import type { WorkflowRowWithLastRun } from "../services/ports";
import type { WorkflowApiContext } from "./context";

describe("recordAudit (audit-sink port)", () => {
  const copyId = "cm9zr4t2b000208l8h2m1xyz9";
  const recordAudit = vi.fn<NonNullable<WorkflowApiContext["recordAudit"]>>();
  const auditCtx = (overrides: Partial<WorkflowApiContext> = {}): WorkflowApiContext =>
    makeCtx({ recordAudit, ...overrides });

  const postRequest = (body?: unknown): Request =>
    new Request("http://localhost/api/v3/workflows", {
      method: "POST",
      ...(body !== undefined
        ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
        : {}),
    });
  const patchRequest = (body: unknown): Request =>
    new Request("http://localhost/api/v3/workflows/x", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });

  test("create surfaces the new id and a new-object snapshot (no old object)", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());

    await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: auditCtx(),
    });

    expect(recordAudit).toHaveBeenCalledTimes(1);
    const detail = recordAudit.mock.calls[0][0];
    expect(detail.targetId).toBe(workflowId);
    expect(detail.workspaceId).toBe(workspaceId);
    expect(detail.oldObject).toBeUndefined();
    expect(detail.newObject).toEqual(expect.objectContaining({ id: workflowId, workspaceId }));
  });

  test("update surfaces before/after snapshots showing the changed name", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft", name: "Before" }));
    service.updateWorkflow.mockResolvedValue(makeRow({ name: "After" }));

    await handlers.patch({ req: patchRequest({ name: "After" }), ctx: auditCtx(), params: { workflowId } });

    expect(recordAudit).toHaveBeenCalledTimes(1);
    const detail = recordAudit.mock.calls[0][0];
    expect(detail.targetId).toBe(workflowId);
    expect(detail.oldObject).toEqual(expect.objectContaining({ name: "Before" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ name: "After" }));
  });

  test("delete surfaces the removed object (no new object)", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.deleteWorkflow.mockResolvedValue(undefined);

    await handlers.delete({ ctx: auditCtx(), params: { workflowId } });

    expect(recordAudit).toHaveBeenCalledTimes(1);
    const detail = recordAudit.mock.calls[0][0];
    expect(detail.targetId).toBe(workflowId);
    expect(detail.oldObject).toEqual(expect.objectContaining({ id: workflowId }));
    expect(detail.newObject).toBeUndefined();
  });

  test("duplicate surfaces the copy's id, not the source id", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.duplicateWorkflow.mockResolvedValue(makeRow({ id: copyId, name: "Notify team (copy)" }));

    await handlers.duplicate({
      req: new Request("http://localhost/api/v3/workflows/x/duplicate", { method: "POST" }),
      ctx: auditCtx(),
      params: { workflowId },
    });

    expect(recordAudit).toHaveBeenCalledTimes(1);
    const detail = recordAudit.mock.calls[0][0];
    expect(detail.targetId).toBe(copyId);
    expect(detail.oldObject).toBeUndefined();
    expect(detail.newObject).toEqual(expect.objectContaining({ id: copyId }));
  });

  test("enable surfaces the draft -> enabled status transition in both snapshots", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled" }));

    await handlers.enable({ ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    expect(detail.oldObject).toEqual(expect.objectContaining({ status: "draft" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ status: "enabled" }));
  });

  test("disable surfaces the enabled -> disabled status transition", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));
    service.disableWorkflow.mockResolvedValue(makeRow({ status: "disabled" }));

    await handlers.disable({ ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    expect(detail.oldObject).toEqual(expect.objectContaining({ status: "enabled" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ status: "disabled" }));
  });

  test("archive surfaces the * -> archived status transition", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    service.setStatus.mockResolvedValue(makeRow({ status: "archived" }));

    await handlers.archive({ ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    expect(detail.oldObject).toEqual(expect.objectContaining({ status: "draft" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ status: "archived" }));
  });

  test("unarchive surfaces the archived -> draft status transition", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "archived" }));
    service.setStatus.mockResolvedValue(makeRow({ status: "draft" }));

    await handlers.unarchive({ ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    expect(detail.oldObject).toEqual(expect.objectContaining({ status: "archived" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ status: "draft" }));
  });

  test("redacts send_email PII in the snapshot definition while keeping the diff readable", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft", name: "Before" }));
    service.updateWorkflow.mockResolvedValue(makeRow({ status: "draft", name: "After" }));

    await handlers.patch({ req: patchRequest({ name: "After" }), ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    // Emails from the definition fixture must not leak into either snapshot.
    expect(JSON.stringify(detail.oldObject)).not.toContain("@example.com");
    expect(JSON.stringify(detail.newObject)).not.toContain("@example.com");
    // The non-PII change is still readable.
    expect(detail.oldObject).toEqual(expect.objectContaining({ name: "Before" }));
    expect(detail.newObject).toEqual(expect.objectContaining({ name: "After" }));
    // The send_email recipient is masked (present), not dropped.
    const newDef = (detail.newObject as { definition: { nodes: { config: { to: string } }[] } }).definition;
    expect(newDef.nodes[0].config.to).toMatch(/^\[redacted:[0-9a-f]{12}]$/);
  });

  test("a recipient-only edit still surfaces as a change (masked, not collapsed)", async () => {
    const withRecipient = (to: string): WorkflowRowWithLastRun =>
      makeRow({
        status: "draft",
        definition: {
          ...definition,
          nodes: [{ ...definition.nodes[0], config: { ...definition.nodes[0].config, to } }],
        },
      });
    service.getWorkflowById.mockResolvedValue(withRecipient("old@example.com"));
    service.updateWorkflow.mockResolvedValue(withRecipient("new@example.com"));

    await handlers.patch({ req: patchRequest({ definition }), ctx: auditCtx(), params: { workflowId } });

    const detail = recordAudit.mock.calls[0][0];
    const readTo = (snapshot: unknown): string =>
      (snapshot as { definition: { nodes: { config: { to: string } }[] } }).definition.nodes[0].config.to;
    const oldTo = readTo(detail.oldObject);
    const newTo = readTo(detail.newObject);

    // Distinct value-stable markers → a recipient change still diffs, but no raw email leaks.
    expect(oldTo).not.toBe(newTo);
    expect(oldTo).not.toContain("@example.com");
    expect(newTo).not.toContain("@example.com");
  });

  test("is not called on a failed mutation (unknown workflow)", async () => {
    service.getWorkflowById.mockResolvedValue(null);

    await handlers.delete({ ctx: auditCtx(), params: { workflowId } });

    expect(recordAudit).not.toHaveBeenCalled();
  });

  test("a missing sink (no adapter wired) is a no-op, mutation still succeeds", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());

    const res = await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: makeCtx({ recordAudit: undefined }),
    });

    expect(res.status).toBe(201);
  });

  test("a throwing sink is swallowed: the already-successful mutation still returns success", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());
    const throwingSink = vi
      .fn<NonNullable<WorkflowApiContext["recordAudit"]>>()
      .mockRejectedValue(new Error("audit backend down"));

    const res = await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: auditCtx({ recordAudit: throwingSink }),
    });

    expect(res.status).toBe(201);
    expect(throwingSink).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.not.stringContaining("backend down") as string },
      "Failed to record workflow audit detail"
    );
  });
});

describe("recordAnalytics (analytics-sink port)", () => {
  const copyId = "cm9zr4t2b000208l8h2m1xyz9";
  const recordAnalytics = vi.fn<NonNullable<WorkflowApiContext["recordAnalytics"]>>();
  const analyticsCtx = (overrides: Partial<WorkflowApiContext> = {}): WorkflowApiContext =>
    makeCtx({ recordAnalytics, ...overrides });

  const postRequest = (body?: unknown): Request =>
    new Request("http://localhost/api/v3/workflows", {
      method: "POST",
      ...(body !== undefined
        ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
        : {}),
    });

  // The shape summary every detail carries for the shared test `definition` (one trigger, one email).
  const expectedShape = {
    definition: {
      triggerType: "response.completed",
      actionTypes: ["send_email"],
      actionCount: 1,
      nodeCount: 2,
    },
    options: {
      endingScope: "all",
      emailRecipientKind: "literal",
      attachResponseData: true,
      includeVariables: false,
      includeHiddenFields: false,
    },
  };

  test("create reports the new workflow with its shape and no previous status", async () => {
    service.createWorkflow.mockResolvedValue(makeRow({ status: "draft" }));

    await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: analyticsCtx(),
    });

    expect(recordAnalytics).toHaveBeenCalledTimes(1);
    const detail = recordAnalytics.mock.calls[0][0];
    expect(detail).toEqual(
      expect.objectContaining({
        operation: "created",
        workflowId,
        workspaceId,
        status: "draft",
        ...expectedShape,
      })
    );
    expect(detail.createdAt).toBeInstanceOf(Date);
    expect(detail.previousStatus).toBeUndefined();
  });

  test("duplicate reports the copy and names the source", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.duplicateWorkflow.mockResolvedValue(makeRow({ id: copyId, status: "draft" }));

    await handlers.duplicate({
      req: new Request("http://localhost/api/v3/workflows/x/duplicate", { method: "POST" }),
      ctx: analyticsCtx(),
      params: { workflowId },
    });

    expect(recordAnalytics.mock.calls[0][0]).toEqual(
      expect.objectContaining({ operation: "duplicated", workflowId: copyId, sourceWorkflowId: workflowId })
    );
  });

  test.each([
    ["enable", "draft", "enabled"],
    ["disable", "enabled", "disabled"],
    ["archive", "enabled", "archived"],
    ["unarchive", "archived", "draft"],
  ] as const)("%s reports the %s -> %s transition", async (handler, before, after) => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: before }));
    service.enableWorkflow.mockResolvedValue(makeRow({ status: after }));
    service.disableWorkflow.mockResolvedValue(makeRow({ status: after }));
    service.setStatus.mockResolvedValue(makeRow({ status: after }));

    await handlers[handler]({ ctx: analyticsCtx(), params: { workflowId } });

    expect(recordAnalytics).toHaveBeenCalledTimes(1);
    expect(recordAnalytics.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        operation: `${handler}d`,
        status: after,
        previousStatus: before,
        ...expectedShape,
      })
    );
  });

  test("delete reports the removed row's last status", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "archived" }));
    service.deleteWorkflow.mockResolvedValue(undefined);

    await handlers.delete({ ctx: analyticsCtx(), params: { workflowId } });

    expect(recordAnalytics.mock.calls[0][0]).toEqual(
      expect.objectContaining({ operation: "deleted", workflowId, status: "archived" })
    );
    expect(recordAnalytics.mock.calls[0][0].previousStatus).toBeUndefined();
  });

  test("the test operation reports whether the dry run passed", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    verifyTriggerSurvey.mockResolvedValue({ surveyExists: false, missingEndingCardIds: [] });

    await handlers.testWorkflow({ ctx: analyticsCtx(), params: { workflowId } });

    expect(recordAnalytics.mock.calls[0][0]).toEqual(
      expect.objectContaining({ operation: "tested", workflowId, testOk: false })
    );
  });

  test("patch is deliberately not reported (autosave would fire it every few seconds)", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    service.updateWorkflow.mockResolvedValue(makeRow({ name: "After" }));

    await handlers.patch({
      req: new Request("http://localhost/api/v3/workflows/x", {
        method: "PATCH",
        body: JSON.stringify({ name: "After" }),
        headers: { "Content-Type": "application/json" },
      }),
      ctx: analyticsCtx(),
      params: { workflowId },
    });

    expect(recordAnalytics).not.toHaveBeenCalled();
  });

  test("the detail never carries the definition itself, only its shape", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());

    await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: analyticsCtx(),
    });

    const serialized = JSON.stringify(recordAnalytics.mock.calls[0][0]);
    expect(serialized).not.toContain("@example.com");
    expect(serialized).not.toContain("Thanks");
    expect(serialized).not.toContain("nodes");
  });

  test("is not called on a failed mutation (denied authorization)", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    authorizeAllow.mockResolvedValue(deniedResponse());

    await handlers.enable({ ctx: analyticsCtx(), params: { workflowId } });

    expect(recordAnalytics).not.toHaveBeenCalled();
  });

  test("a throwing sink is swallowed: the already-successful mutation still returns success", async () => {
    service.createWorkflow.mockResolvedValue(makeRow());
    const throwingSink = vi
      .fn<NonNullable<WorkflowApiContext["recordAnalytics"]>>()
      .mockRejectedValue(new Error("analytics backend down"));

    const res = await handlers.create({
      req: postRequest({ workspaceId, name: "Notify team", definition }),
      ctx: analyticsCtx({ recordAnalytics: throwingSink }),
    });

    expect(res.status).toBe(201);
    expect(throwingSink).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.not.stringContaining("backend down") as string },
      "Failed to record workflow analytics detail"
    );
  });
});

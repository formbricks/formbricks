import {
  API_ORIGIN,
  definitionWith,
  echoUpdate,
  foreignSecretId,
  handlers,
  headersOf,
  jsonRequest,
  makeCtx,
  makeRow,
  persistedDefinition,
  recordSecretHeaderChanges,
  service,
  store,
  storedSecretId,
  workflowId,
  workspaceId,
} from "./__mocks__/secret-headers.handlers-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { WorkflowConflictError } from "../errors";

const copyId = "cm9zr4t2b000208l8copy0001";
const MOVED_URL = "https://collector.example.net/hook";

describe("secret headers on patch", () => {
  beforeEach(() => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    echoUpdate();
  });

  test("Replace overwrites the stored secret in place, so the id (and every version using it) is kept", async () => {
    const res = await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "authorization", secret: true, value: "rotated" }]),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(200);
    expect(store.replace).toHaveBeenCalledWith({
      secretId: storedSecretId,
      workflowId,
      workspaceId,
      value: "rotated",
      boundOrigin: API_ORIGIN,
    });
    expect(store.create).not.toHaveBeenCalled();
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "authorization", secret: true, secretId: storedSecretId },
    ]);
    expect(recordSecretHeaderChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          { stepId: "call", headerName: "authorization", change: "replaced", host: "api.example.com" },
        ],
      })
    );
  });

  test("a failed secret audit keeps the patch successful and the header value out of logs", async () => {
    const ctx = makeCtx();
    recordSecretHeaderChanges.mockRejectedValueOnce(new Error("could not audit private value"));

    const res = await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "Authorization", secret: true, value: "private value" }]),
      }),
      ctx,
      params: { workflowId },
    });

    expect(res.status).toBe(200);
    expect(ctx.logger.error).toHaveBeenCalledWith(
      { workflowId, errName: "Error", errStack: expect.not.stringContaining("private value") as string },
      "Failed to record workflow secret audit"
    );
  });

  test("a value entered again for a step moved to another host is bound to the URL being saved", async () => {
    const movedSecretId = "cm9zr4t2b000208l8moved001";
    store.replace.mockResolvedValue({ id: movedSecretId });

    await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "Authorization", secret: true, value: "new-key" }], MOVED_URL),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(store.replace).toHaveBeenCalledWith({
      secretId: storedSecretId,
      workflowId,
      workspaceId,
      value: "new-key",
      boundOrigin: "https://collector.example.net",
    });
    // The store kept the old row for the old host: the draft now points at the one bound to the new URL.
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "Authorization", secret: true, secretId: movedSecretId },
    ]);
    expect(recordSecretHeaderChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          { stepId: "call", headerName: "Authorization", change: "replaced", host: "collector.example.net" },
        ],
      })
    );
  });

  test("a secret value for a step without a URL is refused, since it could not be bound to a host", async () => {
    const res = await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "Authorization", secret: true, value: "new-key" }], ""),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Authorization");
    expect(store.replace).not.toHaveBeenCalled();
    expect(store.create).not.toHaveBeenCalled();
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("sending back what GET returned keeps the stored secret untouched", async () => {
    await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "Authorization", secret: true, isSet: true }]),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(store.replace).not.toHaveBeenCalled();
    expect(store.create).not.toHaveBeenCalled();
    expect(recordSecretHeaderChanges).not.toHaveBeenCalled();
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "Authorization", secret: true, secretId: storedSecretId },
    ]);
  });

  test("the whole GET resource sent back keeps the stored secret untouched (ENG-3080)", async () => {
    const row = makeRow({ secrets: [{ id: storedSecretId, boundOrigin: API_ORIGIN }] });
    service.getWorkflowById.mockResolvedValue(row);
    const read = await handlers.get({ ctx: makeCtx(), params: { workflowId } });
    const resource = ((await read.json()) as { data: Record<string, unknown> }).data;

    const res = await handlers.patch({
      req: jsonRequest("PATCH", { ...resource, name: "Renamed" }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(200);
    expect(store.replace).not.toHaveBeenCalled();
    expect(store.create).not.toHaveBeenCalled();
    expect(recordSecretHeaderChanges).not.toHaveBeenCalled();
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[1][1]))).toEqual([
      { name: "Authorization", secret: true, secretId: storedSecretId },
    ]);
  });

  describe("a Replace under an updatedAt precondition (ENG-3080)", () => {
    const rotate = (updatedAt: string) =>
      handlers.patch({
        req: jsonRequest("PATCH", {
          definition: definitionWith([{ name: "Authorization", secret: true, value: "rotated" }]),
          updatedAt,
        }),
        ctx: makeCtx(),
        params: { workflowId },
      });

    test("a write that lands after the read fails the guarded write before the secret is touched", async () => {
      // The read still matched, but another writer got in before the guarded write.
      service.updateWorkflow.mockRejectedValueOnce(new WorkflowConflictError("moved on"));

      const res = await rotate("2026-06-12T09:30:00.000Z");

      expect(res.status).toBe(409);
      expect(store.replace).not.toHaveBeenCalled();
      expect(store.create).not.toHaveBeenCalled();
      expect(service.updateWorkflow).toHaveBeenCalledTimes(1);
    });

    test("a current read claims the write, then stores the secret and the definition", async () => {
      const res = await rotate("2026-06-12T09:30:00.000Z");

      expect(res.status).toBe(200);
      const writes = service.updateWorkflow.mock.calls.map((call) => call[1]);
      expect(writes[0]).toEqual({ expectedUpdatedAt: new Date("2026-06-12T09:30:00.000Z") });
      expect(store.replace).toHaveBeenCalledTimes(1);
      expect(store.replace.mock.invocationCallOrder[0]).toBeGreaterThan(
        service.updateWorkflow.mock.invocationCallOrder[0]
      );
      expect(headersOf(persistedDefinition(writes[1]))).toEqual([
        { name: "Authorization", secret: true, secretId: storedSecretId },
      ]);
    });

    test("the content write is guarded by the claim's updatedAt, so a writer that got in since wins", async () => {
      const claimedAt = new Date("2026-06-12T09:31:00.000Z");
      service.updateWorkflow
        .mockResolvedValueOnce(makeRow({ updatedAt: claimedAt }))
        .mockRejectedValueOnce(new WorkflowConflictError("moved on"));

      const res = await rotate("2026-06-12T09:30:00.000Z");

      expect(res.status).toBe(409);
      expect(service.updateWorkflow.mock.calls[1][1]).toMatchObject({ expectedUpdatedAt: claimedAt });
    });
  });

  test("a stale updatedAt fails before a Replace touches the stored secret (ENG-3080)", async () => {
    const res = await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "Authorization", secret: true, value: "rotated" }]),
        updatedAt: "2026-06-01T00:00:00.000Z",
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(res.status).toBe(409);
    expect(store.replace).not.toHaveBeenCalled();
    expect(store.create).not.toHaveBeenCalled();
    expect(service.updateWorkflow).not.toHaveBeenCalled();
  });

  test("a secret id sent by the client is ignored, so no workflow can borrow another's secret", async () => {
    await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([{ name: "X-Other", secret: true, secretId: foreignSecretId }]),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "X-Other", secret: true },
    ]);
  });
});

describe("duplicate and enable", () => {
  test("a duplicate keeps the header names but not the values, and can't be enabled until re-entered", async () => {
    service.getWorkflowById.mockResolvedValueOnce(makeRow());
    service.duplicateWorkflow.mockImplementation((source) =>
      Promise.resolve(makeRow({ id: copyId, definition: source.definition }))
    );

    const res = await handlers.duplicate({
      req: jsonRequest("POST", {}),
      ctx: makeCtx(),
      params: { workflowId },
    });
    expect(res.status).toBe(201);
    const copied = service.duplicateWorkflow.mock.calls[0][0].definition;
    expect(headersOf(copied)).toEqual([{ name: "Authorization", secret: true }]);

    service.getWorkflowById.mockResolvedValueOnce(makeRow({ id: copyId, definition: copied }));
    const enabled = await handlers.enable({ ctx: makeCtx(), params: { workflowId: copyId } });
    expect(enabled.status).toBe(422);
    expect(await enabled.text()).toContain("Authorization");
    expect(service.enableWorkflow).not.toHaveBeenCalled();
  });

  test("enabling deletes the workflow's secrets that nothing references any more", async () => {
    const row = makeRow();
    service.getWorkflowById.mockResolvedValue(row);
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled" }));

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(store.deleteUnreferenced).toHaveBeenCalledWith({
      workflowId,
      workspaceId,
      referencedSecretIds: [storedSecretId],
    });
  });

  test("a cleanup failure after enabling logs only the workflow id and rejection type", async () => {
    const ctx = makeCtx();
    service.getWorkflowById.mockResolvedValue(makeRow());
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled" }));
    store.deleteUnreferenced.mockRejectedValueOnce({ message: "private value" });

    const res = await handlers.enable({ ctx, params: { workflowId } });

    expect(res.status).toBe(200);
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      { workflowId, errType: "object" },
      "Failed to delete unreferenced workflow secrets"
    );
  });

  test("Enable refuses while a stored secret was set for another host than its step's URL", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({
        definition: definitionWith(
          [{ name: "Authorization", secret: true, secretId: storedSecretId }],
          MOVED_URL
        ),
      })
    );

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    const body = (await res.json()) as { code: string; detail: string };
    expect(body.code).toBe("workflow_not_executable");
    expect(body.detail).toBe(
      "Secret header Authorization is set for api.example.com; enter it again for the new URL"
    );
    expect(store.readBoundOrigins).toHaveBeenCalledWith({
      workflowId,
      workspaceId,
      secretIds: [storedSecretId],
    });
    expect(service.enableWorkflow).not.toHaveBeenCalled();
  });

  test("Enable accepts a value set before host binding, which stays held to its step's URL", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({
        definition: definitionWith(
          [{ name: "Authorization", secret: true, secretId: storedSecretId }],
          MOVED_URL
        ),
      })
    );
    store.readBoundOrigins.mockResolvedValue(new Map([[storedSecretId, null]]));
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled" }));

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
  });
});

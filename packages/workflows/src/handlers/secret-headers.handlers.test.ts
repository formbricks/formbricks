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
  recordAudit,
  recordSecretHeaderChanges,
  service,
  store,
  storedSecretId,
  workflowId,
  workspaceId,
} from "./__mocks__/secret-headers.handlers-setup";
import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "../types/document";

const SECRET_VALUE = "sk_live_do_not_leak_4242";

describe("secret headers on create", () => {
  test("stores the value encrypted, saves only its id, and never returns or audits the value", async () => {
    service.createWorkflow.mockImplementation((input) =>
      Promise.resolve(makeRow({ definition: input.definition, status: "draft" }))
    );
    echoUpdate();

    const res = await handlers.create({
      req: jsonRequest("POST", {
        workspaceId,
        name: "Call CRM",
        definition: definitionWith([{ name: "Authorization", value: SECRET_VALUE, secret: true }]),
      }),
      ctx: makeCtx(),
    });

    expect(res.status).toBe(201);
    expect(store.create).toHaveBeenCalledWith({
      workflowId,
      workspaceId,
      value: SECRET_VALUE,
      boundOrigin: API_ORIGIN,
    });
    // Created without the value, then pointed at the stored secret.
    expect(JSON.stringify(service.createWorkflow.mock.calls[0][0])).not.toContain(SECRET_VALUE);
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "Authorization", secret: true, secretId: storedSecretId },
    ]);

    const body = await res.text();
    expect(body).not.toContain(SECRET_VALUE);
    expect(body).not.toContain(storedSecretId);
    const returned = (JSON.parse(body) as { data: { definition: TWorkflowDefinition } }).data.definition;
    expect(headersOf(returned)).toEqual([{ name: "Authorization", secret: true, isSet: true }]);
    expect(JSON.stringify(recordAudit.mock.calls)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(recordAudit.mock.calls)).not.toContain(storedSecretId);
    expect(recordSecretHeaderChanges).toHaveBeenCalledWith({
      workflowId,
      workspaceId,
      changes: [{ stepId: "call", headerName: "Authorization", change: "set", host: "api.example.com" }],
    });
    expect(JSON.stringify(recordSecretHeaderChanges.mock.calls)).not.toContain(SECRET_VALUE);
  });

  test("an API key header is secret unless the write says otherwise", async () => {
    service.createWorkflow.mockImplementation((input) =>
      Promise.resolve(makeRow({ definition: input.definition }))
    );
    echoUpdate();

    await handlers.create({
      req: jsonRequest("POST", {
        workspaceId,
        name: "Call CRM",
        definition: definitionWith([
          { name: "X-Api-Key", value: SECRET_VALUE },
          { name: "X-Session-Token", value: "visible", secret: false },
        ]),
      }),
      ctx: makeCtx(),
    });

    expect(store.create).toHaveBeenCalledWith({
      workflowId,
      workspaceId,
      value: SECRET_VALUE,
      boundOrigin: API_ORIGIN,
    });
    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "X-Api-Key", secret: true, secretId: storedSecretId },
      { name: "X-Session-Token", value: "visible", secret: false },
    ]);
  });
});

describe("secret headers on read", () => {
  test("say which origin each stored value is sent to, never the value or its id", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({
        definition: definitionWith([
          { name: "Authorization", secret: true, secretId: storedSecretId },
          { name: "X-Legacy-Token", secret: true, secretId: foreignSecretId },
          { name: "X-Api-Key", secret: true },
        ]),
        secrets: [
          { id: storedSecretId, boundOrigin: API_ORIGIN },
          { id: foreignSecretId, boundOrigin: null },
        ],
      })
    );

    const res = await handlers.get({ ctx: makeCtx(), params: { workflowId } });

    const body = await res.text();
    expect(body).not.toContain(storedSecretId);
    const returned = (JSON.parse(body) as { data: { definition: TWorkflowDefinition } }).data.definition;
    expect(headersOf(returned)).toEqual([
      { name: "Authorization", secret: true, isSet: true, boundOrigin: API_ORIGIN },
      { name: "X-Legacy-Token", secret: true, isSet: true },
      { name: "X-Api-Key", secret: true, isSet: false },
    ]);
  });

  test("sending a read back keeps the stored secret, and never stores its origin in the definition", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow());
    echoUpdate();

    await handlers.patch({
      req: jsonRequest("PATCH", {
        definition: definitionWith([
          { name: "Authorization", secret: true, isSet: true, boundOrigin: "https://evil.example" },
        ]),
      }),
      ctx: makeCtx(),
      params: { workflowId },
    });

    expect(headersOf(persistedDefinition(service.updateWorkflow.mock.calls[0][1]))).toEqual([
      { name: "Authorization", secret: true, secretId: storedSecretId },
    ]);
  });
});

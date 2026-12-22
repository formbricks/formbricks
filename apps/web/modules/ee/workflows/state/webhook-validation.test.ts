import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { deriveWorkflowValidation } from "./editor";

describe("Webhook workflow readiness", () => {
  const webhookWithHttp = (config: Record<string, unknown>) =>
    ({
      schemaVersion: 1,
      trigger: { id: "t", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "POST",
            url: "https://api.example.com",
            queryParameters: [],
            headers: [],
            body: null,
            responseMode: "wait",
            continueOnError: false,
            ...config,
          },
        },
      ],
      edges: [{ id: "e", source: "t", target: "call" }],
      entryNodeId: "t",
    }) as unknown as TWorkflowDefinition;

  test("a Webhook draft waits for the expected payload check without reporting a missing payload", () => {
    const pending = deriveWorkflowValidation({
      workflowName: "Order notification",
      definition: webhookWithHttp({}),
      hasBoundTriggerSurvey: false,
    });
    expect(pending.problems).toEqual([]);
    expect(pending.validity.isReady).toBe(false);
  });

  test("a Webhook draft needs its expected payload before it can be enabled", () => {
    const draft = {
      workflowName: "Order notification",
      definition: webhookWithHttp({}),
      hasBoundTriggerSurvey: false,
    };

    const missing = deriveWorkflowValidation({ ...draft, hasExpectedPayload: false });
    expect(missing.problems).toEqual([
      { code: "trigger_expected_payload_missing", field: "trigger.expectedPayload" },
    ]);
    expect(missing.validity.isReady).toBe(false);

    const configured = deriveWorkflowValidation({ ...draft, hasExpectedPayload: true });
    expect(configured.problems).toEqual([]);
    expect(configured.validity.isReady).toBe(true);
  });

  test("a stored secret header, read back without its id, is no problem", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "n",
      definition: webhookWithHttp({ headers: [{ name: "Authorization", secret: true, isSet: true }] }),
      hasBoundTriggerSurvey: true,
    });
    expect(problems).toEqual([]);
  });

  test("an unfinished HTTP request is its own problem, not the email step's", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "n",
      definition: webhookWithHttp({ url: "" }),
      hasBoundTriggerSurvey: true,
    });
    expect(problems).toEqual([{ code: "step_needs_setup", field: "nodes.0.config" }]);
  });
});

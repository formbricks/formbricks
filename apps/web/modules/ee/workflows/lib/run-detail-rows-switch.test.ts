import { expect, test } from "vitest";
import { toRunDetailRows } from "./run-detail-rows";

test("keeps the recorded Switch default outcome without the definition", () => {
  const timestamp = "2026-11-12T09:31:12.000Z";
  const [, row] = toRunDetailRows(
    {
      id: "run",
      workflowId: "workflow",
      workspaceId: "ws",
      workflowVersionId: null,
      workflowVersionNumber: null,
      status: "completed",
      isDryRun: true,
      triggerType: "webhook",
      triggerPayload: { type: "webhook", workspaceId: "ws", payload: {}, triggeredAt: timestamp },
      surveyId: null,
      responseId: null,
      error: null,
      attempt: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
      finishedAt: timestamp,
      queuedReason: null,
      scheduledAt: null,
      skip: null,
      data: { steps: [] },
      logs: [],
      idempotencyKey: null,
      nextAttemptAt: null,
      lastErrorAt: null,
      callerIp: null,
      contentDeletedAt: null,
      contentRetentionDays: null,
      steps: [
        {
          stepId: "route",
          stepType: "switch",
          status: "succeeded",
          error: null,
          startedAt: timestamp,
          finishedAt: timestamp,
          outcomeUnknown: false,
          detail: { kind: "switch", branch: "default", cases: [{ id: "gold", matched: false }] },
        },
      ],
    },
    null
  );

  expect(row).toMatchObject({
    kind: "switch",
    taken: { isDefault: true },
    cases: [{ id: "gold", matched: false, name: null, number: null }],
  });
});

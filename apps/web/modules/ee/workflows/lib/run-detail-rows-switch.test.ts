import { t } from "./__mocks__/definition-to-flow-fixtures";
import { expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { toRunDetailRows } from "./run-detail-rows";

const getSwitchRow = (branch: string, matched: boolean, definition: TWorkflowDefinition | null) => {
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
          detail: { kind: "switch", branch, cases: [{ id: "gold", matched }] },
        },
      ],
    },
    definition,
    t
  );
  return row;
};

const unavailableCase = { name: null, number: null, definitionUnavailable: true };

test.each([
  { branch: "default", matched: false, taken: { isDefault: true } },
  { branch: "gold", matched: true, taken: { isDefault: false, ...unavailableCase } },
])("keeps the Switch branch $branch without the definition", ({ branch, matched, taken }) => {
  expect(getSwitchRow(branch, matched, null)).toMatchObject({
    kind: "switch",
    taken,
    cases: [{ id: "gold", matched, ...unavailableCase }],
  });
});

test("only a loaded Switch can identify a removed case", () => {
  const row = getSwitchRow("gold", true, {
    schemaVersion: 1,
    entryNodeId: "trigger",
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: [
      {
        id: "route",
        type: "switch",
        config: {
          left: { path: "payload.tier" },
          cases: [
            { id: "silver", name: "Silver", operator: "equals", right: "silver" },
            { id: "bronze", name: "Bronze", operator: "equals", right: "bronze" },
          ],
        },
      },
    ],
    edges: [{ id: "start", source: "trigger", target: "route" }],
  });

  expect(row.kind).toBe("switch");
  if (row.kind !== "switch") return;
  expect(row.taken).toEqual({ isDefault: false, name: null, number: null });
  expect(row.cases).toEqual([{ id: "gold", matched: true, name: null, number: null }]);
});

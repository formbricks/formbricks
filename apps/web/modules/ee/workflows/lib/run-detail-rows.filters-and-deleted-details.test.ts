import { t } from "./__mocks__/definition-to-flow-fixtures";
import { buildRun, definition, step } from "./__mocks__/run-detail-rows-fixtures";
import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { getRunContentDeletedDays, toRunDetailRows } from "./run-detail-rows";

describe("a Filter in run detail (ADR 0056)", () => {
  // trigger → gate (Filter) → after
  const filtered = {
    schemaVersion: 1,
    entryNodeId: "trigger",
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: [
      {
        id: "gate",
        type: "filter",
        label: "Gold customers only",
        config: {
          condition: {
            id: "group",
            connector: "and",
            conditions: [{ id: "c1", left: { path: "payload.tier" }, operator: "equals", right: "gold" }],
          },
        },
      },
      { id: "after", type: "action", actionType: "send_email", config: {} },
    ],
    edges: [
      { id: "e0", source: "trigger", target: "gate" },
      { id: "e1", source: "gate", target: "after" },
    ],
  } as unknown as TWorkflowDefinition;

  test("says the run ended at the Filter and marks the steps after it not taken, on no branch", () => {
    const [, gate, after] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "gate",
            stepType: "filter",
            detail: { kind: "filter", passed: false, conditions: [{ id: "c1", matched: false }] },
          }),
          step({ stepId: "after", status: "not_taken" }),
        ],
      }),
      filtered,
      t
    );

    expect(gate).toMatchObject({
      kind: "filter",
      label: "Gold customers only",
      passed: false,
      conditions: [{ id: "c1", matched: false, condition: { left: { path: "payload.tier" } } }],
    });
    expect(after).toMatchObject({ kind: "not_taken", branch: null, switchBranch: null });
  });
});

describe("a run whose details were deleted", () => {
  const deleted = buildRun({
    triggerPayload: {
      type: "webhook",
      workspaceId: "ws",
      payload: {},
      triggeredAt: "2026-08-01T09:31:12.000Z",
    },
    steps: [step({ stepId: "email", status: "failed" })],
    contentDeletedAt: "2026-11-01T09:31:12.000Z",
    contentRetentionDays: 90,
  });

  test("shows only the trigger, without a payload, instead of its steps", () => {
    expect(toRunDetailRows(deleted, definition, t)).toEqual([
      { kind: "trigger", position: 1, stepId: null, triggerType: "webhook", payload: null, schedule: null },
    ]);
  });

  test("says after how many days the details were deleted", () => {
    expect(getRunContentDeletedDays(deleted)).toBe(90);
  });

  test("a run whose details are kept has no deletion notice", () => {
    expect(
      getRunContentDeletedDays(buildRun({ contentDeletedAt: null, contentRetentionDays: null }))
    ).toBeNull();
  });
});

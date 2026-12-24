import { t } from "./__mocks__/definition-to-flow-fixtures";
import { buildRun, definition, step } from "./__mocks__/run-detail-rows-fixtures";
import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition, TWorkflowRunResource } from "@formbricks/workflows";
import { type TRunDetailRow, toRunDetailRows } from "./run-detail-rows";

const badgeOf = (row: TRunDetailRow) => (row.kind === "trigger" ? null : row.badge);

describe("toRunDetailRows for a Schedule run", () => {
  const schedulePayload = {
    type: "schedule",
    workspaceId: "ws",
    scheduledAt: "2026-12-07T09:00:00+01:00",
    date: "2026-12-07",
    timeZone: "Europe/Berlin",
    triggeredAt: "2026-12-07T08:00:20.000Z",
  } as const;

  test("the trigger row carries the scheduled time and date the steps read", () => {
    const [trigger] = toRunDetailRows(
      buildRun({ triggerType: "schedule", triggerPayload: schedulePayload }),
      definition,
      t
    );
    expect(trigger).toMatchObject({
      kind: "trigger",
      payload: null,
      schedule: { scheduledAt: "2026-12-07T09:00:00+01:00", date: "2026-12-07", timeZone: "Europe/Berlin" },
    });
  });

  test("a skipped firing has no rows: no trigger fired a run and no step ran", () => {
    expect(
      toRunDetailRows(
        buildRun({
          status: "skipped",
          triggerType: "schedule",
          triggerPayload: {
            ...schedulePayload,
            skip: {
              reason: "previous_run_unfinished",
              count: 1,
              firstScheduledAt: schedulePayload.scheduledAt,
              lastScheduledAt: schedulePayload.scheduledAt,
            },
          },
        }),
        definition,
        t
      )
    ).toEqual([]);
  });
});

describe("toRunDetailRows", () => {
  test("starts with the trigger and its payload, then the steps in order, numbered from 2", () => {
    const rows = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "branch",
            stepType: "if_else",
            startedAt: "2026-11-12T09:31:12.000Z",
            finishedAt: "2026-11-12T09:31:12.002Z",
          }),
          step({
            stepId: "email",
            detail: { kind: "send_email", recipient: null, subject: null, brandKit: null },
          }),
        ],
      }),
      definition,
      t
    );

    expect(rows.map((row) => [row.position, row.kind, row.stepId])).toEqual([
      [1, "trigger", null],
      [2, "if_else", "branch"],
      [3, "send_email", "email"],
    ]);
    expect(rows[0]).toMatchObject({ triggerType: "webhook", payload: { channel: "call" } });
    expect(rows[1]).toMatchObject({ label: "Enterprise customer?", duration: "2ms" });
    expect(rows[2]).toMatchObject({ label: null, duration: null });
  });

  test("an If/else lists each condition with its text and whether it matched, and the branch taken", () => {
    const [, ifElse] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "branch",
            stepType: "if_else",
            detail: {
              kind: "if_else",
              branch: "else",
              conditions: [
                { id: "c1", matched: true },
                { id: "c2", matched: false },
              ],
            },
          }),
        ],
      }),
      definition,
      t
    );

    expect(ifElse).toMatchObject({
      kind: "if_else",
      branch: "else",
      conditions: [
        {
          id: "c1",
          matched: true,
          condition: { left: { path: "payload.channel" }, operator: "equals", right: "call" },
        },
        {
          id: "c2",
          matched: false,
          condition: { left: { path: "payload.resolved" }, operator: "equals", right: false },
        },
      ],
    });
  });

  test("a condition the definition no longer has keeps its result without a text", () => {
    const [, ifElse] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "branch",
            stepType: "if_else",
            detail: { kind: "if_else", branch: "then", conditions: [{ id: "gone", matched: true }] },
          }),
        ],
      }),
      null,
      t
    );

    expect(ifElse).toMatchObject({ conditions: [{ id: "gone", matched: true, condition: null }] });
  });

  test("a step on the branch not taken says which branch it is on, also below that branch's first step", () => {
    const rows = toRunDetailRows(
      buildRun({
        steps: [
          step({ stepId: "email" }),
          step({ stepId: "http", stepType: "http_request", status: "not_taken" }),
          step({ stepId: "after-http", status: "not_taken" }),
        ],
      }),
      definition,
      t
    );

    expect(
      rows.slice(2).map((row) => [row.kind, badgeOf(row), row.kind === "not_taken" && row.branch])
    ).toEqual([
      ["not_taken", "not_taken", "else"],
      ["not_taken", "not_taken", "else"],
    ]);
    expect(rows[2]).toMatchObject({ stepType: "http_request", label: "Data layer" });
  });

  test("without the definition a step not taken has no branch", () => {
    const [, notTaken] = toRunDetailRows(
      buildRun({ steps: [step({ stepId: "http", status: "not_taken" })] }),
      null,
      t
    );
    expect(notTaken).toMatchObject({ kind: "not_taken", branch: null, label: null });
  });

  test("a Switch lists the cases it tried by name, then the case it took; steps elsewhere say their branch", () => {
    const routing = {
      ...definition,
      nodes: [
        {
          id: "route",
          type: "switch",
          config: {
            left: { path: "payload.tier" },
            cases: [
              { id: "gold", name: "Gold", operator: "equals", right: "gold" },
              { id: "silver", name: " ", operator: "equals", right: "silver" },
            ],
          },
        },
        { id: "gold-email", type: "action", actionType: "send_email", config: {} },
        { id: "default-email", type: "action", actionType: "send_email", config: {} },
      ],
      edges: [
        { id: "e0", source: "trigger", target: "route" },
        { id: "e1", source: "route", sourceHandle: "gold", target: "gold-email" },
        { id: "e2", source: "route", sourceHandle: "default", target: "default-email" },
      ],
    } as unknown as TWorkflowDefinition;
    const ranSwitch = (branch: string, cases: { id: string; matched: boolean }[]) =>
      step({ stepId: "route", stepType: "switch", detail: { kind: "switch", branch, cases } });

    const [, silver, , onDefault] = toRunDetailRows(
      buildRun({
        steps: [
          ranSwitch("silver", [
            { id: "gold", matched: false },
            { id: "silver", matched: true },
          ]),
          step({ stepId: "gold-email", status: "not_taken" }),
          step({ stepId: "default-email", status: "not_taken" }),
        ],
      }),
      routing,
      t
    );
    expect(silver).toMatchObject({
      kind: "switch",
      taken: { isDefault: false, name: null, number: 2 },
      cases: [
        { id: "gold", matched: false, name: "Gold", number: 1 },
        // A case without a name reads by its number.
        { id: "silver", matched: true, name: null, number: 2 },
      ],
    });
    expect(onDefault).toMatchObject({ kind: "not_taken", branch: null, switchBranch: { isDefault: true } });

    const [, byDefault, onGold] = toRunDetailRows(
      buildRun({
        steps: [
          ranSwitch("default", [{ id: "gold", matched: false }]),
          step({ stepId: "gold-email", status: "not_taken" }),
        ],
      }),
      routing,
      t
    );
    expect(byDefault).toMatchObject({ kind: "switch", taken: { isDefault: true } });
    expect(onGold).toMatchObject({ switchBranch: { isDefault: false, name: "Gold", number: 1 } });
  });

  test("a sent email shows its recipient, subject and the kit it went out in (ENG-7915)", () => {
    const [, email] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "email",
            detail: {
              kind: "send_email",
              recipient: "lena@example.com",
              subject: "How was your call?",
              brandKit: { id: "clkitretail0000000000001", name: "Retail Banking" },
            },
          }),
        ],
      }),
      definition,
      t
    );

    expect(email).toMatchObject({
      kind: "send_email",
      badge: "succeeded",
      recipient: "lena@example.com",
      subject: "How was your call?",
      brandKitName: "Retail Banking",
    });
  });

  test("an email recorded before kits were kept names no kit", () => {
    const [, email] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "email",
            detail: { kind: "send_email", recipient: "lena@example.com", subject: "Hi", brandKit: null },
          }),
        ],
      }),
      definition,
      t
    );

    expect(email).toMatchObject({ kind: "send_email", brandKitName: null });
  });

  test("in a Test run, a succeeded email reads 'would send', an HTTP request 'would call'; a failed one stays failed", () => {
    const rows = toRunDetailRows(
      buildRun({
        isDryRun: true,
        steps: [
          step({ stepId: "email" }),
          step({ stepId: "http", stepType: "http_request" }),
          step({ stepId: "after-http", status: "failed", error: "No recipient" }),
        ],
      }),
      definition,
      t
    );

    expect(rows.slice(1).map((row) => badgeOf(row))).toEqual(["would_send", "would_call", "failed"]);
    expect(rows[3]).toMatchObject({ error: "No recipient" });
  });

  test("a Create invite step shows what it filled in and its link as kept, masked; a Test run's reads 'would create'", () => {
    const detail = {
      kind: "create_invite" as const,
      surveyId: "srv_1",
      inviteId: "inv_1",
      created: false,
      contactId: null,
      externalReference: "apt_58213",
      expiresAt: null,
      link: "https://surveys.example.com/i/••••••?lang=de",
      embeddedData: { branch: "Munich Central" },
    };
    const [, invite] = toRunDetailRows(
      buildRun({ steps: [step({ stepId: "invite", stepType: "create_invite", detail })] }),
      definition,
      t
    );
    expect(invite).toMatchObject({
      kind: "create_invite",
      badge: "succeeded",
      inviteId: "inv_1",
      created: false,
      link: "https://surveys.example.com/i/••••••?lang=de",
      embeddedData: [["branch", "Munich Central"]],
    });

    const [, testRun] = toRunDetailRows(
      buildRun({ isDryRun: true, steps: [step({ stepId: "invite", stepType: "create_invite", detail })] }),
      definition,
      t
    );
    expect(badgeOf(testRun)).toBe("would_create");
  });

  test("an HTTP request shows the request as sent, secret header values as recorded, and the response", () => {
    const [, http] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "http",
            stepType: "http_request",
            detail: {
              kind: "http_request",
              mode: "wait",
              request: {
                method: "POST",
                url: "https://dl.example/interactions",
                headers: [
                  { name: "Authorization", value: "••••••" },
                  { name: "Content-Type", value: "application/json" },
                ],
                body: '{"customer_id":"C-1"}',
              },
              response: { status: 201, contentType: "application/json", body: { id: "int_1" } },
              delivery: null,
              testSample: null,
              attempts: 1,
              error: null,
            },
          }),
        ],
      }),
      definition,
      t
    );

    expect(http).toMatchObject({
      kind: "http_request",
      badge: "succeeded",
      requestText:
        'POST https://dl.example/interactions\nAuthorization: ••••••\nContent-Type: application/json\n\n{"customer_id":"C-1"}',
      requestBodyTruncated: false,
      response: { status: 201, bodyText: '{\n  "id": "int_1"\n}', bodyTruncated: false },
    });
  });

  test("a text response body is shown as is", () => {
    const [, http] = toRunDetailRows(
      buildRun({
        steps: [
          step({
            stepId: "http",
            stepType: "http_request",
            detail: {
              kind: "http_request",
              mode: "wait",
              request: { method: "GET", url: "https://x.example", headers: [] },
              response: { status: 500, contentType: "text/plain", body: "oops", bodyTruncated: true },
              delivery: null,
              testSample: null,
              attempts: 3,
              error: "Server error",
            },
          }),
        ],
      }),
      definition,
      t
    );

    expect(http).toMatchObject({
      requestText: "GET https://x.example",
      response: { status: 500, bodyText: "oops", bodyTruncated: true },
      httpError: "Server error",
    });
  });

  test("a Don't wait request shows its delivery: sending, sent or failed", () => {
    const dontWait = (delivery: "sending" | "sent" | "failed") =>
      step({
        stepId: "http",
        stepType: "http_request",
        detail: {
          kind: "http_request",
          mode: "dont_wait",
          request: null,
          response: null,
          delivery,
          testSample: null,
          attempts: null,
          error: null,
        },
      });

    const badges = (["sending", "sent", "failed"] as const).map((delivery) =>
      badgeOf(toRunDetailRows(buildRun({ steps: [dontWait(delivery)] }), definition, t)[1])
    );

    expect(badges).toEqual(["sending", "sent", "delivery_failed"]);
  });

  test("a Test run's HTTP request says whether a Test request response stood in for the answer", () => {
    const [, http] = toRunDetailRows(
      buildRun({
        isDryRun: true,
        steps: [
          step({
            stepId: "http",
            stepType: "http_request",
            detail: {
              kind: "http_request",
              mode: "wait",
              request: { method: "GET", url: "https://x.example", headers: [] },
              response: null,
              delivery: null,
              testSample: "missing",
              attempts: null,
              error: null,
            },
          }),
        ],
      }),
      definition,
      t
    );

    expect(http).toMatchObject({ badge: "would_call", testSample: "missing", response: null });
  });

  test("a response-completed run starts with the response it came from", () => {
    const [trigger] = toRunDetailRows(
      buildRun({
        triggerType: "response.completed",
        triggerPayload: {
          type: "response.completed",
          workspaceId: "ws",
          surveyId: "s1",
          responseId: "r1",
          triggeredAt: "2026-11-12T09:31:12.000Z",
        } as TWorkflowRunResource["triggerPayload"],
      }),
      null,
      t
    );

    expect(trigger).toMatchObject({ kind: "trigger", triggerType: "response.completed", payload: null });
  });

  test("a step that was in progress when the run was interrupted reads 'Outcome unknown' with what may have happened", () => {
    const message =
      "This step was in progress when the run was interrupted. The email may or may not have been sent, and the step is never run again.";
    const rows = toRunDetailRows(
      buildRun({
        steps: [
          step({ stepId: "email", status: "skipped", outcomeUnknown: true, error: message }),
          step({ stepId: "http", stepType: "http_request", status: "skipped" }),
        ],
      }),
      definition,
      t
    );

    expect(rows.slice(1).map((row) => badgeOf(row))).toEqual(["outcome_unknown", "skipped"]);
    expect(rows[1]).toMatchObject({ error: message });
  });

  test("a step type without a detail is shown with its status only", () => {
    const [, other] = toRunDetailRows(
      buildRun({ steps: [step({ stepId: "x", stepType: "future_step", status: "skipped" })] }),
      null,
      t
    );
    expect(other).toMatchObject({ kind: "other", stepType: "future_step", badge: "skipped" });
  });
});

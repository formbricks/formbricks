import { SAMPLE_PAYLOAD, emailNode, webhookTrigger } from "./__mocks__/variable-picker-fixtures";
import { describe, expect, test } from "vitest";
import {
  type TWorkflowDefinition,
  type TWorkflowTriggerNode,
  detectWebhookVariables,
} from "@formbricks/workflows";
import {
  type TWorkflowStepVariableProviders,
  type TWorkflowVariableGroup,
  WORKFLOW_STEP_VARIABLE_PROVIDERS,
  buildWorkflowVariableGroups,
  filterWorkflowVariableGroups,
  getHighlightedWorkflowVariable,
  getSendEmailBodyRecall,
  getStepOutputOptionsFromSample,
  getTriggerOwnVariableGroups,
  getWorkflowVariableRecallItems,
  withWorkflowVariableItems,
} from "./variable-picker";

const webhookDefinition = (): TWorkflowDefinition => ({
  schemaVersion: 1,
  trigger: webhookTrigger,
  nodes: [emailNode("email")],
  edges: [{ id: "e1", source: "trigger", target: "email" }],
  entryNodeId: "trigger",
});

describe("buildWorkflowVariableGroups on a Schedule workflow", () => {
  const scheduleDefinition = (): TWorkflowDefinition => ({
    ...webhookDefinition(),
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "schedule",
      config: { timeZone: "Europe/Berlin", schedule: { type: "every_hour", minute: 0 } },
    },
  });

  test("offers one Schedule trigger group with the scheduled time and date, and no payload or response", () => {
    const groups = buildWorkflowVariableGroups({
      definition: scheduleDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
      t: ((key: string) => key) as never,
    });

    expect(groups).toEqual([
      {
        kind: "schedule",
        options: [
          {
            path: "schedule.scheduledAt",
            label: "workspace.workflows.run_scheduled_time",
            typeHint: "text",
            isPickable: true,
            example: "2026-12-07T09:00:00+01:00",
          },
          {
            path: "schedule.date",
            label: "workspace.workflows.run_scheduled_date",
            typeHint: "text",
            isPickable: true,
            example: "2026-12-07",
          },
        ],
      },
    ]);
  });

  test("its group is the trigger's own, which a fixed email's invite link parameters may use", () => {
    const groups = buildWorkflowVariableGroups({
      definition: scheduleDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
    });
    expect(getTriggerOwnVariableGroups(groups).map((group) => group.kind)).toEqual(["schedule"]);
  });
});

describe("buildWorkflowVariableGroups", () => {
  test("a Webhook workflow offers the Sample payload's scalars under Payload, with type hints", () => {
    const groups = buildWorkflowVariableGroups({
      definition: webhookDefinition(),
      nodeId: "email",
      sampleVariables: detectWebhookVariables(SAMPLE_PAYLOAD),
      survey: null,
    });

    expect(groups).toEqual([
      {
        kind: "payload",
        hasSample: true,
        truncated: false,
        options: [
          { path: "payload.event", label: "event", typeHint: "text", isPickable: true },
          { path: "payload.customer.id", label: "customer.id", typeHint: "text", isPickable: true },
          { path: "payload.customer.tier", label: "customer.tier", typeHint: "text", isPickable: true },
          { path: "payload.handle_time_sec", label: "handle_time_sec", typeHint: "number", isPickable: true },
          { path: "payload.resolved", label: "resolved", typeHint: "boolean", isPickable: true },
          { path: "payload.agent", label: "agent", typeHint: "empty", isPickable: true },
          { path: "payload.tags", label: "tags", typeHint: "list", isPickable: false },
        ],
      },
    ]);
  });

  // An If/else whose Then branch emails and Else branch runs another email; `late` comes after `then`.
  const branchedDefinition = (): TWorkflowDefinition => ({
    schemaVersion: 1,
    trigger: webhookTrigger,
    nodes: [
      emailNode("first", "Notify team"),
      {
        id: "decide",
        type: "if_else",
        config: {
          condition: {
            id: "group",
            connector: "and",
            conditions: [
              {
                id: "c1",
                left: { path: "payload.resolved" },
                operator: "isSet",
              },
            ],
          },
        },
      },
      emailNode("then"),
      emailNode("else"),
      emailNode("late"),
    ],
    edges: [
      { id: "e1", source: "trigger", target: "first" },
      { id: "e2", source: "first", target: "decide" },
      { id: "e3", source: "decide", target: "then", sourceHandle: "then" },
      { id: "e4", source: "decide", target: "else", sourceHandle: "else" },
      { id: "e5", source: "then", target: "late" },
    ],
    entryNodeId: "trigger",
  });

  // Stands in for an action whose output later steps can read (ENG-7179 HTTP request).
  const providersWithEmailOutput: TWorkflowStepVariableProviders = {
    ...WORKFLOW_STEP_VARIABLE_PROVIDERS,
    send_email: {
      ...WORKFLOW_STEP_VARIABLE_PROVIDERS.send_email,
      getVariables: (node) => [
        { path: `steps.${node.id}.messageId`, label: "messageId", typeHint: "text", isPickable: true },
      ],
    },
  };

  test("lists one Steps group per earlier step on the way here, nearest the trigger first", () => {
    const groups = buildWorkflowVariableGroups({
      definition: branchedDefinition(),
      nodeId: "late",
      sampleVariables: null,
      survey: null,
      stepProviders: providersWithEmailOutput,
    });

    expect(groups.filter((group) => group.kind === "step")).toEqual([
      {
        kind: "step",
        stepId: "first",
        stepType: "send_email",
        stepLabel: "Notify team",
        options: [
          {
            path: "steps.first.messageId",
            label: "messageId",
            chipLabel: "messageId · Notify team",
            typeHint: "text",
            isPickable: true,
          },
        ],
      },
      {
        kind: "step",
        stepId: "then",
        stepType: "send_email",
        stepLabel: null,
        options: [{ path: "steps.then.messageId", label: "messageId", typeHint: "text", isPickable: true }],
      },
    ]);
  });

  test("leaves out the step itself, the other branch and steps without Variables", () => {
    const groups = buildWorkflowVariableGroups({
      definition: branchedDefinition(),
      nodeId: "else",
      sampleVariables: null,
      survey: null,
      stepProviders: providersWithEmailOutput,
    });

    // `decide` (If/else) has no output Variables; `then` is on the other branch.
    expect(groups.flatMap((group) => (group.kind === "step" ? [group.stepId] : []))).toEqual(["first"]);
  });

  test("today's step types (Send email, If/else) offer no Variables to later steps", () => {
    const groups = buildWorkflowVariableGroups({
      definition: branchedDefinition(),
      nodeId: "late",
      sampleVariables: null,
      survey: null,
    });

    expect(groups.some((group) => group.kind === "step")).toBe(false);
  });

  test("a payload without a sample yet still shows the Payload group, empty, so the picker can ask for one", () => {
    const groups = buildWorkflowVariableGroups({
      definition: webhookDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
    });

    expect(groups).toEqual([{ kind: "payload", hasSample: false, truncated: false, options: [] }]);
  });
});

describe("an HTTP request's Variables", () => {
  const httpNode = (responseMode: "wait" | "dont_wait") => ({
    id: "lookup",
    type: "action" as const,
    actionType: "http_request" as const,
    label: "Get customer tier",
    config: {
      method: "GET" as const,
      url: "https://crm.example.com/customers",
      queryParameters: [],
      headers: [],
      responseMode,
      continueOnError: false,
    },
  });

  const definitionWith = (responseMode: "wait" | "dont_wait"): TWorkflowDefinition => ({
    schemaVersion: 1,
    trigger: webhookTrigger,
    nodes: [httpNode(responseMode), emailNode("email")],
    edges: [
      { id: "e1", source: "trigger", target: "lookup" },
      { id: "e2", source: "lookup", target: "email" },
    ],
    entryNodeId: "trigger",
  });

  const testResponse = { status: 200, contentType: "application/json", body: { tier: "gold" } };

  test("in Wait and use it mode, offer the status and the fields of its last Test request response", () => {
    const groups = buildWorkflowVariableGroups({
      definition: definitionWith("wait"),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
      stepContext: { stepSamples: { lookup: testResponse } },
    });

    expect(groups.find((group) => group.kind === "step")).toEqual({
      kind: "step",
      stepId: "lookup",
      stepType: "http_request",
      stepLabel: "Get customer tier",
      options: [
        {
          path: "steps.lookup.status",
          label: "status",
          chipLabel: "status · Get customer tier",
          typeHint: "number",
          isPickable: true,
        },
        {
          path: "steps.lookup.body.tier",
          label: "body.tier",
          chipLabel: "body.tier · Get customer tier",
          typeHint: "text",
          isPickable: true,
        },
      ],
    });
  });

  test("before any Test request, offer the status, the one Variable known without a response", () => {
    const groups = buildWorkflowVariableGroups({
      definition: definitionWith("wait"),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
    });

    expect(groups.find((group) => group.kind === "step")?.options).toEqual([
      {
        path: "steps.lookup.status",
        label: "status",
        chipLabel: "status · Get customer tier",
        typeHint: "number",
        isPickable: true,
      },
    ]);
  });

  test("in Don't wait mode, offer nothing: the run moves on before the answer", () => {
    const groups = buildWorkflowVariableGroups({
      definition: definitionWith("dont_wait"),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
      stepContext: { stepSamples: { lookup: testResponse } },
    });

    expect(groups.some((group) => group.kind === "step")).toBe(false);
  });
});

describe("getStepOutputOptionsFromSample", () => {
  test("names a step's sample output as steps.<id>.… Variables, scalars pickable and lists not", () => {
    expect(
      getStepOutputOptionsFromSample("lookup", { status: 200, body: { tier: "gold", ids: [1, 2] } })
    ).toEqual([
      { path: "steps.lookup.status", label: "status", typeHint: "number", isPickable: true },
      { path: "steps.lookup.body.tier", label: "body.tier", typeHint: "text", isPickable: true },
      { path: "steps.lookup.body.ids", label: "body.ids", typeHint: "list", isPickable: false },
    ]);
  });
});

describe("filterWorkflowVariableGroups", () => {
  const groups: TWorkflowVariableGroup[] = [
    {
      kind: "payload",
      hasSample: true,
      truncated: false,
      options: [
        { path: "payload.customer.tier", label: "customer.tier", typeHint: "text", isPickable: true },
        { path: "payload.tags", label: "tags", typeHint: "list", isPickable: false },
        { path: "payload.channel", label: "channel", typeHint: "text", isPickable: true },
      ],
    },
    {
      kind: "step",
      stepId: "lookup",
      stepType: "send_email",
      stepLabel: "Get customer tier",
      options: [{ path: "steps.lookup.tier", label: "tier", typeHint: "text", isPickable: true }],
    },
  ];

  test("numbers the pickable rows across groups, the order arrow keys walk", () => {
    const result = filterWorkflowVariableGroups(groups, "");

    expect(result.pickableCount).toBe(3);
    expect(result.groups.map((group) => group.options.map((option) => option.index))).toEqual([
      [0, null, 1],
      [2],
    ]);
  });

  test("matches the search in labels, case-insensitively, and drops groups left empty", () => {
    const result = filterWorkflowVariableGroups(groups, "  TIER ");

    expect(
      result.groups.map((group) => group.options.map((option) => `${option.path}#${option.index}`))
    ).toEqual([["payload.customer.tier#0"], ["steps.lookup.tier#1"]]);
  });

  test("matches nothing and keeps no group for a search no Variable fits", () => {
    expect(filterWorkflowVariableGroups(groups, "zzz")).toEqual({ groups: [], pickableCount: 0 });
  });

  test("also matches the Variable's path", () => {
    const result = filterWorkflowVariableGroups(groups, "steps.lookup");

    expect(result.groups.flatMap((group) => group.options.map((option) => option.path))).toEqual([
      "steps.lookup.tier",
    ]);
  });
});

describe("getHighlightedWorkflowVariable", () => {
  const list = filterWorkflowVariableGroups(
    [
      {
        kind: "payload",
        hasSample: true,
        truncated: false,
        options: [
          { path: "payload.tags", label: "tags", typeHint: "list", isPickable: false },
          { path: "payload.channel", label: "channel", typeHint: "text", isPickable: true },
          { path: "payload.tier", label: "tier", typeHint: "text", isPickable: true },
        ],
      },
    ],
    ""
  );

  test("is the row the author points at or moved to", () => {
    expect(getHighlightedWorkflowVariable(list, "payload.tier")?.path).toBe("payload.tier");
  });

  test("is the first pickable row before the author moved, or once that row is filtered away", () => {
    expect(getHighlightedWorkflowVariable(list, null)?.path).toBe("payload.channel");
    expect(getHighlightedWorkflowVariable(list, "payload.gone")?.path).toBe("payload.channel");
  });

  test("is none for an empty list", () => {
    expect(getHighlightedWorkflowVariable({ groups: [], pickableCount: 0 }, null)).toBeNull();
  });
});

describe("getWorkflowVariableRecallItems", () => {
  const groups: TWorkflowVariableGroup[] = [
    {
      kind: "payload",
      hasSample: true,
      truncated: false,
      options: [
        { path: "payload.customer.tier", label: "customer.tier", typeHint: "text", isPickable: true },
      ],
    },
  ];

  test("labels each complete Variable token in a text, from the picker or from its path", () => {
    const text =
      "<p>Hi #recall:payload.customer.tier/fallback:there# and #recall:payload.gone/fallback:# " +
      "#recall:steps.lookup.body.tier/fallback:#, #recall:question1/fallback:x# #recall:payload.open</p>";

    // `payload.gone` left the sample but still gets a chip; a bare id is a survey answer, not ours;
    // the unclosed token is not a token yet.
    expect(getWorkflowVariableRecallItems(text, groups)).toEqual([
      { id: "payload.customer.tier", label: "customer.tier", type: "variable" },
      { id: "payload.gone", label: "gone", type: "variable" },
      { id: "steps.lookup.body.tier", label: "body.tier", type: "variable" },
    ]);
  });
});

describe("withWorkflowVariableItems", () => {
  const surveySource = {
    getRecallItems: (text: string) =>
      text.includes("#recall:q1/") ? [{ id: "q1", label: "Your name", type: "element" as const }] : [],
    getRecallItemLabel: (id: string) => (id === "q1" ? "Your name" : undefined),
    renderPicker: () => null,
  };
  const groups: TWorkflowVariableGroup[] = [
    {
      kind: "response",
      section: "questions",
      options: [{ path: "response.q1", label: "Your name", typeHint: "text", isPickable: true }],
    },
  ];

  test("keeps the survey's chips and picker, and adds chips for Variable tokens it can't name", () => {
    const source = withWorkflowVariableItems(surveySource, groups);
    const text = "<p>#recall:q1/fallback:# #recall:response.q1/fallback:#</p>";

    expect(source.getRecallItems(text)).toEqual([
      { id: "q1", label: "Your name", type: "element" },
      { id: "response.q1", label: "Your name", type: "variable" },
    ]);
    expect(source.getRecallItemLabel("q1")).toBe("Your name");
    expect(source.getRecallItemLabel("response.q1")).toBe("Your name");
    expect(source.renderPicker).toBe(surveySource.renderPicker);
  });
});

describe("getSendEmailBodyRecall", () => {
  const responseTrigger: TWorkflowTriggerNode = {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId: "survey_1", endingCardIds: [] },
  };

  test("a Response completed workflow keeps the survey recall picker it always had", () => {
    expect(getSendEmailBodyRecall(responseTrigger, "person@example.com")).toBe("survey");
  });

  test("a Webhook workflow picks Variables", () => {
    expect(getSendEmailBodyRecall(webhookTrigger, "person@example.com")).toBe("variables");
  });

  test("a Schedule workflow picks Variables: it has no survey to recall from", () => {
    const scheduleTrigger = {
      id: "trigger",
      type: "trigger",
      triggerType: "schedule",
      config: { timeZone: "Europe/Berlin", schedule: { type: "every_hour", minute: 0 } },
    } as TWorkflowTriggerNode;
    expect(getSendEmailBodyRecall(scheduleTrigger, "person@example.com")).toBe("variables");
  });

  test("offers Create invite links only when a Variable chooses the recipient: the email must be fixed", () => {
    const variableRecipient = { type: "variable", ref: "payload.customer.email" } as const;

    expect(getSendEmailBodyRecall(webhookTrigger, variableRecipient)).toBe("inviteLinks");
    expect(getSendEmailBodyRecall(responseTrigger, variableRecipient)).toBe("inviteLinks");
  });

  test("offers no picker before the workflow has a trigger", () => {
    expect(getSendEmailBodyRecall(null, "")).toBe("none");
  });
});

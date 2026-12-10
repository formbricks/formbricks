import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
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
  getCreateInviteVariables,
  getHighlightedWorkflowVariable,
  getInviteLinkVariableGroups,
  getSendEmailBodyRecall,
  getStepOutputOptionsFromSample,
  getSurveyVariableLabels,
  getSurveyVariableRefs,
  getTriggerOwnVariableGroups,
  getWorkflowInviteLinkTargets,
  getWorkflowVariableLabel,
  getWorkflowVariableRecallItems,
  withWorkflowVariableItems,
} from "./variable-picker";

const SAMPLE_PAYLOAD = {
  event: "call.ended",
  customer: { id: "C-90211", tier: "gold" },
  handle_time_sec: 412,
  resolved: false,
  agent: null,
  tags: ["billing", "vip"],
};

const webhookTrigger = {
  id: "trigger",
  type: "trigger",
  triggerType: "webhook",
  config: {},
} as const;

const emailNode = (id: string, label?: string) => ({
  id,
  type: "action" as const,
  actionType: "send_email" as const,
  label,
  config: {
    to: "",
    from: "noreply@example.com",
    replyTo: [],
    subject: "",
    body: "",
    attachResponseData: false,
  },
});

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

describe("buildWorkflowVariableGroups for a Response completed workflow", () => {
  const embeddedField = (storageKey: string, name: string, source: "computed" | "ingested") => ({
    field: { name, source, dataType: "string" as const, defaultValue: null, locked: false, key: null },
    link: { storageKey },
  });

  const survey = {
    id: "survey_1",
    blocks: [
      {
        id: "b1",
        elements: [
          {
            id: "name",
            type: "openText",
            inputType: "text",
            headline: { default: "<p>What is your name?</p>" },
          },
          { id: "score", type: "rating", headline: { default: "How likely?" } },
          { id: "tools", type: "multipleChoiceMulti", headline: { default: "Which tools?" } },
          { id: "cta", type: "cta", headline: { default: "Book a call" } },
        ],
      },
    ],
    embeddedFields: [
      embeddedField("plan", "Plan", "ingested"),
      embeddedField("score_total", "Total", "computed"),
    ],
  } as unknown as TSurvey;

  const responseDefinition = (): TWorkflowDefinition => ({
    schemaVersion: 1,
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "survey_1", endingCardIds: [] },
    },
    nodes: [emailNode("email")],
    edges: [{ id: "e1", source: "trigger", target: "email" }],
    entryNodeId: "trigger",
  });

  test("groups the survey's Variables the way the survey editor does: questions, hidden fields, Embedded Data, Survey info", () => {
    const groups = buildWorkflowVariableGroups({
      definition: responseDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey,
    });

    expect(groups.map((group) => (group.kind === "response" ? group.section : group.kind))).toEqual([
      "questions",
      "hiddenFields",
      "embeddedData",
      "surveyInfo",
    ]);
    const [questions, hiddenFields, embeddedData, surveyInfo] = groups;

    // The CTA records no answer recall can show.
    expect(questions.options).toEqual([
      {
        path: "response.name",
        label: "What is your name?",
        typeHint: "text",
        isPickable: true,
        iconKey: "openText",
        section: "questions",
        code: "name",
      },
      {
        path: "response.score",
        label: "How likely?",
        typeHint: "number",
        isPickable: true,
        iconKey: "rating",
        section: "questions",
        code: "score",
      },
      {
        path: "response.tools",
        label: "Which tools?",
        typeHint: "list",
        isPickable: true,
        iconKey: "multipleChoiceMulti",
        section: "questions",
        code: "tools",
      },
    ]);
    // Computed fields are offered too: a run merges the response's computed values into what
    // response.<id> reads (createInitialRunContext).
    expect(hiddenFields.options.map((option) => [option.path, option.iconKey])).toEqual([
      ["response.plan", "dataType:string"],
    ]);
    expect(embeddedData.options.map((option) => [option.path, option.iconKey])).toEqual([
      ["response.score_total", "dataType:string"],
    ]);
    // Built-in values the respondent's visit records, projected into every run.
    expect(surveyInfo.options.map((option) => option.path)).toEqual(
      expect.arrayContaining(["response.url", "response.language", "response.utmSource"])
    );
    expect(surveyInfo.options.find((option) => option.path === "response.url")?.iconKey).toBe("reserved:url");
  });

  test("canvas chips draw a question with its type icon, and a field without one", () => {
    const refs = getSurveyVariableRefs(survey);

    expect(refs.get("response.name")).toEqual({
      kind: "question",
      label: "name",
      elementType: TSurveyElementTypeEnum.OpenText,
    });
    expect(refs.get("response.score")).toMatchObject({ elementType: TSurveyElementTypeEnum.Rating });
    expect(refs.get("response.plan")).toEqual({ kind: "hiddenField", label: "Plan" });
    expect(refs.get("response.url")).toEqual({ kind: "reserved", label: "url" });
  });

  const surveyInfoOptions = (input: { survey?: TSurvey; isContactsEnabled?: boolean }) => {
    const groups = buildWorkflowVariableGroups({
      definition: responseDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: input.survey ?? survey,
      isContactsEnabled: input.isContactsEnabled,
    });
    const group = groups.find(
      (candidate) => candidate.kind === "response" && candidate.section === "surveyInfo"
    );
    return group?.options ?? [];
  };

  test("Survey info lists the response's server-side values and its link, in the fixed order (ADR 0089)", () => {
    const paths = surveyInfoOptions({ isContactsEnabled: true }).map((option) => option.path);

    expect(paths.slice(0, 9)).toEqual([
      "response.responseId",
      "response.responseLink",
      "response.surveyId",
      "response.inviteId",
      "response.contactId",
      "response.startedAt",
      "response.finishedAt",
      "response.durationSeconds",
      "response.language",
    ]);
    expect(paths).toEqual(
      expect.arrayContaining([
        "response.country",
        "response.browser",
        "response.os",
        "response.deviceType",
        "response.openedByCreativeId",
        "response.openedByCreativeName",
      ])
    );
    expect(paths).not.toContain("response.ipAddress");
    expect(paths).not.toContain("response.finished");
  });

  test("Survey info gives each value its type and an example in the form a run reads it", () => {
    const options = surveyInfoOptions({ isContactsEnabled: true });
    const startedAt = options.find((option) => option.path === "response.startedAt");
    const duration = options.find((option) => option.path === "response.durationSeconds");

    expect(startedAt).toMatchObject({ typeHint: "text", example: "2026-12-07T08:00:00.000Z" });
    expect(duration).toMatchObject({ typeHint: "number" });
  });

  test("Survey info lists the contact's ID only with the contacts licence", () => {
    expect(surveyInfoOptions({ isContactsEnabled: false }).map((option) => option.path)).not.toContain(
      "response.contactId"
    );
  });

  test("a survey field with a built-in value's name is listed once, as the survey's own", () => {
    const withCountry = {
      ...survey,
      embeddedFields: [embeddedField("country", "country", "ingested")],
    } as unknown as TSurvey;
    const groups = buildWorkflowVariableGroups({
      definition: responseDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: withCountry,
    });

    const countryRows = groups
      .flatMap((group) => group.options)
      .filter((option) => option.path === "response.country");
    expect(countryRows).toHaveLength(1);
    expect(countryRows[0].section).toBe("hiddenFields");
  });

  test("names each survey Variable for summaries by its question or field, and nothing before the survey loads", () => {
    const labels = getSurveyVariableLabels(survey);

    expect(labels.get("response.name")).toBe("What is your name?");
    expect(labels.get("response.plan")).toBe("Plan");
    expect(labels.get("response.score_total")).toBe("Total");
    expect(getSurveyVariableLabels(null).size).toBe(0);
  });

  test("has no Response group until the bound survey is loaded", () => {
    const groups = buildWorkflowVariableGroups({
      definition: responseDefinition(),
      nodeId: "email",
      sampleVariables: null,
      survey: null,
    });

    expect(groups).toEqual([]);
  });
});

describe("a Create invite step's link in an email", () => {
  const inviteNode = (id: string, label?: string) => ({
    id,
    type: "action" as const,
    actionType: "create_invite" as const,
    label,
    config: {
      surveyId: "",
      embeddedData: [],
      contact: null,
      onContactNotFound: "reject" as const,
      externalReference: "",
      expiry: { type: "never" as const },
      linkParameters: [],
    },
  });

  // trigger → invite ("Invite the customer") → second (unnamed) → email
  const definition: TWorkflowDefinition = {
    schemaVersion: 1,
    trigger: webhookTrigger,
    nodes: [inviteNode("invite", "Invite the customer"), inviteNode("second"), emailNode("email")],
    edges: [
      { id: "e1", source: "trigger", target: "invite" },
      { id: "e2", source: "invite", target: "second" },
      { id: "e3", source: "second", target: "email" },
    ],
    entryNodeId: "trigger",
  };
  const t = ((key: string) =>
    ({
      "workspace.workflows.create_invite": "Create invite",
      "workspace.workflows.create_invite_output_link": "Link",
      "workspace.workflows.create_invite_output_created": "Created",
    })[key] ?? key) as never;
  const groups = buildWorkflowVariableGroups({
    definition,
    nodeId: "email",
    sampleVariables: detectWebhookVariables(SAMPLE_PAYLOAD),
    survey: null,
    t,
  });

  test("its chip names the output and the step, or the step type when the step has no name", () => {
    expect(getWorkflowVariableLabel(groups, "steps.invite.surveyInviteLink")).toBe(
      "Link · Invite the customer"
    );
    expect(getWorkflowVariableLabel(groups, "steps.second.surveyInviteLink")).toBe("Link · Create invite");
    expect(getWorkflowVariableLabel(groups, "steps.invite.isNewInvite")).toBe(
      "Created · Invite the customer"
    );
    expect(
      getWorkflowVariableRecallItems("<p>#recall:steps.invite.surveyInviteLink/fallback:#</p>", groups)
    ).toEqual([
      { id: "steps.invite.surveyInviteLink", label: "Link · Invite the customer", type: "variable" },
    ]);
  });

  test("a fixed email's picker offers each earlier Create invite step's link and nothing else", () => {
    expect(
      getInviteLinkVariableGroups(groups).map((group) => [
        group.kind,
        group.options.map((option) => option.path),
      ])
    ).toEqual([
      ["step", ["steps.invite.surveyInviteLink"]],
      ["step", ["steps.second.surveyInviteLink"]],
    ]);
  });

  test("the link parameters of an invite a fixed email sends offer the trigger's own Variables only", () => {
    expect(getTriggerOwnVariableGroups(groups).map((group) => group.kind)).toEqual(["payload"]);
  });

  test("the body's link button offers each link as a target named after its step", () => {
    const labelT = ((key: string) =>
      ({
        "workspace.workflows.create_invite": "Create invite",
        "workspace.workflows.create_invite_output_link": "Link",
      })[key] ?? key) as never;
    // As the @ picker lists them: the step as the heading, the link's own label; picked, both together.
    expect(
      getWorkflowInviteLinkTargets(groups, labelT).map(({ url, label, group, selectedLabel, groupKind }) => ({
        url,
        label,
        group,
        selectedLabel,
        groupKind,
      }))
    ).toEqual([
      {
        url: "#recall:steps.invite.surveyInviteLink/fallback:#",
        label: expect.any(String),
        group: "Create invite · Invite the customer",
        selectedLabel: expect.stringMatching(/ · Invite the customer$/),
        groupKind: "step",
      },
      {
        url: "#recall:steps.second.surveyInviteLink/fallback:#",
        label: expect.any(String),
        group: "Create invite",
        selectedLabel: expect.stringMatching(/ · Create invite$/),
        groupKind: "step",
      },
    ]);
  });

  test("an email that isn't fixed may also link to the response, where the run has one", () => {
    const responseLink = {
      path: "response.responseLink",
      label: "Response link",
      typeHint: "text" as const,
      isPickable: true,
    };
    const withResponse = [
      ...groups,
      { kind: "response" as const, section: "surveyInfo" as const, options: [responseLink] },
    ];
    expect(getWorkflowInviteLinkTargets(withResponse, t, { withResponseLink: true }).at(-1)).toEqual({
      url: "#recall:response.responseLink/fallback:#",
      label: "Response link",
      groupKind: "response",
      iconKey: undefined,
    });
    expect(getWorkflowInviteLinkTargets(withResponse, t)).toHaveLength(2);
    expect(getWorkflowInviteLinkTargets(groups, t, { withResponseLink: true })).toHaveLength(2);
  });

  test("Formbricks contact ID, Contact email and Is contact found are listed only when the step names a contact", () => {
    const stepPaths = groups.flatMap((group) =>
      group.kind === "step" && group.stepId === "invite" ? group.options.map((option) => option.path) : []
    );
    expect(stepPaths).toEqual([
      "steps.invite.surveyInviteLink",
      "steps.invite.surveyInviteId",
      "steps.invite.isNewInvite",
    ]);
    const invite = inviteNode("invite");
    const withContact = {
      ...invite,
      config: {
        ...invite.config,
        contact: { by: "email" as const, value: "#recall:payload.customer.email/fallback:#" },
      },
    };
    expect(getCreateInviteVariables(withContact).map((option) => option.path)).toEqual([
      "steps.invite.surveyInviteLink",
      "steps.invite.surveyInviteId",
      "steps.invite.contactId",
      "steps.invite.contactEmail",
      "steps.invite.isContactFound",
      "steps.invite.isNewInvite",
    ]);
  });
});
describe("withWorkflowVariableItems", () => {
  test("lets a chip stay without a fallback: a workflow run fills in nothing for a missing value", () => {
    const source = {
      getRecallItems: () => [],
      getRecallItemLabel: () => undefined,
      renderPicker: () => null,
    };
    expect(withWorkflowVariableItems(source, []).isFallbackOptional).toBe(true);
  });
});

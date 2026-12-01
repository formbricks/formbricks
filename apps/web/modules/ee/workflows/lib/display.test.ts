import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import {
  type TWorkflowValidationProblem,
  WORKFLOW_STEP_PANEL_FIELD,
  deriveTriggerEndingProblems,
  deriveWorkflowValidation,
} from "@/modules/ee/workflows/state/editor";
import {
  getWorkflowRunLogStatusBadge,
  getWorkflowRunStatusBadge,
  getWorkflowStatusBadge,
  getWorkflowTriggerTypeLabel,
  getWorkflowValidationProblemFocusTarget,
  getWorkflowValidationProblemLocation,
} from "./display";

// Identity translator so assertions can check the i18n key each helper resolves.
const t = ((key: string) => key) as unknown as TFunction;

describe("getWorkflowStatusBadge", () => {
  test.each([
    ["enabled", "common.enabled", "success"],
    ["disabled", "common.disabled", "gray"],
    ["archived", "common.archived", "gray"],
    ["draft", "common.draft", "gray"],
  ] as const)("maps %s to label %s / type %s", (status, label, type) => {
    expect(getWorkflowStatusBadge(status, t)).toEqual({ label, type });
  });
});

describe("getWorkflowRunStatusBadge", () => {
  test.each([
    ["completed", "common.completed", "success", "double"],
    ["failed", "common.failed", "error", undefined],
    ["running", "common.running", "warning", undefined],
    ["canceled", "common.canceled", "gray", undefined],
    ["queued", "common.queued", "gray", undefined],
  ] as const)("maps %s to label %s / type %s (tick %s)", (status, label, type, tick) => {
    expect(getWorkflowRunStatusBadge(status, t)).toEqual(tick ? { label, type, tick } : { label, type });
  });
});

describe("getWorkflowRunLogStatusBadge", () => {
  test.each([
    ["succeeded", "common.succeeded", "success", "single"],
    ["failed", "common.failed", "error", undefined],
    ["running", "common.running", "warning", undefined],
    ["skipped", "common.skipped", "gray", undefined],
    ["pending", "common.pending", "gray", undefined],
  ] as const)("maps %s to label %s / type %s (tick %s)", (status, label, type, tick) => {
    expect(getWorkflowRunLogStatusBadge(status, t)).toEqual(tick ? { label, type, tick } : { label, type });
  });
});

describe("getWorkflowTriggerTypeLabel", () => {
  test("maps response.completed to its label key", () => {
    expect(getWorkflowTriggerTypeLabel("response.completed", t)).toBe("common.response_completed");
  });
});

describe("getWorkflowValidationProblemLocation", () => {
  const definition = {
    schemaVersion: 1,
    entryNodeId: "trigger-1",
    trigger: {
      id: "trigger-1",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "survey-1", endingCardIds: [] },
    },
    nodes: [
      { id: "email-1", type: "action", actionType: "send_email", label: "Welcome email", config: {} },
      { id: "email-2", type: "action", actionType: "send_email", config: {} },
      { id: "ifelse-1", type: "if_else", config: {} },
    ],
    edges: [],
  } as unknown as TWorkflowDefinition;

  const problem = (field: string): TWorkflowValidationProblem => ({ code: "definition_invalid", field });

  test("resolves nodes.N fields to the step's canvas title (user label first)", () => {
    expect(getWorkflowValidationProblemLocation(problem("nodes.0.config"), definition, t)).toBe(
      "Welcome email"
    );
    expect(getWorkflowValidationProblemLocation(problem("nodes.1.config"), definition, t)).toBe(
      "workspace.workflows.send_email"
    );
    expect(getWorkflowValidationProblemLocation(problem("nodes.2.type"), definition, t)).toBe(
      "workspace.workflows.if_else"
    );
  });

  test("resolves trigger config fields to the trigger's title", () => {
    expect(getWorkflowValidationProblemLocation(problem("trigger.config.surveyId"), definition, t)).toBe(
      "workspace.workflows.response_completed"
    );
    expect(getWorkflowValidationProblemLocation(problem("trigger.config.endingCardIds"), definition, t)).toBe(
      "workspace.workflows.response_completed"
    );
  });

  test("whole-flow and unresolvable fields carry no location", () => {
    expect(getWorkflowValidationProblemLocation(problem("name"), definition, t)).toBeNull();
    expect(getWorkflowValidationProblemLocation(problem("trigger"), definition, t)).toBeNull();
    expect(getWorkflowValidationProblemLocation(problem("edges"), definition, t)).toBeNull();
    expect(getWorkflowValidationProblemLocation(problem("nodes"), definition, t)).toBeNull();
    expect(getWorkflowValidationProblemLocation(problem("nodes.9.config"), definition, t)).toBeNull();
    expect(getWorkflowValidationProblemLocation(problem("nodes.0.config"), null, t)).toBeNull();
    // Trigger-scoped field on a trigger-less draft (unreachable in practice; guard anyway).
    const triggerless = { ...definition, trigger: null } as unknown as TWorkflowDefinition;
    expect(
      getWorkflowValidationProblemLocation(problem("trigger.config.surveyId"), triggerless, t)
    ).toBeNull();
  });
});

describe("problem field paths stay shared between producer and consumer", () => {
  // The producer (deriveWorkflowValidation) and this consumer both go through
  // workflowProblemFields. Feeding the producer's OWN output back in proves the round trip, so a
  // renamed path can't compile on one side and silently stop resolving on the other.
  const definition = {
    schemaVersion: 1,
    entryNodeId: "trigger-1",
    trigger: {
      id: "trigger-1",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "survey-1", endingCardIds: [] },
    },
    nodes: [
      {
        id: "email-1",
        type: "action",
        actionType: "send_email",
        // Otherwise valid so the schema reaches its content check: an incomplete config shape fails
        // the discriminated union at `nodes.0` and reports as definition_invalid instead.
        config: {
          to: "",
          from: "team@example.com",
          replyTo: [],
          subject: "",
          body: "",
          attachResponseData: false,
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger-1", target: "email-1" }],
  } as unknown as TWorkflowDefinition;

  test("a step_incomplete problem the producer emitted resolves to a field", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "wf",
      definition,
      hasBoundTriggerSurvey: true,
    });
    const stepProblem = problems.find((p) => p.code === "step_incomplete");
    expect(stepProblem).toBeDefined();
    expect(getWorkflowValidationProblemFocusTarget(stepProblem!, definition)).toEqual({
      nodeId: "email-1",
      field: "to",
    });
  });

  test("a survey link the body doesn't place sends the user to the body", () => {
    const [email] = definition.nodes as unknown as { config: Record<string, unknown> }[];
    const withUnplacedLink = {
      ...definition,
      nodes: [
        {
          ...email,
          config: {
            ...email.config,
            to: "jane@example.com",
            subject: "Thanks",
            body: "<p>Thanks</p>",
            surveyLink: { surveyId: "cm9zr4mps000008l8btfy1vtz", embeddedData: [] },
          },
        },
      ],
    } as unknown as TWorkflowDefinition;
    const { problems } = deriveWorkflowValidation({
      workflowName: "wf",
      definition: withUnplacedLink,
      hasBoundTriggerSurvey: true,
    });
    const linkProblem = problems.find((p) => p.code === "survey_link_not_placed");
    expect(linkProblem).toBeDefined();
    expect(getWorkflowValidationProblemFocusTarget(linkProblem!, withUnplacedLink)).toEqual({
      nodeId: "email-1",
      field: "body",
    });
  });

  test("an unbound-survey problem the producer emitted resolves to the survey picker", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "wf",
      definition,
      hasBoundTriggerSurvey: false,
    });
    const surveyProblem = problems.find((p) => p.code === "trigger_survey_unbound");
    expect(surveyProblem).toBeDefined();
    expect(getWorkflowValidationProblemFocusTarget(surveyProblem!, definition)).toEqual({
      nodeId: "trigger-1",
      field: "surveyId",
    });
  });

  test("a restricted trigger survey is a problem that blocks enable and resolves to the survey picker", () => {
    const { problems, validity } = deriveWorkflowValidation({
      workflowName: "wf",
      definition,
      hasBoundTriggerSurvey: true,
      isTriggerSurveyRestricted: true,
    });
    const surveyProblem = problems.find((p) => p.code === "trigger_survey_restricted");
    expect(surveyProblem).toBeDefined();
    expect(validity.isReady).toBe(false);
    expect(getWorkflowValidationProblemFocusTarget(surveyProblem!, definition)).toEqual({
      nodeId: "trigger-1",
      field: "surveyId",
    });
  });

  test("an unbound survey reports only as unbound, not also as restricted", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "wf",
      definition,
      hasBoundTriggerSurvey: false,
      isTriggerSurveyRestricted: true,
    });
    expect(problems.map((p) => p.code)).toContain("trigger_survey_unbound");
    expect(problems.map((p) => p.code)).not.toContain("trigger_survey_restricted");
  });

  test("a stale-ending problem the producer emitted resolves to the endings control", () => {
    const [endingProblem] = deriveTriggerEndingProblems(["gone"], ["kept"]);
    expect(endingProblem).toBeDefined();
    expect(getWorkflowValidationProblemFocusTarget(endingProblem, definition)).toEqual({
      nodeId: "trigger-1",
      field: "endingCardIds",
    });
  });
});

describe("getWorkflowValidationProblemFocusTarget", () => {
  const buildDefinition = (emailConfig: Record<string, string>): TWorkflowDefinition =>
    ({
      schemaVersion: 1,
      entryNodeId: "trigger-1",
      trigger: {
        id: "trigger-1",
        type: "trigger",
        triggerType: "response.completed",
        config: { surveyId: "survey-1", endingCardIds: [] },
      },
      nodes: [
        { id: "email-1", type: "action", actionType: "send_email", config: emailConfig },
        { id: "ifelse-1", type: "if_else", config: {} },
      ],
      edges: [],
    }) as unknown as TWorkflowDefinition;

  const problem = (field: string): TWorkflowValidationProblem => ({ code: "step_incomplete", field });

  test("points a step-level problem at the first blank required field, in form order", () => {
    const definition = buildDefinition({ to: "", subject: "", body: "" });
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), definition)).toEqual({
      nodeId: "email-1",
      field: "to",
    });
  });

  test("skips already-filled fields", () => {
    const definition = buildDefinition({ to: "user@example.com", subject: "", body: "<p>Hi</p>" });
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), definition)).toEqual({
      nodeId: "email-1",
      field: "subject",
    });
  });

  test("points at a body that only holds the editor's empty markup", () => {
    const definition = buildDefinition({ to: "user@example.com", subject: "Hi", body: "<p><br></p>" });
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), definition)).toEqual({
      nodeId: "email-1",
      field: "body",
    });
  });

  test("routes each trigger config problem to the control that owns it", () => {
    const definition = buildDefinition({ to: "a", subject: "b", body: "c" });
    expect(getWorkflowValidationProblemFocusTarget(problem("trigger.config.surveyId"), definition)).toEqual({
      nodeId: "trigger-1",
      field: "surveyId",
    });
    // A stale ending is a problem with the endings list, not the survey it came from.
    expect(
      getWorkflowValidationProblemFocusTarget(problem("trigger.config.endingCardIds"), definition)
    ).toEqual({ nodeId: "trigger-1", field: "endingCardIds" });
  });

  test("ignores non-config paths on an action node", () => {
    // Only `step_incomplete`'s exact `nodes.N.config` path resolves to a content field. A problem
    // reported elsewhere on the same action node (a shape issue, an unsupported type) must not
    // silently jump to "the first blank field", which the message never mentioned.
    const definition = buildDefinition({ to: "", subject: "", body: "" });
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.type"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.label"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config.to"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0"), definition)).toBeNull();
  });

  test("opens the step's panel when the step has no single field to point at", () => {
    const definition = buildDefinition({ to: "a", subject: "b", body: "c" });
    // An email step with nothing blank, and an If/else, still take the user to the step.
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), definition)).toEqual({
      nodeId: "email-1",
      field: WORKFLOW_STEP_PANEL_FIELD,
    });
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.1.config"), definition)).toEqual({
      nodeId: "ifelse-1",
      field: WORKFLOW_STEP_PANEL_FIELD,
    });
  });

  test("points an HTTP request without a URL at its URL, and one with a URL at its panel", () => {
    const withHttp = (url: string) =>
      ({
        ...buildDefinition({}),
        nodes: [{ id: "http-1", type: "action", actionType: "http_request", config: { url } }],
      }) as unknown as TWorkflowDefinition;

    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), withHttp(" "))).toEqual({
      nodeId: "http-1",
      field: "url",
    });
    expect(
      getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), withHttp("https://acme.example"))
    ).toEqual({ nodeId: "http-1", field: WORKFLOW_STEP_PANEL_FIELD });
  });

  test("has no target for problems that aren't fixed in a config form", () => {
    const definition = buildDefinition({ to: "a", subject: "b", body: "c" });
    // Whole-flow problems, and out-of-range or trigger-less paths, leave the row passive rather
    // than jumping somewhere arbitrary.
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.9.config"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("name"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("trigger"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("trigger.config"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("edges"), definition)).toBeNull();
    expect(getWorkflowValidationProblemFocusTarget(problem("nodes.0.config"), null)).toBeNull();
    const triggerless = { ...definition, trigger: null } as unknown as TWorkflowDefinition;
    expect(
      getWorkflowValidationProblemFocusTarget(problem("trigger.config.surveyId"), triggerless)
    ).toBeNull();
  });
});

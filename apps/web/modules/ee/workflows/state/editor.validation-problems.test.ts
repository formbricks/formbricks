import { workflow } from "./__mocks__/editor-fixtures";
import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import { type TWorkflowDefinition, type TWorkflowResource } from "@formbricks/workflows";
import {
  hasBoundTriggerSurveyAtom,
  hydrateWorkflowEditorAtom,
  setWorkflowDefinitionAtom,
  setWorkflowNameAtom,
  workflowValidationProblemsAtom,
  workflowValidityAtom,
} from "./editor";

describe("workflowValidityAtom", () => {
  const executableDefinition = {
    schemaVersion: 1,
    trigger: {
      id: "trigger-1",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "cm9zr4mps000008l8btfy1vtz", endingCardIds: [] },
    },
    nodes: [
      {
        id: "email-1",
        type: "action",
        actionType: "send_email",
        config: {
          to: "jane@example.com",
          from: "noreply@example.com",
          replyTo: [],
          subject: "Thanks",
          body: "Thanks for your response.",
          attachResponseData: false,
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger-1", target: "email-1" }],
    entryNodeId: "trigger-1",
  } as unknown as TWorkflowDefinition;

  const executableWorkflow = {
    ...workflow,
    definition: executableDefinition,
  };

  test("is ready when the name is set, the definition is executable, and the survey resolves", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });

    expect(store.get(workflowValidityAtom)).toEqual({
      isNameValid: true,
      isDefinitionExecutable: true,
      hasBoundTriggerSurvey: true,
      isReady: true,
    });
  });

  test("an empty name makes the workflow not ready", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "   ");

    const validity = store.get(workflowValidityAtom);
    expect(validity.isNameValid).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("an incomplete send_email node makes the definition not executable", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowDefinitionAtom, (current) =>
      current
        ? {
            ...current,
            nodes: current.nodes.map((node) =>
              node.type === "action" && node.actionType === "send_email"
                ? { ...node, config: { ...node.config, to: "" } }
                : node
            ),
          }
        : current
    );

    const validity = store.get(workflowValidityAtom);
    expect(validity.isDefinitionExecutable).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("an unresolved trigger survey makes the workflow not ready", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(hasBoundTriggerSurveyAtom, false);

    const validity = store.get(workflowValidityAtom);
    expect(validity.isDefinitionExecutable).toBe(true);
    expect(validity.hasBoundTriggerSurvey).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("a trigger-less draft is not executable", () => {
    const store = createStore();
    const triggerless = {
      ...workflow,
      definition: { ...executableDefinition, trigger: null, nodes: [], edges: [], entryNodeId: null },
    } as unknown as TWorkflowResource;
    store.set(hydrateWorkflowEditorAtom, { workflow: triggerless, flowNodes: [], isReadOnly: false });

    expect(store.get(workflowValidityAtom).isDefinitionExecutable).toBe(false);
  });
});

describe("workflowValidationProblemsAtom", () => {
  const executableEmailNode = () => ({
    id: "email-1",
    type: "action",
    actionType: "send_email",
    config: {
      to: "jane@example.com",
      from: "noreply@example.com",
      replyTo: [],
      subject: "Thanks",
      body: "Thanks for your response.",
      attachResponseData: false,
    },
  });

  const executableDefinition = (overrides: Partial<TWorkflowDefinition> = {}) =>
    ({
      schemaVersion: 1,
      trigger: {
        id: "trigger-1",
        type: "trigger",
        triggerType: "response.completed",
        config: { surveyId: "cm9zr4mps000008l8btfy1vtz", endingCardIds: [] },
      },
      nodes: [executableEmailNode()],
      edges: [{ id: "e1", source: "trigger-1", target: "email-1" }],
      entryNodeId: "trigger-1",
      ...overrides,
    }) as unknown as TWorkflowDefinition;

  const hydrate = (store: ReturnType<typeof createStore>, definition: TWorkflowDefinition) => {
    store.set(hydrateWorkflowEditorAtom, {
      workflow: { ...workflow, definition },
      flowNodes: [],
      isReadOnly: false,
    });
  };

  test("a ready workflow has no problems (empty exactly when workflowValidityAtom is ready)", () => {
    const store = createStore();
    hydrate(store, executableDefinition());

    expect(store.get(workflowValidationProblemsAtom)).toEqual([]);
    expect(store.get(workflowValidityAtom).isReady).toBe(true);
  });

  test("an empty name yields name_missing", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(setWorkflowNameAtom, "   ");

    expect(store.get(workflowValidationProblemsAtom)).toEqual([{ code: "name_missing", field: "name" }]);
    expect(store.get(workflowValidityAtom).isReady).toBe(false);
  });

  test("an unresolved trigger survey yields trigger_survey_unbound", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_survey_unbound", field: "trigger.config.surveyId" },
    ]);
  });

  test("a trigger-less draft collapses into exactly one trigger_missing", () => {
    const store = createStore();
    hydrate(store, executableDefinition({ trigger: null, nodes: [], edges: [], entryNodeId: null }));
    // The builder page reports the survey unbound while there is no trigger; trigger_missing
    // already says everything, so no trigger_survey_unbound problem should pile on.
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_missing", field: "trigger" },
    ]);
    expect(store.get(workflowValidityAtom).isReady).toBe(false);
  });

  test("a weekday Schedule trigger with no day yields trigger_schedule_no_days on the trigger", () => {
    const store = createStore();
    hydrate(
      store,
      executableDefinition({
        trigger: {
          id: "trigger-1",
          type: "trigger",
          triggerType: "schedule",
          config: { timeZone: "UTC", schedule: { type: "days_of_week", days: [], time: "09:00" } },
        },
      })
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_schedule_no_days", field: "trigger.config.schedule.days" },
    ]);
  });

  test("a trigger without a next step yields trigger_not_connected", () => {
    const store = createStore();
    hydrate(store, executableDefinition({ nodes: [], edges: [] }));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_not_connected", field: "edges" },
    ]);
  });

  test("empty send_email content collapses into one step_incomplete per step", () => {
    const store = createStore();
    const emptyEmail = executableEmailNode();
    emptyEmail.config = { ...emptyEmail.config, to: "", subject: "", body: "" };
    hydrate(store, executableDefinition({ nodes: [emptyEmail] } as Partial<TWorkflowDefinition>));

    // Three empty fields (to/subject/body) count as one unfinished step, not three errors.
    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "step_incomplete", field: "nodes.0.config" },
    ]);
  });

  test("a fixed email's body with another Variable than a Create invite link says so", () => {
    const store = createStore();
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      to: { type: "variable", ref: "response.q1" },
      body: "<p>Hi #recall:response.q1/fallback:#</p>",
    } as unknown as typeof email.config;
    hydrate(store, executableDefinition({ nodes: [email] } as Partial<TWorkflowDefinition>));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "email_body_not_fixed", field: "nodes.0.config" },
    ]);
  });

  test("a link whose target is another Variable says so", () => {
    const store = createStore();
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      body: '<p><a href="#recall:response.q1/fallback:#">Open</a></p>',
    };
    hydrate(store, executableDefinition({ nodes: [email] } as Partial<TWorkflowDefinition>));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "email_link_target_invalid", field: "nodes.0.config" },
    ]);
  });

  test("a step's output in the link parameters of an invite a fixed email sends says so, on the invite", () => {
    const store = createStore();
    const http = {
      id: "http-1",
      type: "action",
      actionType: "http_request",
      config: {
        method: "GET",
        url: "https://api.example.com/customer",
        queryParameters: [],
        headers: [],
        body: "",
        responseMode: "wait",
        continueOnError: false,
      },
    };
    const invite = {
      id: "invite-1",
      type: "action",
      actionType: "create_invite",
      config: {
        surveyId: "cm9zr4mps000008l8btfy1vtz",
        embeddedData: [],
        contact: null,
        onContactNotFound: "reject",
        externalReference: "",
        expiry: { type: "never" },
        linkParameters: [{ key: "source", value: "#recall:steps.http-1.status/fallback:#" }],
      },
    };
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      to: { type: "variable", ref: "response.q1" },
      body: "<p>#recall:steps.invite-1.surveyInviteLink/fallback:#</p>",
    } as unknown as typeof email.config;
    hydrate(
      store,
      executableDefinition({
        nodes: [http, invite, email],
        edges: [
          { id: "e1", source: "trigger-1", target: "http-1" },
          { id: "e2", source: "http-1", target: "invite-1" },
          { id: "e3", source: "invite-1", target: "email-1" },
        ],
      } as unknown as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "create_invite_fixed_email_link_parameter", field: "nodes.1.config" },
    ]);
  });

  test("a cycle yields flow_invalid", () => {
    const store = createStore();
    const secondEmail = { ...executableEmailNode(), id: "email-2" };
    hydrate(
      store,
      executableDefinition({
        nodes: [executableEmailNode(), secondEmail],
        edges: [
          { id: "e1", source: "trigger-1", target: "email-1" },
          { id: "e2", source: "email-1", target: "email-2" },
          { id: "e3", source: "email-2", target: "email-1" },
        ],
      } as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([{ code: "flow_invalid", field: "edges" }]);
  });

  test("an if_else step runs, and its empty branches are no problem (ENG-7176)", () => {
    const store = createStore();
    const ifElseNode = {
      id: "ifelse-1",
      type: "if_else",
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [{ id: "c1", left: { path: "response.email" }, operator: "exists" }],
        },
      },
    };
    hydrate(
      store,
      executableDefinition({
        nodes: [ifElseNode],
        edges: [{ id: "e1", source: "trigger-1", target: "ifelse-1" }],
      } as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([]);
    expect(store.get(workflowValidityAtom).isReady).toBe(true);
  });

  test("independent problems accumulate, so the count matches what the user must fix", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(setWorkflowNameAtom, "");
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom).map((problem) => problem.code)).toEqual([
      "name_missing",
      "trigger_survey_unbound",
    ]);
  });
});

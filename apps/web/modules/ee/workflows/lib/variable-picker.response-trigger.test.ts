import { SAMPLE_PAYLOAD, emailNode, webhookTrigger } from "./__mocks__/variable-picker-fixtures";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TWorkflowDefinition, detectWebhookVariables } from "@formbricks/workflows";
import {
  buildWorkflowVariableGroups,
  getCreateInviteVariables,
  getInviteLinkVariableGroups,
  getSurveyVariableLabels,
  getSurveyVariableRefs,
  getTriggerOwnVariableGroups,
  getWorkflowInviteLinkTargets,
  getWorkflowVariableLabel,
  getWorkflowVariableRecallItems,
  withWorkflowVariableItems,
} from "./variable-picker";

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
            type: TSurveyElementTypeEnum.OpenText,
            inputType: "text",
            headline: { default: "<p>What is your name?</p>" },
          },
          { id: "score", type: TSurveyElementTypeEnum.Rating, headline: { default: "How likely?" } },
          {
            id: "tools",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Which tools?" },
          },
          { id: "cta", type: TSurveyElementTypeEnum.CTA, headline: { default: "Book a call" } },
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
      distributionId: "",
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

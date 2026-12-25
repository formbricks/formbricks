import { describe, expect, test } from "vitest";
import {
  type TWorkflowCreateInviteActionNode,
  type TWorkflowDefinitionBase,
  type TWorkflowInviteSurveyFacts,
  ZWorkflowCreateInviteActionNode,
  ZWorkflowDefinition,
  ZWorkflowDefinitionInputStrict,
  ZWorkflowEnableDefinition,
  checkCreateInviteStepSurvey,
} from "../..";

const otherSurveyId = "cm9zr4mps000108l8btfy1vtz";
const linkId = "cm9zr4mps000208l8link0001";

const inviteConfig = (overrides: Record<string, unknown> = {}) => ({
  surveyId: otherSurveyId,
  distributionId: linkId,
  embeddedData: [{ field: "agent", value: "#recall:payload.agent.name/fallback:#" }],
  contact: { by: "email", value: "#recall:payload.customer.email/fallback:#" },
  onContactNotFound: "reject",
  externalReference: "#recall:payload.ticket.id/fallback:#",
  expiry: { type: "afterDays", days: 14 },
  linkParameters: [{ key: "lang", value: "#recall:payload.customer.language/fallback:#" }],
  ...overrides,
});

const invite = (config: Record<string, unknown>) => ({
  id: "invite",
  type: "action" as const,
  actionType: "create_invite" as const,
  config,
});

const httpAfter = (body: string) => ({
  id: "call",
  type: "action" as const,
  actionType: "http_request" as const,
  config: {
    method: "POST",
    url: "https://api.example.com/notes",
    queryParameters: [],
    headers: [],
    body,
    responseMode: "wait",
    continueOnError: false,
  },
});

/** Webhook trigger → invite (→ call) */
const definition = (config: Record<string, unknown>, after: unknown[] = []): TWorkflowDefinitionBase =>
  ({
    schemaVersion: 1,
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: [invite(config), ...after],
    edges: [
      { id: "e1", source: "trigger", target: "invite" },
      ...(after.length > 0 ? [{ id: "e2", source: "invite", target: "call" }] : []),
    ],
    entryNodeId: "trigger",
  }) as TWorkflowDefinitionBase;

const issues = (result: { success: boolean; error?: { issues: { message: string }[] } }): string[] =>
  result.success ? [] : (result.error?.issues.map((issue) => issue.message) ?? []);

describe("create_invite definition (saving)", () => {
  test("a complete step saves and can be enabled", () => {
    expect(issues(ZWorkflowDefinitionInputStrict.safeParse(definition(inviteConfig())))).toEqual([]);
    expect(issues(ZWorkflowEnableDefinition.safeParse(definition(inviteConfig())))).toEqual([]);
  });

  test("only the survey is required: a step with nothing else set takes the defaults", () => {
    const node = ZWorkflowCreateInviteActionNode.parse(invite({ surveyId: otherSurveyId }));
    expect(node.config).toEqual({
      surveyId: otherSurveyId,
      distributionId: "",
      embeddedData: [],
      contact: null,
      onContactNotFound: "reject",
      externalReference: "",
      expiry: { type: "never" },
      linkParameters: [],
    });
  });

  test("a draft without a survey saves, and Enable asks for one", () => {
    const draft = definition(inviteConfig({ surveyId: "" }));
    expect(ZWorkflowDefinition.safeParse(draft).success).toBe(true);
    expect(issues(ZWorkflowEnableDefinition.safeParse(draft)).join()).toMatch(/needs a survey/);
  });

  test("a step saved before distributions has no Link and still runs; the Link is never a Variable", () => {
    const { distributionId: _omitted, ...older } = inviteConfig();
    expect(issues(ZWorkflowEnableDefinition.safeParse(definition(older)))).toEqual([]);
    expect(
      ZWorkflowDefinition.safeParse(
        definition(inviteConfig({ distributionId: "#recall:payload.link/fallback:#" }))
      ).success
    ).toBe(false);
  });

  test("the survey is never a Variable", () => {
    const draft = definition(inviteConfig({ surveyId: "#recall:payload.survey/fallback:#" }));
    expect(ZWorkflowDefinition.safeParse(draft).success).toBe(false);
  });

  test("a link parameter key outside the fixed list is refused, pointing to Embedded Data", () => {
    const result = ZWorkflowDefinitionInputStrict.safeParse(
      definition(inviteConfig({ linkParameters: [{ key: "agent", value: "x" }] }))
    );
    // The node union nests it; API v3 and MCP relay the nested issues.
    expect(JSON.stringify(result.error?.issues)).toMatch(/belongs in embeddedData/);
  });

  test("each link parameter key once, and a prefill once per question", () => {
    const twice = definition(
      inviteConfig({
        linkParameters: [
          { key: "lang", value: "de" },
          { key: "lang", value: "en" },
        ],
      })
    );
    expect(issues(ZWorkflowDefinition.safeParse(twice)).join()).toMatch(/lang is used twice/);

    const prefillTwice = definition(
      inviteConfig({
        linkParameters: [
          { key: "prefill", questionId: "q1", value: "5" },
          { key: "prefill", questionId: "q1", value: "4" },
        ],
      })
    );
    expect(issues(ZWorkflowDefinition.safeParse(prefillTwice)).join()).toMatch(/q1 is prefilled twice/);

    const twoQuestions = definition(
      inviteConfig({
        linkParameters: [
          { key: "prefill", questionId: "q1", value: "5" },
          { key: "prefill", questionId: "q2", value: "4" },
        ],
      })
    );
    expect(ZWorkflowDefinition.safeParse(twoQuestions).success).toBe(true);
  });

  test("at most 30 link parameters, values of at most 2 KB, 1 to 3,650 days", () => {
    const params = Array.from({ length: 31 }, (_, index) => ({
      key: "prefill",
      questionId: `q${index.toString()}`,
      value: "x",
    }));
    expect(ZWorkflowDefinition.safeParse(definition(inviteConfig({ linkParameters: params }))).success).toBe(
      false
    );
    expect(
      ZWorkflowDefinition.safeParse(definition(inviteConfig({ externalReference: "x".repeat(2049) }))).success
    ).toBe(false);
    expect(
      ZWorkflowDefinition.safeParse(definition(inviteConfig({ externalReference: "x".repeat(2048) }))).success
    ).toBe(true);
    for (const days of [0, 3651]) {
      expect(
        ZWorkflowDefinition.safeParse(definition(inviteConfig({ expiry: { type: "afterDays", days } })))
          .success
      ).toBe(false);
    }
  });

  test("a picked date is an exact moment with an offset", () => {
    expect(
      ZWorkflowDefinition.safeParse(
        definition(inviteConfig({ expiry: { type: "onDate", date: "2026-12-31T23:59:00+01:00" } }))
      ).success
    ).toBe(true);
    expect(
      ZWorkflowDefinition.safeParse(
        definition(inviteConfig({ expiry: { type: "onDate", date: "2026-12-31" } }))
      ).success
    ).toBe(false);
  });

  test("API v3 and MCP refuse a misspelled setting, naming it", () => {
    const result = ZWorkflowDefinitionInputStrict.safeParse(
      definition({ ...inviteConfig(), externalRef: "x" })
    );
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/externalRef/);
  });
});

describe("create_invite Variables (enabling)", () => {
  test("a later step reads the step's link, invite ID, contact ID and created", () => {
    const body = JSON.stringify({
      link: "#recall:steps.invite.surveyInviteLink/fallback:#",
      id: "#recall:steps.invite.surveyInviteId/fallback:#",
      contact: "#recall:steps.invite.contactId/fallback:#",
      created: "#recall:steps.invite.isNewInvite/fallback:#",
    });
    expect(
      issues(ZWorkflowEnableDefinition.safeParse(definition(inviteConfig(), [httpAfter(body)])))
    ).toEqual([]);
  });

  test("a later step can't read an output the step's type doesn't give", () => {
    const body = JSON.stringify({ x: "#recall:steps.invite.body.id/fallback:#" });
    expect(
      issues(ZWorkflowEnableDefinition.safeParse(definition(inviteConfig(), [httpAfter(body)]))).join()
    ).toMatch(
      /create_invite step gives surveyInviteLink, surveyInviteId, contactId, contactEmail, isContactFound, isNewInvite, not body/
    );
  });

  test("a setting can't read a step that never runs before it, or a source the trigger lacks", () => {
    const fromLater = definition(
      inviteConfig({ externalReference: "#recall:steps.call.status/fallback:#" }),
      [httpAfter("{}")]
    );
    expect(issues(ZWorkflowEnableDefinition.safeParse(fromLater)).join()).toMatch(/never runs before/);

    const fromResponse = definition(inviteConfig({ externalReference: "#recall:response.q1/fallback:#" }));
    expect(issues(ZWorkflowEnableDefinition.safeParse(fromResponse)).join()).toMatch(/does not provide/);
  });

  test("a contact needs a value, and an expiry from a Variable needs a Variable", () => {
    const noContact = definition(inviteConfig({ contact: { by: "email", value: " " } }));
    expect(issues(ZWorkflowEnableDefinition.safeParse(noContact)).join()).toMatch(/no value to find it by/);

    const noVariable = definition(inviteConfig({ expiry: { type: "fromVariable", value: "tomorrow" } }));
    expect(issues(ZWorkflowEnableDefinition.safeParse(noVariable)).join()).toMatch(/inserts none/);
  });

  test("a bare question id (survey recall) is refused: it would go out as written", () => {
    const recall = definition(inviteConfig({ externalReference: "#recall:q1/fallback:#" }));
    expect(issues(ZWorkflowEnableDefinition.safeParse(recall)).join()).toMatch(/may only insert Variables/);
  });
});

describe("checkCreateInviteStepSurvey", () => {
  const node = (config: Record<string, unknown> = {}): TWorkflowCreateInviteActionNode =>
    ZWorkflowCreateInviteActionNode.parse(invite(inviteConfig(config)));

  const survey = (overrides: Partial<TWorkflowInviteSurveyFacts> = {}): TWorkflowInviteSurveyFacts => ({
    surveyId: otherSurveyId,
    status: "ok",
    fields: [
      { name: "agent", settable: true },
      { name: "segment", settable: false },
      { name: "source", settable: true },
    ],
    questionIds: ["q1"],
    links: [
      { id: linkId, status: "active" },
      { id: "cm9zr4mps000308l8link0002", status: "archived" },
    ],
    ...overrides,
  });

  const now = new Date("2026-12-04T12:00:00Z");
  const licensed = { isContactsEnabled: true, now };
  const codes = (problems: { code: string; configPath: string }[]) =>
    problems.map(({ code, configPath }) => `${code}@${configPath}`);

  test("a step on a link survey that takes all its values passes", () => {
    expect(checkCreateInviteStepSurvey(node(), survey(), licensed)).toEqual([]);
  });

  test("a missing, app, archived or restricted survey is refused on the survey setting", () => {
    expect(codes(checkCreateInviteStepSurvey(node(), null, licensed))).toEqual([
      "create_invite_survey_missing@surveyId",
    ]);
    for (const [status, code] of [
      ["not_found", "create_invite_survey_missing"],
      ["not_link", "create_invite_survey_not_link"],
      ["archived", "create_invite_survey_archived"],
      ["restricted", "create_invite_survey_restricted"],
    ] as const) {
      expect(codes(checkCreateInviteStepSurvey(node(), survey({ status }), licensed))).toEqual([
        `${code}@surveyId`,
      ]);
    }
  });

  test("the step needs a Link of its survey that isn't archived; a draft or paused one passes (ADR 0116)", () => {
    expect(codes(checkCreateInviteStepSurvey(node({ distributionId: "" }), survey(), licensed))).toEqual([
      "create_invite_distribution_missing@distributionId",
    ]);
    expect(
      codes(
        checkCreateInviteStepSurvey(node({ distributionId: "cm9zr4mps000308l8link0002" }), survey(), licensed)
      )
    ).toEqual(["create_invite_distribution_archived@distributionId"]);
    expect(
      codes(
        checkCreateInviteStepSurvey(node({ distributionId: "cm9zr4mps000408l8other001" }), survey(), licensed)
      )
    ).toEqual(["create_invite_distribution_unknown@distributionId"]);
    for (const status of ["draft", "paused"] as const) {
      expect(
        checkCreateInviteStepSurvey(node(), survey({ links: [{ id: linkId, status }] }), licensed)
      ).toEqual([]);
    }
  });

  test("while the survey's Links aren't known (the panel before they load), only a missing Link is refused", () => {
    expect(checkCreateInviteStepSurvey(node(), survey({ links: null }), licensed)).toEqual([]);
    expect(
      codes(checkCreateInviteStepSurvey(node({ distributionId: "" }), survey({ links: null }), licensed))
    ).toEqual(["create_invite_distribution_missing@distributionId"]);
  });

  test("an Embedded Data row for an undeclared or unsettable field is refused, naming the field", () => {
    const problems = checkCreateInviteStepSurvey(
      node({
        embeddedData: [
          { field: "Agent", value: "x" },
          { field: "segment", value: "x" },
          { field: "advisor", value: "x" },
        ],
      }),
      survey(),
      licensed
    );
    expect(codes(problems)).toEqual([
      "create_invite_field_locked@embeddedData.1.field",
      "create_invite_field_unknown@embeddedData.2.field",
    ]);
    expect(problems[1].message).toMatch(/"advisor"/);
  });

  test("a prefill of a question the survey doesn't have, and a key that is a field's name, are refused", () => {
    const problems = checkCreateInviteStepSurvey(
      node({
        linkParameters: [
          { key: "prefill", questionId: "q9", value: "5" },
          { key: "source", value: "email" },
          { key: "prefill", questionId: "q1", value: "5" },
        ],
      }),
      survey(),
      licensed
    );
    expect(codes(problems)).toEqual([
      "create_invite_prefill_question_unknown@linkParameters.0.questionId",
      "create_invite_link_parameter_is_field@linkParameters.1.key",
    ]);
  });

  test("a picked date that has passed is refused; a later one passes", () => {
    expect(
      codes(
        checkCreateInviteStepSurvey(
          node({ expiry: { type: "onDate", date: "2026-12-04T12:00:00Z" } }),
          survey(),
          licensed
        )
      )
    ).toEqual(["create_invite_expiry_passed@expiry.date"]);
    expect(
      checkCreateInviteStepSurvey(
        node({ expiry: { type: "onDate", date: "2026-12-04T12:00:01Z" } }),
        survey(),
        licensed
      )
    ).toEqual([]);
  });

  test("a contact without the contacts licence is refused; a step without one is not", () => {
    const unlicensed = { isContactsEnabled: false, now };
    expect(codes(checkCreateInviteStepSurvey(node(), survey(), unlicensed))).toEqual([
      "create_invite_contacts_not_entitled@contact",
    ]);
    expect(checkCreateInviteStepSurvey(node({ contact: null }), survey(), unlicensed)).toEqual([]);
  });
});

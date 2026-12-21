import { describe, expect, test } from "vitest";
import {
  ZWorkflowDefinitionInput,
  ZWorkflowDefinitionInputStrict,
  ZWorkflowEnableDefinition,
  ZWorkflowExecutableDefinition,
} from "../document";
import { type TWorkflowSendEmailActionConfig, ZWorkflowSendEmailActionConfig } from "./send-email";

const surveyId = "cm9zr4mps000008l8btfy1vtz";
const inviteSurveyId = "cm9zr4q7i000108l84gozfggr";

const baseConfig: TWorkflowSendEmailActionConfig = {
  from: "noreply@example.com",
  to: "jane@example.com",
  replyTo: [],
  subject: "How was your call?",
  body: "<p>Thanks for calling.</p>",
  attachResponseData: false,
};

const definitionWith = (config: Record<string, unknown>) => ({
  schemaVersion: 1,
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId, endingCardIds: [] },
  },
  nodes: [{ id: "email", type: "action", actionType: "send_email", config }],
  edges: [{ id: "trigger-email", source: "trigger", target: "email" }],
  entryNodeId: "trigger",
});

const executableIssues = (config: Record<string, unknown>): string[] => {
  const result = ZWorkflowExecutableDefinition.safeParse(definitionWith(config));
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

const variableRecipient = { type: "variable", ref: "response.email" };

describe("send_email recipient", () => {
  test("accepts a Variable recipient", () => {
    const parsed = ZWorkflowSendEmailActionConfig.parse({ ...baseConfig, to: variableRecipient });
    expect(parsed.to).toEqual(variableRecipient);
  });

  test("refuses saving a Variable recipient whose path is not a Variable path", () => {
    const result = ZWorkflowDefinitionInput.safeParse(
      definitionWith({ ...baseConfig, to: { type: "variable", ref: "q1" } })
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["nodes", 0, "config", "to", "ref"]);
  });
});

describe("a Response completed email", () => {
  test("may put the response's link behind a text", () => {
    expect(
      executableIssues({
        ...baseConfig,
        body: '<p><a href="#recall:response.responseLink/fallback:#">Open the response</a></p>',
      })
    ).toEqual([]);
  });

  test("may insert Variables in its subject, each one the email can see", () => {
    expect(
      executableIssues({ ...baseConfig, subject: "Feedback #recall:response.responseId/fallback:#" })
    ).toEqual([]);
    expect(
      executableIssues({ ...baseConfig, subject: "Order #recall:payload.order/fallback:#" })
    ).toHaveLength(1);
  });
});

describe("Embedded Data option names", () => {
  test("accepts includeEmbeddedData and the deprecated includeVariables, stored as written", () => {
    expect(ZWorkflowSendEmailActionConfig.parse({ ...baseConfig, includeEmbeddedData: true })).toMatchObject({
      includeEmbeddedData: true,
    });
    const legacy = ZWorkflowSendEmailActionConfig.parse({ ...baseConfig, includeVariables: true });
    expect(legacy).toMatchObject({ includeVariables: true });
    expect(legacy).not.toHaveProperty("includeEmbeddedData");
  });

  test("refuses both names together", () => {
    const result = ZWorkflowSendEmailActionConfig.safeParse({
      ...baseConfig,
      includeEmbeddedData: true,
      includeVariables: true,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/includeEmbeddedData.*includeVariables|not both/i);
  });
});

describe("fixed body for a Variable recipient", () => {
  test("Enable refuses a Variable in the body", () => {
    expect(
      executableIssues({
        ...baseConfig,
        to: variableRecipient,
        body: "<p>Hi #recall:response.name/fallback:there#</p>",
      }).join(" ")
    ).toMatch(/fixed/i);
  });

  test("Enable refuses a survey answer recalled in the body", () => {
    expect(
      executableIssues({
        ...baseConfig,
        to: variableRecipient,
        body: "<p>Hi #recall:q1/fallback:there#</p>",
      }).join(" ")
    ).toMatch(/fixed/i);
  });

  test("Enable refuses a Variable in the subject", () => {
    expect(
      executableIssues({
        ...baseConfig,
        to: variableRecipient,
        subject: "Hi #recall:response.name/fallback:there#",
      }).join(" ")
    ).toMatch(/fixed/i);
  });

  test("Enable refuses response data attached to the email", () => {
    expect(
      executableIssues({ ...baseConfig, to: variableRecipient, attachResponseData: true }).join(" ")
    ).toMatch(/attachResponseData/);
  });

  test("a literal recipient may still use Variables in the body", () => {
    expect(
      executableIssues({ ...baseConfig, body: "<p>Hi #recall:response.name/fallback:there#</p>" })
    ).toEqual([]);
  });

  test("a Webhook workflow may email the payload address with a fixed body", () => {
    const definition = {
      ...definitionWith({
        ...baseConfig,
        to: { type: "variable", ref: "payload.customer.email" },
        body: "<p>Thanks for calling.</p>",
      }),
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    };
    expect(ZWorkflowExecutableDefinition.safeParse(definition).error?.issues).toBeUndefined();
  });

  test("Enable checks the recipient Variable against the trigger's sources", () => {
    expect(
      executableIssues({ ...baseConfig, to: { type: "variable", ref: "payload.customer.email" } }).join(" ")
    ).toMatch(/does not provide/);
  });
});

describe("the Survey link chip is gone", () => {
  test("a definition that still sends surveyLink is refused for the unknown key", () => {
    expect(ZWorkflowSendEmailActionConfig.shape).not.toHaveProperty("surveyLink");
    const result = ZWorkflowDefinitionInputStrict.safeParse(
      definitionWith({ ...baseConfig, surveyLink: { surveyId: inviteSurveyId, embeddedData: [] } })
    );
    expect(result.error?.issues.map((issue) => [issue.code, issue.path.join(".")])).toEqual([
      ["unrecognized_keys", "nodes.0.config"],
    ]);
  });
});

/** Webhook trigger → steps in `order` (invite, http, email by default), each feeding the next. */
const inviteDefinition = ({
  email,
  linkParameters = [{ key: "lang", value: "#recall:payload.customer.language/fallback:#" }],
  order = ["invite", "http", "email"],
}: {
  email: Record<string, unknown>;
  linkParameters?: { key: string; value: string }[];
  order?: string[];
}) => {
  const nodes: Record<string, unknown> = {
    invite: {
      id: "invite",
      type: "action",
      actionType: "create_invite",
      config: {
        surveyId: inviteSurveyId,
        embeddedData: [],
        contact: null,
        onContactNotFound: "reject",
        externalReference: "",
        expiry: { type: "never" },
        linkParameters,
      },
    },
    http: {
      id: "http",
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
    },
    email: { id: "email", type: "action", actionType: "send_email", config: { ...baseConfig, ...email } },
  };
  const ids = ["trigger", ...order];
  return {
    schemaVersion: 1,
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: order.map((id) => nodes[id]),
    edges: ids.slice(1).map((id, index) => ({ id: `e${index}`, source: ids[index], target: id })),
    entryNodeId: "trigger",
  };
};

const enableIssues = (definition: unknown): { message: string; path: string }[] => {
  const result = ZWorkflowEnableDefinition.safeParse(definition);
  return result.success
    ? []
    : result.error.issues.map((issue) => ({ message: issue.message, path: issue.path.join(".") }));
};
const enableMessages = (definition: unknown): string[] =>
  enableIssues(definition).map((problem) => problem.message);

const payloadRecipient = { type: "variable", ref: "payload.customer.email" };
const linkToken = "#recall:steps.invite.surveyInviteLink/fallback:#";

describe("an invite link as a link's target", () => {
  test("a link whose target is an earlier Create invite step's link is accepted", () => {
    expect(
      enableIssues(
        inviteDefinition({ email: { body: `<p><a href="${linkToken}">Start the survey</a></p>` } })
      )
    ).toEqual([]);
  });

  test("an ordinary web link stays accepted", () => {
    expect(
      enableIssues(
        inviteDefinition({ email: { body: '<p><a href="https://example.com/help">Help</a></p>' } })
      )
    ).toEqual([]);
  });

  test.each([
    '<a title="x"href="#recall:payload.redirect/fallback:#">',
    "<a title='x'href='#recall:payload.redirect/fallback:#'>",
    '<a/href="#recall:payload.redirect/fallback:#">',
    '<a title=">" HREF=#recall:payload.redirect/fallback:#>',
    '<a title="x"href="#recall:payload.redirect/fallback:#" href="https://example.com">',
  ])("Enable refuses a payload destination in %s", (anchor) => {
    expect(enableMessages(inviteDefinition({ email: { body: `${anchor}Open</a>` } }))).toEqual([
      expect.stringMatching(/only a Create survey invite step's link or the response's link/i),
    ]);
  });

  test("Enable checks the anchor's own destination after an ignored nested form", () => {
    const body =
      '<form><form href="https://example.com"><a href="#recall:payload.redirect/fallback:#">Open</a></form>';
    expect(enableMessages(inviteDefinition({ email: { body } }))).toEqual([
      expect.stringMatching(/only a Create survey invite step's link or the response's link/i),
    ]);
  });

  test("another Variable as a link's target is refused", () => {
    const problems = enableIssues(
      inviteDefinition({ email: { body: '<p><a href="#recall:payload.redirect/fallback:#">Open</a></p>' } })
    );
    expect(problems.map((problem) => problem.path)).toEqual(["nodes.2.config.body"]);
    expect(problems[0].message).toMatch(/only a Create survey invite step's link or the response's link/i);
  });

  test("a step output that is not an invite link, or a survey answer, is refused as a target", () => {
    for (const target of ["#recall:steps.http.status/fallback:#", "#recall:q1/fallback:#"]) {
      expect(
        enableMessages(inviteDefinition({ email: { body: `<p><a href='${target}'>x</a></p>` } }))
      ).toEqual([expect.stringMatching(/only a Create survey invite step's link or the response's link/i)]);
    }
  });

  test("a target with anything around the Variable is refused", () => {
    for (const href of [`https://example.com/?next=${linkToken}`, `${linkToken}&lang=de`]) {
      expect(
        enableMessages(inviteDefinition({ email: { body: `<p><a href="${href}">Start</a></p>` } }))
      ).toEqual([expect.stringMatching(/nothing before or after/i)]);
    }
  });

  test("a target naming a step that doesn't exist, or one that runs after the email, is refused", () => {
    expect(
      enableMessages(
        inviteDefinition({
          email: { body: '<p><a href="#recall:steps.gone.surveyInviteLink/fallback:#">x</a></p>' },
        })
      )
    ).toEqual([expect.stringMatching(/never runs before this step/)]);

    expect(
      enableMessages(
        inviteDefinition({
          email: { body: `<p><a href="${linkToken}">Start</a></p>` },
          order: ["email", "http", "invite"],
        })
      )
    ).toEqual([expect.stringMatching(/never runs before this step/)]);
  });
});

describe("a fixed email may insert an invite link, and nothing else", () => {
  test("the link inserted with @ or behind a text is accepted in a fixed email", () => {
    expect(
      enableIssues(
        inviteDefinition({
          email: {
            to: payloadRecipient,
            body: `<p>Your survey: ${linkToken}</p><p><a href="${linkToken}">Start the survey</a></p>`,
          },
        })
      )
    ).toEqual([]);
  });

  test("a web address the author typed, as a link or a button, is accepted in a fixed email", () => {
    // Fixed text: whoever calls the Secret URL chooses neither the address nor its wording.
    expect(
      enableIssues(
        inviteDefinition({
          email: {
            to: payloadRecipient,
            body: `<p>Read <a href="https://example.com/guide">our guide</a>.</p><p><a data-button href="https://example.com/help">Get help</a></p><p>${linkToken}</p>`,
          },
        })
      )
    ).toEqual([]);
  });

  test("any other Variable in a fixed email's body is refused", () => {
    const problems = enableIssues(
      inviteDefinition({
        email: { to: payloadRecipient, body: `<p>Hi #recall:payload.name/fallback:# ${linkToken}</p>` },
      })
    );
    expect(problems.map((problem) => problem.path)).toEqual(["nodes.2.config.body"]);
    expect(problems[0].message).toMatch(/may insert a Create invite link and nothing else/);
  });

  test("a step's output in the invite's link parameters is refused, on the Create invite step", () => {
    const problems = enableIssues(
      inviteDefinition({
        email: { to: payloadRecipient, body: `<p>${linkToken}</p>` },
        linkParameters: [
          { key: "lang", value: "#recall:payload.customer.language/fallback:#" },
          { key: "source", value: "crm-#recall:steps.http.body.source/fallback:#" },
        ],
        order: ["http", "invite", "email"],
      })
    );
    expect(problems.map((problem) => problem.path)).toEqual(["nodes.1.config.linkParameters.1.value"]);
    expect(problems[0].message).toMatch(/fixed email.*no step's output/i);
  });

  test("the same parameters are fine when the link goes into an email to a fixed address", () => {
    expect(
      enableIssues(
        inviteDefinition({
          email: { body: `<p>${linkToken}</p>` },
          linkParameters: [{ key: "source", value: "#recall:steps.http.body.source/fallback:#" }],
          order: ["http", "invite", "email"],
        })
      )
    ).toEqual([]);
  });
});

describe("brand kit (ADR 0097)", () => {
  test("stores the step's brand kit, and saves a step without one for the server to fill in", () => {
    const brandKitId = "clxk3p7cd000108l2a1b2c3d4";
    expect(ZWorkflowSendEmailActionConfig.parse({ ...baseConfig, brandKitId })).toMatchObject({ brandKitId });
    expect(ZWorkflowSendEmailActionConfig.parse(baseConfig)).not.toHaveProperty("brandKitId");
  });

  test("refuses a brand kit id that is not an id", () => {
    const result = ZWorkflowDefinitionInputStrict.safeParse(
      definitionWith({ ...baseConfig, brandKitId: "../other kit" })
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["nodes", 0, "config", "brandKitId"]);
  });
});

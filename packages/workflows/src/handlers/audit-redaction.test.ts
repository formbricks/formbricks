import { describe, expect, test } from "vitest";
import { redactWorkflowDefinitionPII } from "./audit-redaction";

const MARKER = /^\[redacted:[0-9a-f]{12}]$/;

const sendEmailNode = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "send-email",
  type: "action" as const,
  actionType: "send_email" as const,
  config: {
    to: "recipient@example.com",
    from: "noreply@example.com",
    replyTo: ["support@example.com"],
    subject: "Thanks for your response",
    body: "Hi {{name}}, thanks!",
    attachResponseData: true,
    includeVariables: false,
    ...overrides,
  },
});

const definition = (nodes: unknown[]): Record<string, unknown> => ({
  schemaVersion: 1,
  trigger: { id: "trigger", type: "trigger", triggerType: "response.completed", config: { surveyId: "s_1" } },
  nodes,
  edges: [],
  entryNodeId: "trigger",
});

const redactConfig = (nodes: unknown[]): Record<string, unknown> =>
  (redactWorkflowDefinitionPII(definition(nodes)) as { nodes: { config: Record<string, unknown> }[] })
    .nodes[0].config;

describe("redactWorkflowDefinitionPII", () => {
  test("masks every send_email PII field with a value-stable marker", () => {
    const config = redactConfig([sendEmailNode()]);

    expect(config.to).toMatch(MARKER);
    expect(config.from).toMatch(MARKER);
    expect(config.subject).toMatch(MARKER);
    expect(config.body).toMatch(MARKER);
    expect(config.replyTo).toEqual([expect.stringMatching(MARKER)]);
  });

  test("keeps a Variable recipient's path readable, since it names where the address comes from", () => {
    const to = { type: "variable", ref: "payload.customer.email" };
    expect(redactConfig([sendEmailNode({ to })]).to).toEqual(to);
  });

  test("masks survey link Embedded Data values but keeps the survey and keys", () => {
    const config = redactConfig([
      sendEmailNode({
        surveyLink: { surveyId: "s_2", embeddedData: [{ key: "agent_id", value: "Ana Smith" }] },
      }),
    ]);
    const link = config.surveyLink as { surveyId: string; embeddedData: { key: string; value: string }[] };
    expect(link.surveyId).toBe("s_2");
    expect(link.embeddedData[0].key).toBe("agent_id");
    expect(link.embeddedData[0].value).toMatch(MARKER);
  });

  test("leaves non-PII config fields intact so behavioral changes still diff", () => {
    const config = redactConfig([sendEmailNode()]);

    expect(config.attachResponseData).toBe(true);
    expect(config.includeVariables).toBe(false);
  });

  test("does not contain any raw email after redaction (deep scan)", () => {
    const redacted = redactWorkflowDefinitionPII(definition([sendEmailNode()]));
    expect(JSON.stringify(redacted)).not.toContain("@example.com");
  });

  test("same value → same marker (an unchanged recipient produces no spurious diff)", () => {
    const a = redactConfig([sendEmailNode()]);
    const b = redactConfig([sendEmailNode()]);
    expect(a.to).toBe(b.to);
    expect(a.replyTo).toEqual(b.replyTo);
  });

  test("different value → different marker (a changed recipient surfaces as a change)", () => {
    const before = redactConfig([sendEmailNode({ to: "old@example.com" })]);
    const after = redactConfig([sendEmailNode({ to: "new@example.com" })]);
    expect(before.to).not.toBe(after.to);
  });

  test("replyTo marker changes when any array element changes", () => {
    const before = redactConfig([sendEmailNode({ replyTo: ["a@example.com", "b@example.com"] })]);
    const after = redactConfig([sendEmailNode({ replyTo: ["a@example.com", "c@example.com"] })]);
    expect(before.replyTo).not.toEqual(after.replyTo);
  });

  test("a keyed digest differs from the unkeyed one for the same value (HMAC, not plain sha256)", () => {
    const keyed = (
      redactWorkflowDefinitionPII(definition([sendEmailNode()]), "audit-secret") as {
        nodes: { config: Record<string, unknown> }[];
      }
    ).nodes[0].config;
    const unkeyed = redactConfig([sendEmailNode()]);

    // Same input, different secret → different marker, proving the digest is actually keyed.
    expect(keyed.to).toMatch(MARKER);
    expect(keyed.to).not.toBe(unkeyed.to);
    // Still value-stable under the same key, and still leaks no raw email.
    const keyedAgain = (
      redactWorkflowDefinitionPII(definition([sendEmailNode()]), "audit-secret") as {
        nodes: { config: Record<string, unknown> }[];
      }
    ).nodes[0].config;
    expect(keyed.to).toBe(keyedAgain.to);
    expect(String(keyed.to)).not.toContain("@example.com");
  });

  test("different keys produce different markers for the same value", () => {
    const withKeyA = (
      redactWorkflowDefinitionPII(definition([sendEmailNode()]), "key-a") as {
        nodes: { config: Record<string, unknown> }[];
      }
    ).nodes[0].config;
    const withKeyB = (
      redactWorkflowDefinitionPII(definition([sendEmailNode()]), "key-b") as {
        nodes: { config: Record<string, unknown> }[];
      }
    ).nodes[0].config;
    expect(withKeyA.to).not.toBe(withKeyB.to);
  });

  test("does not mutate the input definition", () => {
    const input = definition([sendEmailNode()]);
    redactWorkflowDefinitionPII(input);
    const node = (input.nodes as { config: { to: string } }[])[0];
    expect(node.config.to).toBe("recipient@example.com");
  });

  test("redacts only send_email action nodes, leaving other node types untouched", () => {
    const ifElse = {
      id: "branch",
      type: "if_else",
      config: { condition: { connector: "and", conditions: [] } },
    };
    const redacted = redactWorkflowDefinitionPII(definition([ifElse, sendEmailNode()])) as {
      nodes: Record<string, unknown>[];
    };

    expect(redacted.nodes[0]).toEqual(ifElse);
    expect((redacted.nodes[1] as { config: { to: string } }).config.to).toMatch(MARKER);
  });

  test("tolerates definitions without nodes and non-object inputs", () => {
    expect(redactWorkflowDefinitionPII({ schemaVersion: 1 })).toEqual({ schemaVersion: 1 });
    expect(redactWorkflowDefinitionPII(null)).toBeNull();
    expect(redactWorkflowDefinitionPII("nope")).toBe("nope");
  });
});

describe("redactWorkflowDefinitionPII on http_request", () => {
  const httpNode = (headers: unknown[]): Record<string, unknown> => ({
    id: "call",
    type: "action",
    actionType: "http_request",
    config: { method: "POST", url: "https://api.example.com/hook", queryParameters: [], headers, body: "{}" },
  });

  test("a secret header keeps only its name and whether it is set, even if a value slipped in", () => {
    const config = redactConfig([
      httpNode([{ name: "Authorization", secret: true, value: "Bearer leak", secretId: "sec_1" }]),
    ]);

    expect(config.headers).toEqual([{ name: "Authorization", secret: true, isSet: true }]);
  });

  test("plain header values are masked with a marker; the URL and names stay readable", () => {
    const config = redactConfig([httpNode([{ name: "X-Team", value: "growth" }])]);

    expect(config.url).toBe("https://api.example.com/hook");
    const [header] = config.headers as { name: string; value: string }[];
    expect(header.name).toBe("X-Team");
    expect(header.value).toMatch(MARKER);
  });
});

describe("redactWorkflowDefinitionPII on create_invite", () => {
  test("the step's values are hashed; the survey, field names, contact kind and keys stay readable", () => {
    const config = redactConfig([
      {
        id: "invite",
        type: "action",
        actionType: "create_invite",
        config: {
          surveyId: "s_2",
          embeddedData: [{ field: "agent", value: "J. Okafor" }],
          contact: { by: "email", value: "dana@example.com" },
          onContactNotFound: "reject",
          externalReference: "order-123",
          expiry: { type: "fromVariable", value: "#recall:payload.until/fallback:#" },
          linkParameters: [{ key: "utm_campaign", value: "winter" }],
        },
      },
    ]);

    expect(config.surveyId).toBe("s_2");
    const [row] = config.embeddedData as { field: string; value: string }[];
    expect(row.field).toBe("agent");
    expect(row.value).toMatch(MARKER);
    const contact = config.contact as { by: string; value: string };
    expect(contact.by).toBe("email");
    expect(contact.value).toMatch(MARKER);
    expect(config.externalReference).toMatch(MARKER);
    const [parameter] = config.linkParameters as { key: string; value: string }[];
    expect(parameter.key).toBe("utm_campaign");
    expect(parameter.value).toMatch(MARKER);
    expect(config.expiry).toEqual({ type: "fromVariable", value: "#recall:payload.until/fallback:#" });
  });
});

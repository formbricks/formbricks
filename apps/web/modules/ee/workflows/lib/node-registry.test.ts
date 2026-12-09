import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type {
  TWorkflowHttpRequestActionNode,
  TWorkflowIfElseNode,
  TWorkflowNode,
  TWorkflowResponseCompletedTriggerNode,
  TWorkflowSendEmailActionNode,
} from "@formbricks/workflows";
import { getNodeRegistryEntry, getNodeRegistryKind } from "./node-registry";

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${JSON.stringify(options)}` : key) as unknown as TFunction;

const triggerNode: TWorkflowResponseCompletedTriggerNode = {
  id: "trigger-1",
  type: "trigger",
  triggerType: "response.completed",
  config: { surveyId: "u9aohwvk1n3e0gms8p2q6lwt", endingCardIds: [] },
};

const triggerNodeWithEndings: TWorkflowResponseCompletedTriggerNode = {
  ...triggerNode,
  config: { surveyId: "u9aohwvk1n3e0gms8p2q6lwt", endingCardIds: ["ending-1", "ending-2"] },
};

const sendEmailNode: TWorkflowSendEmailActionNode = {
  id: "action-1",
  type: "action",
  actionType: "send_email",
  config: {
    to: "respondent@example.com",
    from: "team@example.com",
    replyTo: [],
    subject: "Subject",
    body: "Body",
    attachResponseData: false,
  },
};

const ifElseNode: TWorkflowIfElseNode = {
  id: "if-1",
  type: "if_else",
  config: { condition: { connector: "and", conditions: [] } },
} as unknown as TWorkflowIfElseNode;

describe("getNodeRegistryKind", () => {
  test.each([
    [triggerNode, "trigger:response.completed"],
    [sendEmailNode, "action:send_email"],
    [ifElseNode, "if_else"],
  ] as const)("maps node to its kind", (node, expectedKind) => {
    expect(getNodeRegistryKind(node)).toBe(expectedKind);
  });
});

describe("getNodeRegistryEntry", () => {
  test("trigger entry exposes title and summary", () => {
    const entry = getNodeRegistryEntry(triggerNode);
    expect(entry.category).toBe("trigger");
    expect(entry.icon).toBe("survey");
    expect(entry.title(triggerNode, t)).toBe("workspace.workflows.response_completed");
    expect(entry.summary(triggerNode, t)).toBe("workspace.workflows.trigger_summary_all_endings");
  });

  test("trigger summary includes ending-card count when configured", () => {
    const entry = getNodeRegistryEntry(triggerNodeWithEndings);
    expect(entry.summary(triggerNodeWithEndings, t)).toContain('"count":2');
  });

  test("send-email entry includes recipient in summary", () => {
    const entry = getNodeRegistryEntry(sendEmailNode);
    expect(entry.category).toBe("action");
    expect(entry.icon).toBe("email");
    expect(entry.title(sendEmailNode, t)).toBe("workspace.workflows.send_email");
    expect(entry.summary(sendEmailNode, t)).toContain("respondent@example.com");
  });

  test("send-email entry uses label override when present", () => {
    const labelled = { ...sendEmailNode, label: "Custom send" };
    expect(getNodeRegistryEntry(labelled).title(labelled, t)).toBe("Custom send");
  });

  test("send-email entry falls back to the unconfigured summary when `to` is blank", () => {
    const unconfigured = { ...sendEmailNode, config: { ...sendEmailNode.config, to: "" } };
    expect(getNodeRegistryEntry(unconfigured).summary(unconfigured, t)).toBe(
      "workspace.workflows.send_email_unconfigured"
    );
  });

  test("if-else entry exposes flow category + summary key", () => {
    const entry = getNodeRegistryEntry(ifElseNode);
    expect(entry.category).toBe("flow");
    expect(entry.icon).toBe("ifElse");
    expect(entry.title(ifElseNode, t)).toBe("workspace.workflows.if_else");
    expect(entry.summary(ifElseNode, t)).toBe("workspace.workflows.if_else_summary");
    expect(entry.ConfigForm).not.toBeNull();
  });

  test("if-else summary names a survey answer by its question, not its id", () => {
    const onAnswer = {
      ...ifElseNode,
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [
            {
              id: "c1",
              left: { path: "response.binvjg000r446q10" },
              operator: "includesAllOf",
              right: ["gold"],
            },
          ],
        },
      },
    } as unknown as TWorkflowIfElseNode;
    const labels = new Map([["response.binvjg000r446q10", "Which plan are you on?"]]);

    const summary = getNodeRegistryEntry(onAnswer).summary(onAnswer, t, labels);

    expect(summary).toContain("Which plan are you on?");
    expect(summary).not.toContain("binvjg000r446q10");
  });

  test("if-else card shows the step's own name when it has one", () => {
    const named = { ...ifElseNode, label: "Enterprise customer?" };
    expect(getNodeRegistryEntry(named).title(named, t)).toBe("Enterprise customer?");
  });

  test("webhook trigger entry has its own title, icon and panel", () => {
    const webhookTrigger = { id: "t", type: "trigger", triggerType: "webhook", config: {} } as const;
    const entry = getNodeRegistryEntry(webhookTrigger);
    expect(entry.icon).toBe("webhook");
    expect(entry.title(webhookTrigger, t)).toBe("workspace.workflows.webhook_trigger");
    expect(entry.summary(webhookTrigger, t)).toBe("workspace.workflows.webhook_trigger_summary");
    expect(entry.ConfigForm).not.toBeNull();
  });

  test("http-request summary says the method and target, or asks for a URL", () => {
    const httpNode = {
      id: "call",
      type: "action",
      actionType: "http_request",
      config: {
        method: "POST",
        url: "https://dl.acme.example/interactions",
        queryParameters: [],
        headers: [],
        responseMode: "wait",
        continueOnError: false,
      },
    } satisfies TWorkflowHttpRequestActionNode as TWorkflowHttpRequestActionNode;
    const entry = getNodeRegistryEntry(httpNode);
    expect(entry.icon).toBe("http");
    expect(entry.summary(httpNode, t)).toBe("POST dl.acme.example/interactions");
    const blank = { ...httpNode, config: { ...httpNode.config, url: "" } };
    expect(entry.summary(blank, t)).toBe("workspace.workflows.http_request_unconfigured");
  });

  test("send-email summary names a payload recipient the way the picker does", () => {
    const toVariable = {
      ...sendEmailNode,
      config: { ...sendEmailNode.config, to: { type: "variable" as const, ref: "payload.customer.email" } },
    };
    expect(getNodeRegistryEntry(toVariable).summary(toVariable, t)).toContain("@customer.email");
  });

  test("if-else summary says its first condition in words and how many more follow", () => {
    const node = {
      ...ifElseNode,
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [
            { id: "c1", left: { path: "payload.channel" }, operator: "equals", right: "call" },
            {
              id: "group-2",
              connector: "or",
              conditions: [
                { id: "c2", left: { path: "payload.resolved" }, operator: "equals", right: false },
                { id: "c3", left: { path: "payload.customer.tier" }, operator: "exists" },
              ],
            },
          ],
        },
      },
    } as TWorkflowIfElseNode;

    expect(getNodeRegistryEntry(node).summary(node, t)).toBe(
      'workspace.workflows.if_else_summary_more:{"condition":"workspace.workflows.if_else_operator_equals:{\\"variable\\":\\"channel\\",\\"value\\":\\"“call”\\"}","count":2}'
    );
  });

  test("if-else summary reads a value still to be filled in as an ellipsis, not its placeholder", () => {
    const node = {
      ...ifElseNode,
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [{ id: "c1", left: { path: "payload.channel" }, operator: "equals" }],
        },
      },
    } as unknown as TWorkflowIfElseNode;

    expect(getNodeRegistryEntry(node).summary(node, t)).toBe(
      'workspace.workflows.if_else_operator_equals:{"variable":"channel","value":"…"}'
    );
  });

  test("if-else summary for a single presence check has no count and no value", () => {
    const node = {
      ...ifElseNode,
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [{ id: "c1", left: { path: "steps.http-1.status" }, operator: "notExists" }],
        },
      },
    } as TWorkflowIfElseNode;

    expect(getNodeRegistryEntry(node).summary(node, t)).toBe(
      'workspace.workflows.if_else_operator_not_exists:{"variable":"status"}'
    );
  });

  test("schedule trigger card reads as its schedule and time zone", () => {
    const node = {
      id: "trigger",
      type: "trigger",
      triggerType: "schedule",
      config: { timeZone: "Europe/Berlin", schedule: { type: "every_n_minutes", minutes: 15 } },
    } as unknown as TWorkflowNode;
    const entry = getNodeRegistryEntry(node);

    expect(entry.icon).toBe("schedule");
    expect(entry.title(node, t)).toBe("workspace.workflows.schedule_trigger");
    expect(entry.summary(node, t)).toBe(
      'workspace.workflows.schedule_summary_every_n_minutes:{"minutes":15} · Europe/Berlin'
    );
  });

  test("schedule trigger card names its days in the user's locale", () => {
    const node = {
      id: "trigger",
      type: "trigger",
      triggerType: "schedule",
      config: { timeZone: "Europe/Berlin", schedule: { type: "days_of_week", days: ["mon"], time: "08:00" } },
    } as unknown as TWorkflowNode;

    expect(getNodeRegistryEntry(node).summary(node, t, undefined, "de-DE")).toContain('"days":"Mo"');
  });

  describe("create-invite card", () => {
    const inviteNode = (config: Record<string, unknown>) =>
      ({
        id: "invite-1",
        type: "action",
        actionType: "create_invite",
        config: { surveyId: "u9aohwvk1n3e0gms8p2q6lwt", expiry: { type: "never" }, ...config },
      }) as unknown as TWorkflowNode;

    test("says what the step does until a survey is picked", () => {
      const node = inviteNode({ surveyId: "" });
      expect(getNodeRegistryEntry(node).summary(node, t)).toBe(
        "workspace.workflows.create_invite_description"
      );
    });

    test.each([
      [{ type: "afterDays", days: 14 }, 'workspace.workflows.create_invite_summary_after_days:{"count":14}'],
      [{ type: "never" }, "workspace.workflows.create_invite_summary_never"],
      [{ type: "onDate", value: "2027-01-01" }, "workspace.workflows.create_invite_summary_on_date"],
    ])("reads as when the invite expires (%j)", (expiry, expected) => {
      const node = inviteNode({ expiry });
      expect(getNodeRegistryEntry(node).summary(node, t)).toBe(expected);
    });

    test("shows the step's own name when it has one", () => {
      const node = { ...inviteNode({}), label: "Invite to NPS" } as TWorkflowNode;
      expect(getNodeRegistryEntry(node).title(node, t)).toBe("Invite to NPS");
      const unnamed = inviteNode({});
      expect(getNodeRegistryEntry(unnamed).title(unnamed, t)).toBe("workspace.workflows.create_invite");
    });
  });

  test("filter card reads as its condition, or what a filter does while it has none", () => {
    const empty = { ...ifElseNode, id: "filter-1", type: "filter" } as unknown as TWorkflowNode;
    const entry = getNodeRegistryEntry(empty);
    expect(entry.icon).toBe("filter");
    expect(entry.title(empty, t)).toBe("workspace.workflows.filter");
    expect(entry.summary(empty, t)).toBe("workspace.workflows.filter_summary");

    const onChannel = {
      ...empty,
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [{ id: "c1", left: { path: "steps.http-1.status" }, operator: "notExists" }],
        },
      },
    } as unknown as TWorkflowNode;
    expect(entry.summary(onChannel, t)).toBe(
      'workspace.workflows.if_else_operator_not_exists:{"variable":"status"}'
    );
  });

  test("switch card names the Variable it routes on and how many cases it has", () => {
    const node = {
      id: "switch-1",
      type: "switch",
      config: {
        left: { path: "payload.customer.tier" },
        cases: [
          { id: "gold", name: "Gold", operator: "equals", right: "gold" },
          { id: "silver", name: "Silver", operator: "equals", right: "silver" },
        ],
      },
    } as unknown as TWorkflowNode;
    const entry = getNodeRegistryEntry(node);

    expect(entry.title(node, t)).toBe("workspace.workflows.switch");
    expect(entry.summary(node, t)).toBe(
      'workspace.workflows.switch_summary:{"variable":"customer.tier","count":2}'
    );
  });

  test("a card's summary stays empty, never wrong, when handed a node of another kind", () => {
    for (const kind of [triggerNode, sendEmailNode] as TWorkflowNode[]) {
      const other = kind === triggerNode ? sendEmailNode : triggerNode;
      expect(getNodeRegistryEntry(kind).summary(other, t)).toBe("");
    }
  });
});

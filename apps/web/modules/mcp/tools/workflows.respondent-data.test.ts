import {
  RUN_ID,
  WORKFLOW_ID,
  WORKSPACE_ID,
  authInfo,
  createToolServer,
  runsOnlyGrantAuthInfo,
  sessionAuthInfo,
} from "./__mocks__/workflows-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden, successListResponse, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { buildWorkflowApiContext, workflowsHandlers } from "@/app/api/v3/workflows/lib/context";
import { toolResult, toolResultText } from "./__fixtures__/tool-result";
import { elicitingOAuthContext } from "./test-utils";
import { withoutRespondentData, withoutRespondentDataInWorkflows } from "./workflows";

// The registered inputSchema is a Standard Schema; only these two members are read here.
type ZodObjectLike = { description?: string; safeParse: (value: unknown) => { success: boolean } };

/**
 * A create_workflow payload that passes the v3 contract in full — cuid2 ids, a trigger, and a graph whose
 * single edge connects the trigger to a real action node. Needed so a strictness assertion can isolate the
 * unknown key as the only reason for rejection.
 */
const VALID_CREATE_WORKFLOW_INPUT = {
  workspaceId: "cm9zr4mps000008l8btfy1vtz",
  name: "Notify team",
  definition: {
    schemaVersion: 1,
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "cm9zr4q7i000108l84gozfggr", endingCardIds: [] },
    },
    nodes: [
      {
        id: "send-email",
        type: "action",
        actionType: "send_email",
        config: {
          from: "noreply@example.com",
          to: "support@example.com",
          replyTo: ["support@example.com"],
          subject: "Thanks",
          body: "Thanks for your response.",
          attachResponseData: true,
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger", target: "send-email" }],
    entryNodeId: "trigger",
  },
};

describe("create_workflow advertised input schema", () => {
  /**
   * `ZMcpCreateWorkflowInput` is the one MCP schema that deliberately does NOT append `.strict()`: its
   * base (`ZCreateWorkflowInput`) is already a `z.strictObject`, and Zod 4's `.strict()` returns a clone
   * that drops `.describe()`. Appending it for consistency with the sibling schemas would keep validation
   * identical while silently deleting the contract's own description from `tools/list` — a loss nothing
   * else here would catch, since a strictness assertion passes either way.
   */
  test("carries the contract description and still rejects unknown keys", () => {
    const { tools } = createToolServer();
    const schema = tools.get("create_workflow")!.config.inputSchema as ZodObjectLike;

    expect(schema.description).toBe("Creates a draft workflow.");

    // A fully valid payload first, so the rejection below can only be caused by the unknown key. An
    // earlier version passed `{ workspaceId: "abc", name: "x", definition: {} }` — three separate
    // validation failures — and so would have passed with strictness removed entirely.
    expect(schema.safeParse(VALID_CREATE_WORKFLOW_INPUT).success).toBe(true);
    expect(schema.safeParse({ ...VALID_CREATE_WORKFLOW_INPUT, bogus: 1 }).success).toBe(false);
  });
});

describe("delete_workflow confirmation", () => {
  const input = { workflowId: WORKFLOW_ID };

  test("asks the user instead of deleting when called without confirm", async () => {
    const { tools } = createToolServer();

    const result = (await tools.get("delete_workflow")!.handler(input, { http: { authInfo } })) as Record<
      string,
      unknown
    >;

    expect(result.resultType).toBe("input_required");
    expect(workflowsHandlers.delete).not.toHaveBeenCalled();
  });

  test("a model-asserted confirm does not delete when the client can ask the user", async () => {
    const { tools } = createToolServer();

    const result = (await tools
      .get("delete_workflow")!
      .handler({ ...input, confirm: true }, elicitingOAuthContext(authInfo))) as Record<string, unknown>;

    expect(result.resultType).toBe("input_required");
    expect(workflowsHandlers.delete).not.toHaveBeenCalled();
  });
});

describe("a Switch step through MCP (ENG-7157)", () => {
  const routing = (caseCount: number) => {
    const [emailNode] = VALID_CREATE_WORKFLOW_INPUT.definition.nodes;
    const cases = Array.from({ length: caseCount }, (_, index) => ({
      id: `case-${index}`,
      name: `Case ${index + 1}`,
      operator: "equals",
      right: `tier-${index}`,
    }));
    return {
      ...VALID_CREATE_WORKFLOW_INPUT.definition,
      nodes: [
        { id: "route", type: "switch", config: { left: { path: "response.tier" }, cases } },
        { ...emailNode, id: "first-case-email" },
      ],
      edges: [
        { id: "e1", source: VALID_CREATE_WORKFLOW_INPUT.definition.trigger.id, target: "route" },
        { id: "e2", source: "route", target: "first-case-email", sourceHandle: "case-0" },
      ],
    };
  };

  test("create_workflow and patch_workflow take a Switch with 2 to 10 cases", () => {
    const { tools } = createToolServer();
    const create = tools.get("create_workflow")!.config.inputSchema as z.ZodType;
    const patch = tools.get("patch_workflow")!.config.inputSchema as z.ZodType;

    expect(create.safeParse({ ...VALID_CREATE_WORKFLOW_INPUT, definition: routing(10) }).success).toBe(true);
    expect(patch.safeParse({ workflowId: WORKFLOW_ID, data: { definition: routing(2) } }).success).toBe(true);
    const overLimit = create.safeParse({ ...VALID_CREATE_WORKFLOW_INPUT, definition: routing(11) });
    expect(JSON.stringify(overLimit.error?.issues)).toMatch(/at most 10 cases/);
  });
});

describe("create_workflow save-time limits (ENG-7176)", () => {
  test("refuses a definition with more than 25 steps before it reaches the handler", () => {
    const { tools } = createToolServer();
    const schema = tools.get("create_workflow")!.config.inputSchema as ZodObjectLike;
    const [emailNode] = VALID_CREATE_WORKFLOW_INPUT.definition.nodes;
    const nodes = Array.from({ length: 26 }, (_, index) => ({ ...emailNode, id: `email-${index}` }));
    const edges = nodes.map((node, index) => ({
      id: `edge-${index}`,
      source: index === 0 ? "trigger" : `email-${index - 1}`,
      target: node.id,
    }));
    const definition = { ...VALID_CREATE_WORKFLOW_INPUT.definition, nodes, edges };

    expect(schema.safeParse({ ...VALID_CREATE_WORKFLOW_INPUT, definition }).success).toBe(false);
    expect(
      schema.safeParse({
        ...VALID_CREATE_WORKFLOW_INPUT,
        definition: { ...definition, nodes: nodes.slice(0, 25), edges: edges.slice(0, 25) },
      }).success
    ).toBe(true);
  });
});

describe("list_workflow_runs without Responses: Read", () => {
  const runs = [
    { id: "run_1", status: "failed", responseId: "resp_1", error: "550 mailbox a@b.c unavailable" },
    { id: "run_2", status: "succeeded", responseId: "resp_2", error: null },
  ];
  const callWith = async (callerAuthInfo: unknown) => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.listRuns).mockResolvedValue(
      successListResponse(runs, { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );
    return tools
      .get("list_workflow_runs")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20 }, { http: { authInfo: callerAuthInfo } });
  };

  // A run's error text can quote what a failed step sent, as `get_workflow_run` leaves out.
  test("leaves each run's error out for a grant without Responses: Read", async () => {
    // The token holds responses:read: only the grant can leave the errors out.
    const result = await callWith(runsOnlyGrantAuthInfo);

    const redacted = runs.map((run) => ({ ...run, error: null }));
    expect((result.structuredContent as { data: unknown }).data).toEqual(redacted);
    expect(JSON.parse(result.content[0].text).data).toEqual(redacted);
  });

  test("returns each run's error when both the token and the grant give Responses: Read", async () => {
    const result = await callWith(sessionAuthInfo);

    expect((result.structuredContent as { data: unknown }).data).toEqual(runs);
  });
});

/**
 * A workflow embeds its latest run, whose error can quote what a failed step sent — the same leak
 * `get_workflow_run` closes, reached through a tool that declares only Workflows.
 */
describe("workflow lastRun without Responses: Read", () => {
  const workflow = {
    id: WORKFLOW_ID,
    name: "Notify",
    status: "enabled",
    lastRun: { id: RUN_ID, status: "failed", error: "550 mailbox a@b.c unavailable" },
  };
  const redacted = { ...workflow, lastRun: { ...workflow.lastRun, error: null } };
  const other = { id: "wf9999999999999999999999ab", name: "Other", lastRun: null };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(buildWorkflowApiContext).mockReturnValue({ __ctx: true } as unknown as ReturnType<
      typeof buildWorkflowApiContext
    >);
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
    vi.mocked(buildV3AuditLog).mockReturnValue({ status: "failure" } as unknown as TV3AuditLog);
  });

  // A session user's token holding `responses:read`, under a grant at Workflows and Workflow runs: Read
  // and nothing of Responses: the grant alone leaves the error out.
  const workflowsOnly = {
    ...sessionAuthInfo,
    extra: {
      ...sessionAuthInfo.extra,
      grant: { access: "all", permissions: { workflows: "read", workflowRuns: "read" } },
    },
  };

  test("get_workflow sets lastRun.error to null for a grant without Responses: Read", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.get).mockResolvedValue(successResponse(workflow, { requestId: "req_tool" }));

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo: workflowsOnly } });

    expect(result.structuredContent).toEqual({ data: redacted, requestId: "req_tool" });
    expect(JSON.parse(result.content[0].text)).toEqual({ data: redacted, requestId: "req_tool" });
  });

  test("list_workflows sets each lastRun.error to null, leaving a workflow without a run alone", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.list).mockResolvedValue(
      successListResponse([workflow, other], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    const result = await tools
      .get("list_workflows")!
      .handler({ workspaceId: WORKSPACE_ID, limit: 20 }, { http: { authInfo: workflowsOnly } });

    expect((result.structuredContent as { data: unknown }).data).toEqual([redacted, other]);
    expect(JSON.parse(result.content[0].text).data).toEqual([redacted, other]);
  });

  test("a mutation's workflow keeps lastRun.error only for a caller with Responses: Read", async () => {
    const { tools } = createToolServer();
    const caller = (callerAuth: unknown) =>
      tools.get("enable_workflow")!.handler({ workflowId: WORKFLOW_ID }, { http: { authInfo: callerAuth } });
    // A fresh Response per call: a body can only be read once.
    vi.mocked(workflowsHandlers.enable).mockImplementation(() =>
      Promise.resolve(successResponse(workflow, { requestId: "req_tool" }))
    );

    expect((await caller(authInfo)).structuredContent).toEqual({ data: redacted, requestId: "req_tool" });
    expect(
      (await caller({ ...authInfo, scopes: ["workflows:read", "workflows:write", "responses:read"] }))
        .structuredContent
    ).toEqual({ data: workflow, requestId: "req_tool" });
  });

  test("returns the workflow whole when both the token and the grant give Responses: Read", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.get).mockResolvedValue(successResponse(workflow, { requestId: "req_tool" }));

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo: sessionAuthInfo } });

    expect(result.structuredContent).toEqual({ data: workflow, requestId: "req_tool" });
  });

  test("passes an error through untouched", async () => {
    const { tools } = createToolServer();
    vi.mocked(workflowsHandlers.get).mockResolvedValue(
      problemForbidden("req_tool", "You are not authorized to access this resource")
    );

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo: workflowsOnly } });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { status: 403 } });
    // The operation's refusal, not the guard's: the grant reaches the tool.
    expect(workflowsHandlers.get).toHaveBeenCalledTimes(1);
  });

  // The grant is what lets these tools run at all: without Workflows: Read they are refused before the
  // handler, so the tests above exercise the redaction rather than a guard refusal.
  test("refuses a grant without Workflows: Read before the handler", async () => {
    const { tools } = createToolServer();
    const noWorkflows = {
      ...workflowsOnly,
      extra: { ...workflowsOnly.extra, grant: { access: "all", permissions: { workflowRuns: "read" } } },
    };

    const result = await tools
      .get("get_workflow")!
      .handler({ workflowId: WORKFLOW_ID }, { http: { authInfo: noWorkflows } });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain("Workflows: Read");
    expect(workflowsHandlers.get).not.toHaveBeenCalled();
  });
});

describe("withoutRespondentDataInWorkflows", () => {
  test("leaves a result that carries no workflow as it is", () => {
    const empty = toolResult({ requestId: "r" });
    expect(withoutRespondentDataInWorkflows(empty as never)).toBe(empty);
    const listed = toolResult({ data: [1, 2], requestId: "r" });
    expect(withoutRespondentDataInWorkflows(listed as never)).toBe(listed);
  });

  test("redacts the single-workflow and list shapes, leaving other fields and shapes alone", () => {
    const single = withoutRespondentDataInWorkflows(
      toolResult({
        data: { id: "w", name: "n", lastRun: { status: "failed", error: "550 a@b.c" } },
        requestId: "r",
      })
    );
    expect(single.structuredContent).toEqual({
      data: { id: "w", name: "n", lastRun: { status: "failed", error: null } },
      requestId: "r",
    });
    expect(toolResultText(single)).toEqual(single.structuredContent);

    const list = withoutRespondentDataInWorkflows(
      toolResult({
        data: [
          { id: "w", lastRun: { error: "x" } },
          { id: "v", lastRun: null },
        ],
        requestId: "r",
      })
    );
    expect(list.structuredContent).toEqual({
      data: [
        { id: "w", lastRun: { error: null } },
        { id: "v", lastRun: null },
      ],
      requestId: "r",
    });
  });

  test("passes an error result through untouched", () => {
    const error = { isError: true, structuredContent: { data: { lastRun: { error: "x" } } }, content: [] };
    expect(withoutRespondentDataInWorkflows(error as never)).toBe(error);
  });
});

describe("withoutRespondentData", () => {
  test("leaves a result without a run object as it is", () => {
    const empty = toolResult({ requestId: "r" });
    expect(withoutRespondentData(empty as never)).toBe(empty);
    const listed = toolResult({ data: [1, 2], requestId: "r" });
    expect(withoutRespondentData(listed as never)).toBe(listed);
  });

  test("keeps logs it can't read as they are, and a queued run's missing logs", () => {
    const result = withoutRespondentData(toolResult({ data: { logs: ["odd"], data: { a: 1 } } }));
    expect(result.structuredContent).toEqual({
      data: { logs: ["odd"], data: null, triggerPayload: null, error: null },
    });
    const queued = withoutRespondentData(toolResult({ data: { triggerPayload: { a: 1 } } }));
    expect(queued.structuredContent).toEqual({
      data: { triggerPayload: null, data: null, logs: undefined, error: null },
    });
  });
});

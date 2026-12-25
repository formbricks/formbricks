import {
  API_KEY_AUTH,
  CONFIG,
  type ScopeErrorContent,
  asHandler,
  asServer,
  authInfoWithScopes,
  createToolServer,
} from "./__mocks__/guard-permissions-setup";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, test, vi } from "vitest";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { registerMcpTool } from "./guard-permissions";

describe("registerMcpTool", () => {
  test("registers the tool under its name with the config untouched", () => {
    const { server, tools } = createToolServer();

    registerMcpTool(
      asServer(server),
      "do_thing",
      CONFIG,
      [{ permission: "surveys", level: "write" }],
      asHandler(vi.fn())
    );

    expect(server.registerTool).toHaveBeenCalledTimes(1);
    expect(server.registerTool.mock.calls[0][0]).toBe("do_thing");
    expect(tools.get("do_thing")?.config).toBe(CONFIG);
  });

  test("runs the handler and returns its result when the token holds every required scope", async () => {
    const { server, tools } = createToolServer();
    const handlerResult = { structuredContent: { ok: true } } as unknown as CallToolResult;
    const handler = vi.fn().mockResolvedValue(handlerResult);
    registerMcpTool(
      asServer(server),
      "do_thing",
      CONFIG,
      [
        { permission: "surveys", level: "read" },
        { permission: "creatives", level: "write" },
      ],
      asHandler(handler)
    );

    const input = { a: 1 };
    const ctx = { http: { authInfo: authInfoWithScopes(["surveys:read", "surveys:write"]) } };
    const result = await tools.get("do_thing")!.handler(input, ctx);

    expect(handler).toHaveBeenCalledWith(input, ctx);
    expect(result).toBe(handlerResult);
  });

  test("blocks the handler with a 403 insufficient-scope result when a required scope is missing", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn();
    registerMcpTool(
      asServer(server),
      "do_thing",
      CONFIG,
      [{ permission: "surveys", level: "write" }],
      asHandler(handler)
    );

    const result = await tools
      .get("do_thing")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["surveys:read"], "req_denied") } });

    expect(handler).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((result.structuredContent as ScopeErrorContent).error).toMatchObject({
      status: 403,
      code: "forbidden",
      // The permission and the missing scope must be in the body: this result reaches the client as a
      // JSON-RPC payload with no headers, so the WWW-Authenticate challenge cannot tell it what to
      // re-authorize for.
      detail:
        "Not permitted: the user's grant to this MCP client can't include Surveys: Write, because its OAuth token lacks the scope surveys:write. Ask the user to reconnect the client and give it this access.",
      requestId: "req_denied",
    });
  });

  test("denies when the token holds the scope of only some of the declared permissions", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn();
    registerMcpTool(
      asServer(server),
      "read_chart",
      CONFIG,
      [
        { permission: "charts", level: "read" },
        { permission: "feedbackRecords", level: "read" },
      ],
      asHandler(handler)
    );

    const result = await tools
      .get("read_chart")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["dashboards:read"]) } });

    expect(handler).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    // Names what the token lacks, not what it already holds.
    expect((result.structuredContent as ScopeErrorContent).error.detail).toBe(
      "Not permitted: the user's grant to this MCP client can't include Feedback records: Read, because its OAuth token lacks the scope feedbackRecords:read. Ask the user to reconnect the client and give it this access."
    );
  });

  test("names a scope once when two declared permissions share a scope family", async () => {
    const { server, tools } = createToolServer();
    registerMcpTool(
      asServer(server),
      "do_thing",
      CONFIG,
      [
        { permission: "surveys", level: "read" },
        { permission: "surveyStyling", level: "read" },
      ],
      asHandler(vi.fn())
    );

    const result = await tools
      .get("do_thing")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["responses:read"]) } });

    expect((result.structuredContent as ScopeErrorContent).error.detail).toBe(
      "Not permitted: the user's grant to this MCP client can't include Surveys: Read and Survey styling: Read, because its OAuth token lacks the scope surveys:read. Ask the user to reconnect the client and give it this access."
    );
  });

  test("allows an any-of tool when the token holds the scope of one listed permission", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn().mockResolvedValue({ structuredContent: {} });
    registerMcpTool(
      asServer(server),
      "discover",
      CONFIG,
      {
        anyOf: [
          { permission: "surveys", level: "read" },
          { permission: "dashboards", level: "read" },
        ],
      },
      asHandler(handler)
    );

    await tools.get("discover")!.handler({}, { http: { authInfo: authInfoWithScopes(["dashboards:read"]) } });
    const refused = await tools
      .get("discover")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["responses:read"]) } });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(refused.isError).toBe(true);
    expect((refused.structuredContent as ScopeErrorContent).error.detail).toBe(
      "Not permitted: the user's grant to this MCP client can't include any of Surveys: Read, Dashboards: Read, because its OAuth token lacks every one of the scopes surveys:read dashboards:read. Ask the user to reconnect the client and give it this access."
    );
  });

  test("gates an input-dependent tool on the permissions its input selects", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn().mockResolvedValue({ structuredContent: {} });
    registerMcpTool(
      asServer(server),
      "read_data",
      CONFIG,
      {
        byInput: (input) =>
          (input as { viaDashboard?: boolean }).viaDashboard
            ? [{ permission: "dashboards", level: "read" }]
            : [
                { permission: "charts", level: "read" },
                { permission: "feedbackRecords", level: "read" },
              ],
      },
      asHandler(handler)
    );
    const ctx = { http: { authInfo: authInfoWithScopes(["dashboards:read"]) } };

    await tools.get("read_data")!.handler({ viaDashboard: true }, ctx);
    const refused = await tools.get("read_data")!.handler({ viaDashboard: false }, ctx);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(refused.isError).toBe(true);
  });

  test("refuses an input-dependent tool whose input selects no permission — it never gates on nothing", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn();
    registerMcpTool(
      asServer(server),
      "read_data",
      CONFIG,
      { byInput: () => [] as unknown as [{ permission: "charts"; level: "read" }] },
      asHandler(handler)
    );

    const result = await tools
      .get("read_data")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["dashboards:read", "feedbackRecords:read"]) } });

    expect(handler).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((result.structuredContent as ScopeErrorContent).error).toMatchObject({ status: 403 });
  });
});

/**
 * A tool joins the grant through the permissions it declares, so a tool that declares none — or one the
 * registry does not offer — must not register at all. The types already refuse these; the casts below
 * stand for what the types cannot see (a computed list, an `as` at the call site).
 */
describe("registerMcpTool — refusing a tool without a valid permission", () => {
  test.each([
    ["no permission", []],
    ["an empty any-of", { anyOf: [] }],
    ["No access as the minimum level", [{ permission: "surveys", level: "none" }]],
    ["a level the permission does not offer", [{ permission: "workflowRuns", level: "write" }]],
    ["an unknown permission", [{ permission: "everything", level: "read" }]],
    [
      "one invalid permission among valid ones",
      [
        { permission: "surveys", level: "read" },
        { permission: "feedbackDatasets", level: "write" },
      ],
    ],
  ])("throws on %s and registers nothing", (_case, permissions) => {
    const { server } = createToolServer();

    expect(() =>
      registerMcpTool(asServer(server), "bad_tool", CONFIG, permissions as never, asHandler(vi.fn()))
    ).toThrow(/bad_tool/);
    expect(server.registerTool).not.toHaveBeenCalled();
  });
});

/**
 * ENG-2872. The gate runs before the tool's own audit runner, so a read-only credential reaching for a
 * mutation used to leave no trace — the one attempt an audit trail exists to show. These pin that a
 * refused mutation is written down as a failure attributed to the caller, and that nothing else is.
 */
describe("registerMcpTool — auditing refused mutations", () => {
  const AUDITED = {
    ...CONFIG,
    audit: { action: "deleted", targetType: "response", targetIdArg: "responseId" },
  } as const;

  test("audits a refused mutation as a failed attempt by the actor, against the id it named", async () => {
    const { server, tools } = createToolServer();
    registerMcpTool(
      asServer(server),
      "delete_response",
      AUDITED,
      [{ permission: "responses", level: "write" }],
      asHandler(vi.fn())
    );

    const result = await tools
      .get("delete_response")!
      .handler(
        { responseId: "clres00000000000000000001", confirm: true },
        { http: { authInfo: authInfoWithScopes(["responses:read"], "req_probe", API_KEY_AUTH) } }
      );

    expect(result.isError).toBe(true);
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      API_KEY_AUTH,
      "deleted",
      "response",
      "https://app.test/api/mcp"
    );
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).toMatchObject({
      status: "failure",
      eventId: "req_probe",
      targetId: "clres00000000000000000001",
    });
  });

  test("records no target for a refused creation, even when the input names an existing id", async () => {
    const { server, tools } = createToolServer();
    const created = { ...CONFIG, audit: { action: "created", targetType: "workflow" } } as const;
    registerMcpTool(
      asServer(server),
      "duplicate_workflow",
      created,
      [{ permission: "workflows", level: "write" }],
      asHandler(vi.fn())
    );

    await tools
      .get("duplicate_workflow")!
      .handler(
        { workflowId: "clwf000000000000000000001" },
        { http: { authInfo: authInfoWithScopes(["workflows:read"], "req_dup", API_KEY_AUTH) } }
      );

    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    // The id in the input is the source being copied, not something that was created.
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).not.toHaveProperty("targetId");
  });

  test("audits nothing when the refused tool declares no audit — reads are not attempts", async () => {
    const { server, tools } = createToolServer();
    registerMcpTool(
      asServer(server),
      "list_responses",
      CONFIG,
      [{ permission: "responses", level: "read" }],
      asHandler(vi.fn())
    );

    await tools
      .get("list_responses")!
      .handler({}, { http: { authInfo: authInfoWithScopes(["surveys:read"], "req_read", API_KEY_AUTH) } });

    expect(buildV3AuditLog).not.toHaveBeenCalled();
    expect(queueV3AuditLog).not.toHaveBeenCalled();
  });

  test("audits nothing when the scope check passes — the tool's own runner records the outcome", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn().mockResolvedValue({ structuredContent: {} });
    registerMcpTool(
      asServer(server),
      "delete_response",
      AUDITED,
      [{ permission: "responses", level: "write" }],
      asHandler(handler)
    );

    await tools
      .get("delete_response")!
      .handler(
        { responseId: "x" },
        { http: { authInfo: authInfoWithScopes(["responses:write"], "req_ok", API_KEY_AUTH) } }
      );

    expect(handler).toHaveBeenCalledTimes(1);
    expect(queueV3AuditLog).not.toHaveBeenCalled();
  });

  test("keeps `audit` out of the config it hands the SDK", () => {
    const { server, tools } = createToolServer();

    registerMcpTool(
      asServer(server),
      "delete_response",
      AUDITED,
      [{ permission: "responses", level: "write" }],
      asHandler(vi.fn())
    );

    expect(tools.get("delete_response")?.config).toEqual(CONFIG);
    expect(tools.get("delete_response")?.config).not.toHaveProperty("audit");
    expect(server.registerTool.mock.calls[0][1]).not.toHaveProperty("audit");
  });
});

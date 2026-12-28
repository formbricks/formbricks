import {
  API_KEY_AUTH,
  CONFIG,
  type ScopeErrorContent,
  asHandler,
  asServer,
  authInfoWithScopes,
  createToolServer,
} from "./__mocks__/guard-permissions-setup";
import type { AuthInfo, CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, test, vi } from "vitest";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { recordMcpReachConfirmed, recordMcpReachDenied } from "@/lib/authorization/context";
import { registerMcpTool } from "./guard-permissions";
import { FULL_MCP_GRANT } from "./test-utils";

/**
 * ENG-7149. The connection's grant is the second half of the gate: a tool runs only when the token's
 * scopes reach its permissions and the grant gives them at the level it needs. The integration suite
 * (`mcp-grants.integration.test.ts`) drives this through `/api/mcp`; these pin the forms it doesn't reach.
 */
describe("registerMcpTool — the connection's grant", () => {
  const SESSION = { user: { id: "user_1" }, expires: "2099-01-01" };
  const EVERY_SCOPE = ["surveys:read", "surveys:write", "dashboards:read", "responses:read"];

  const withGrant = (permissions: Record<string, string> | null, authentication: unknown = SESSION) =>
    ({
      token: "tok",
      clientId: "client",
      scopes: EVERY_SCOPE,
      extra: {
        requestId: "req_grant",
        formbricksAuthentication: authentication,
        ...(permissions ? { grant: { access: "all", permissions } } : {}),
      },
    }) as unknown as AuthInfo;

  test("refuses a tool the grant doesn't give, naming the permission and level, and audits a mutation", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn();
    registerMcpTool(
      asServer(server),
      "archive_survey",
      { ...CONFIG, audit: { action: "archived", targetType: "survey", targetIdArg: "surveyId" } },
      [{ permission: "surveys", level: "write" }],
      asHandler(handler)
    );

    const result = await tools
      .get("archive_survey")!
      .handler(
        { surveyId: "clsur00000000000000000001" },
        { http: { authInfo: withGrant({ surveys: "read" }) } }
      );

    expect(handler).not.toHaveBeenCalled();
    expect((result.structuredContent as ScopeErrorContent).error).toMatchObject({
      status: 403,
      code: "forbidden",
      detail:
        "Not permitted: the user's grant to this MCP client does not give Surveys: Write. Ask the user to give the client this access.",
    });
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
  });

  test("names every permission an all-of tool lacks", async () => {
    const { server, tools } = createToolServer();
    registerMcpTool(
      asServer(server),
      "read_chart",
      CONFIG,
      [
        { permission: "charts", level: "read" },
        { permission: "feedbackRecords", level: "read" },
      ],
      asHandler(vi.fn())
    );
    // The token's scopes ask for both; the grant gives neither.
    const authInfo = {
      ...withGrant({ surveys: "read" }),
      scopes: [...EVERY_SCOPE, "charts:read", "feedbackRecords:read"],
    };

    const result = await tools.get("read_chart")!.handler({}, { http: { authInfo } });

    const { detail } = (result.structuredContent as ScopeErrorContent).error;
    expect(detail).toContain("Charts: Read");
    expect(detail).toContain("Feedback records: Read");
  });

  test("runs an any-of tool when the grant gives one listed permission, and names them all when none", async () => {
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

    await tools.get("discover")!.handler({}, { http: { authInfo: withGrant({ dashboards: "read" }) } });
    const refused = await tools.get("discover")!.handler({}, { http: { authInfo: withGrant({}) } });

    expect(handler).toHaveBeenCalledTimes(1);
    expect((refused.structuredContent as ScopeErrorContent).error.detail).toContain(
      "does not give any of Surveys: Read, Dashboards: Read."
    );
  });

  // The token's scopes cap the grant: an any-of tool runs only for a permission both give. Scopes that
  // reach Surveys alone and a grant that gives Dashboards alone reach no permission of the tool.
  test("refuses an any-of tool when the token's scopes and the grant each give a different permission", async () => {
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
    const split = { ...withGrant({ dashboards: "read" }), scopes: ["surveys:read"] };
    const both = {
      ...withGrant({ surveys: "read", dashboards: "read" }),
      scopes: ["surveys:read"],
    };

    const refused = await tools.get("discover")!.handler({}, { http: { authInfo: split } });
    await tools.get("discover")!.handler({}, { http: { authInfo: both } });

    expect((refused.structuredContent as ScopeErrorContent).error.detail).toContain(
      "does not give Surveys: Read."
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("refuses a user's call that carries no grant at all", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn();
    registerMcpTool(
      asServer(server),
      "list",
      CONFIG,
      [{ permission: "surveys", level: "read" }],
      asHandler(handler)
    );

    const result = await tools.get("list")!.handler({}, { http: { authInfo: withGrant(null) } });

    expect(handler).not.toHaveBeenCalled();
    expect((result.structuredContent as ScopeErrorContent).error.detail).toMatch(/^Not permitted: /);
  });

  test("gates an API key, which has no grant, on its scopes alone", async () => {
    const { server, tools } = createToolServer();
    const handler = vi.fn().mockResolvedValue({ structuredContent: {} });
    registerMcpTool(
      asServer(server),
      "list",
      CONFIG,
      [{ permission: "surveys", level: "read" }],
      asHandler(handler)
    );

    await tools.get("list")!.handler({}, { http: { authInfo: withGrant(null, API_KEY_AUTH) } });

    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("registerMcpTool — what the grant doesn't reach (ADR-0042)", () => {
  const error = (status: number, code: string) =>
    ({
      isError: true,
      structuredContent: { error: { status, code, detail: "Denied", requestId: "req_guard" } },
      content: [{ type: "text", text: "{}" }],
    }) as CallToolResult;
  const NOT_FOUND = {
    error: {
      status: 404,
      title: "Not Found",
      code: "not_found",
      detail: "Not found. It doesn't exist, or the user's grant to this MCP client doesn't reach it.",
      requestId: "req_guard",
    },
  };

  const register = (
    handler: (...args: unknown[]) => Promise<CallToolResult>,
    access: "all" | "workspaces" = "workspaces"
  ) => {
    const { server, tools } = createToolServer();
    registerMcpTool(
      asServer(server),
      "read_thing",
      CONFIG,
      [{ permission: "surveys", level: "read" }],
      asHandler(handler)
    );
    const authInfo = authInfoWithScopes(["surveys:read"]);
    (authInfo.extra as { grant: unknown }).grant = { ...FULL_MCP_GRANT, access };
    return () => tools.get("read_thing")!.handler({}, { http: { authInfo } });
  };

  test("answers not found when the call was denied something on the grant's reach", async () => {
    const call = register(() => {
      recordMcpReachConfirmed();
      recordMcpReachDenied();
      return Promise.resolve(error(403, "forbidden"));
    });

    expect((await call()).structuredContent).toEqual(NOT_FOUND);
  });

  test("answers not found for a 403 or 404 given before any check confirmed the grant's reach", async () => {
    expect((await register(() => Promise.resolve(error(403, "forbidden")))()).structuredContent).toEqual(
      NOT_FOUND
    );
    expect((await register(() => Promise.resolve(error(404, "not_found")))()).structuredContent).toEqual(
      NOT_FOUND
    );
  });

  test("passes an answer about something the grant reaches through unchanged", async () => {
    for (const result of [error(403, "forbidden"), error(428, "")]) {
      expect(
        await register(() => {
          recordMcpReachConfirmed();
          return Promise.resolve(result);
        })()
      ).toBe(result);
    }
  });

  // A call that reached one resource and then missed another: the miss is an id that doesn't exist, or one
  // outside the grant, and the two must read alike.
  test("answers not found for a 404 even after the grant was confirmed to reach something", async () => {
    const call = register(() => {
      recordMcpReachConfirmed();
      return Promise.resolve(error(404, "not_found"));
    });

    expect((await call()).structuredContent).toEqual(NOT_FOUND);
  });

  test("passes any other error through, and every answer under All access", async () => {
    const invalid = error(422, "unprocessable_content");
    expect(await register(() => Promise.resolve(invalid))()).toBe(invalid);
    const refused = error(403, "forbidden");
    expect(
      await register(() => {
        recordMcpReachDenied();
        return Promise.resolve(refused);
      }, "all")()
    ).toBe(refused);
  });

  // Only a refusal can hide what the grant doesn't reach. A bad request, a conflict, a rate limit or a
  // server fault after a denial was recorded says nothing about the resource, and passes through.
  test.each([400, 409, 429, 500, 503])("passes a %i through after a recorded denial", async (status) => {
    const answer = error(status, "other");
    expect(
      await register(() => {
        recordMcpReachDenied();
        return Promise.resolve(answer);
      })()
    ).toBe(answer);
  });

  test("passes a success through even when something along the way was out of reach", async () => {
    const result = { structuredContent: { data: [] }, content: [] } as CallToolResult;
    expect(
      await register(() => {
        recordMcpReachDenied();
        return Promise.resolve(result);
      })()
    ).toBe(result);
  });

  test("counts what a call learns only against that call", async () => {
    let calls = 0;
    const call = register(() => {
      calls += 1;
      if (calls === 1) recordMcpReachDenied();
      else recordMcpReachConfirmed();
      return Promise.resolve(error(403, "forbidden"));
    });

    expect((await call()).structuredContent).toEqual(NOT_FOUND);
    expect((await call()).structuredContent).toMatchObject({ error: { status: 403 } });
  });
});

/**
 * The ENG-2119 invariant, as a test rather than a convention.
 *
 * `registerMcpTool` takes the permissions as a required argument, so the compiler already stops a tool
 * being registered without them — verified separately, and `tsc` reports `Expected 5 arguments, but
 * got 4`. What the compiler cannot stop is someone re-exporting the raw guards and gating by hand
 * inside a handler again, which is exactly how the guarantee was lost the first time: the
 * feedback-record tools did that for ten tools, and nothing failed.
 *
 * So this pins the module's public surface. If a guard is exported again, this is the test that says
 * the structural gate just became conventional.
 */
describe("the guards stay private (ENG-2119)", () => {
  test("registerMcpTool is the only export", async () => {
    const guard = await import("./guard-permissions");

    expect(Object.keys(guard).sort()).toEqual(["registerMcpTool"]);
  });
});

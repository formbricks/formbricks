import { describe, expect, test, vi } from "vitest";
import {
  EXPECTED_CHALLENGE,
  MCP_AUDIENCE,
  POST,
  apiKeyAuth,
  applyIPRateLimit,
  applyRateLimit,
  authenticateApiKeyFromHeaders,
  buildV3AuditLog,
  createMcpRequest,
  getJwksMock,
  listV3Surveys,
  queueV3AuditLog,
  readMcpResponse,
  verifyBearerTokenMock,
} from "./route.test.fixtures";

describe("POST /api/mcp", () => {
  test("returns 401 before MCP handling when authentication fails", async () => {
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(null);

    const response = await POST(
      createMcpRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      })
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(response.headers.get("WWW-Authenticate")).toBe(EXPECTED_CHALLENGE);
    expect(applyIPRateLimit).toHaveBeenCalled();
  });

  test("authenticates an API key from an Authorization bearer token", async () => {
    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "list_surveys",
            arguments: {
              workspaceId: "clxx1234567890123456789012",
            },
          },
        },
        {
          authorization: "Bearer fbk_secret-with-hyphens",
          "x-api-key": "",
          "x-request-id": "req_bearer_api_key",
        }
      )
    );

    expect(response.status).toBe(200);
    await readMcpResponse(response);
    expect(authenticateApiKeyFromHeaders).toHaveBeenCalledTimes(1);
    expect(verifyBearerTokenMock).not.toHaveBeenCalled();
    expect(listV3Surveys).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: apiKeyAuth,
        requestId: "req_bearer_api_key",
      })
    );
  });

  test("authenticates OAuth bearer tokens without API-key lookup", async () => {
    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "list_surveys",
            arguments: {
              workspaceId: "clxx1234567890123456789012",
              limit: 20,
              includeTotalCount: true,
            },
          },
        },
        {
          authorization: "Bearer eyJhbGciOiJFZERTQSJ9.payload.signature",
          "x-api-key": "",
          "x-request-id": "req_oauth",
        }
      )
    );

    expect(response.status).toBe(200);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    // The key set is pre-loaded from the same URL verification reads, so both share Better Auth's cache.
    expect(getJwksMock).toHaveBeenCalledWith("eyJhbGciOiJFZERTQSJ9.payload.signature", {
      jwksFetch: "http://formbricks:3000/api/auth/jwks",
    });
    expect(verifyBearerTokenMock).toHaveBeenCalledWith(
      "eyJhbGciOiJFZERTQSJ9.payload.signature",
      expect.objectContaining({
        jwksUrl: "http://formbricks:3000/api/auth/jwks",
        verifyOptions: expect.objectContaining({
          audience: "http://localhost/api/mcp",
          issuer: "http://localhost/api/auth",
        }),
      })
    );
    // Per user, not per client (ENG-7314).
    expect(applyRateLimit).toHaveBeenCalledWith(expect.any(Object), "oauth:user_1");
    await readMcpResponse(response);
    expect(listV3Surveys).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: {
          user: {
            id: "user_1",
            email: "person@example.com",
            name: "Person",
          },
          expires: expect.any(String),
        },
        requestId: "req_oauth",
        instance: "/api/mcp",
      })
    );
  });

  test("rejects invalid OAuth bearer tokens with an OAuth challenge", async () => {
    verifyBearerTokenMock.mockRejectedValueOnce(new Error("invalid token"));

    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/list",
          params: {},
        },
        {
          authorization: "Bearer eyJhbGciOiJFZERTQSJ9.invalid.signature",
          "x-api-key": "",
          "x-request-id": "req_invalid_oauth",
        }
      )
    );

    expect(response.status).toBe(401);
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
    expect(applyIPRateLimit).toHaveBeenCalled();
    expect(response.headers.get("WWW-Authenticate")).toBe(EXPECTED_CHALLENGE);
  });

  test("blocks write tools for read-only OAuth tokens", async () => {
    verifyBearerTokenMock.mockResolvedValueOnce({
      iat: Date.parse("2026-11-02T00:00:00.000Z") / 1000,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      email: "person@example.com",
      scope: "openid profile email surveys:read",
      exp: Math.floor(Date.now() / 1000) + 900,
      azp: "client_read_only",
    });

    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "archive_survey",
            arguments: {
              surveyId: "clsv1234567890123456789012",
            },
          },
        },
        {
          authorization: "Bearer eyJhbGciOiJFZERTQSJ9.readonly.signature",
          "x-api-key": "",
          "x-request-id": "req_read_only",
        }
      )
    );

    expect(response.status).toBe(200);
    const message = await readMcpResponse(response);
    expect(message.result.isError).toBe(true);
    expect(message.result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      // Names the scope this specific call needed, not just that some scope was missing — that is
      // the only thing the client can act on.
      detail: expect.stringContaining("its OAuth token lacks the scope surveys:write."),
      requestId: "req_read_only",
    });
  });

  test("blocks workflow write tools for tokens without workflows:write", async () => {
    // A write-capable user whose OAuth token was only granted read scopes (surveys:read + workflows:read)
    // must not be able to reach a workflow mutation — the ENG-1967 token-scope boundary.
    verifyBearerTokenMock.mockResolvedValueOnce({
      iat: Date.parse("2026-11-02T00:00:00.000Z") / 1000,
      aud: MCP_AUDIENCE,
      sub: "user_1",
      email: "person@example.com",
      scope: "openid profile email surveys:read workflows:read",
      exp: Math.floor(Date.now() / 1000) + 900,
      azp: "client_wf_read_only",
    });
    // The module mock returns nothing by default; the guard only queues what the builder hands back.
    vi.mocked(buildV3AuditLog).mockReturnValue({ status: "failure" } as never);

    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "delete_workflow",
            arguments: {
              workflowId: "wf1234567890123456789012ab",
            },
          },
        },
        {
          authorization: "Bearer eyJhbGciOiJFZERTQSJ9.wfreadonly.signature",
          "x-api-key": "",
          "x-request-id": "req_wf_read_only",
        }
      )
    );

    expect(response.status).toBe(200);
    const message = await readMcpResponse(response);
    expect(message.result.isError).toBe(true);
    expect(message.result.structuredContent.error).toMatchObject({
      status: 403,
      code: "forbidden",
      // The refusal names the scope the client must obtain, since a JSON-RPC tool result carries no
      // WWW-Authenticate header for it to read.
      detail: expect.stringContaining("its OAuth token lacks the scope workflows:write."),
      requestId: "req_wf_read_only",
    });
    // The scope gate fires BEFORE any mutation side effect — the workflow handler never runs — but the
    // refusal itself is written down as a failed attempt by the caller (ENG-2872): a read-only token
    // reaching for `delete_workflow` is exactly the event an audit reviewer wants to see.
    expect(buildV3AuditLog).toHaveBeenCalledTimes(1);
    expect(buildV3AuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: "user_1" }) }),
      "deleted",
      "workflow",
      expect.any(String)
    );
    expect(queueV3AuditLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(queueV3AuditLog).mock.calls[0][0]).toMatchObject({
      status: "failure",
      eventId: "req_wf_read_only",
      targetId: "wf1234567890123456789012ab",
    });
  });
});

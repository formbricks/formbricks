import { describe, expect, test } from "vitest";
import {
  DEFAULT_REQUEST_BODY_LIMIT_BYTES,
  NextRequest,
  POST,
  V3_REQUEST_ARRAY_MAX_ITEMS,
  authenticateApiKeyFromHeaders,
  createMcpRequest,
  createV3SurveyResponseFromRawInput,
  listV3Surveys,
} from "./route.test.fixtures";

describe("POST /api/mcp", () => {
  test.each(["legacy", "modern"])(
    "rejects wide object arguments before SDK validation (%s, ENG-4099)",
    async (era) => {
      const modern = era === "modern";
      const response = await POST(
        createMcpRequest(
          {
            jsonrpc: "2.0",
            id: 31,
            method: "tools/call",
            params: {
              name: "list_surveys",
              arguments: Object.fromEntries(Array.from({ length: 50_001 }, (_, index) => [`key${index}`, 0])),
              ...(modern
                ? {
                    _meta: {
                      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                      "io.modelcontextprotocol/clientCapabilities": {},
                      "io.modelcontextprotocol/clientInfo": { name: "route-test", version: "1.0.0" },
                    },
                  }
                : {}),
            },
          },
          modern
            ? { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "list_surveys" }
            : {}
        )
      );

      expect(response.status).toBe(400);
      const text = await response.text();
      expect(text.length).toBeLessThan(1000);
      expect(JSON.parse(text)).toMatchObject({
        id: 31,
        error: { code: -32602, message: expect.stringContaining("50000") },
      });
      expect(listV3Surveys).not.toHaveBeenCalled();
    }
  );

  test("bounds object members across a legacy batch before any tool runs (ENG-4099)", async () => {
    const argumentsForCall = Object.fromEntries(
      Array.from({ length: 14_000 }, (_, index) => [`key${index}`, 0])
    );
    const response = await POST(
      createMcpRequest([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_surveys", arguments: { workspaceId: "clxx1234567890123456789012" } },
        },
        ...Array.from({ length: 4 }, (_, index) => ({
          jsonrpc: "2.0",
          id: index + 2,
          method: "tools/call",
          params: { name: "list_surveys", arguments: argumentsForCall },
        })),
      ])
    );

    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text.length).toBeLessThan(1000);
    expect(JSON.parse(text)).toMatchObject({
      id: null,
      error: { code: -32602, message: expect.stringContaining("50000") },
    });
    expect(listV3Surveys).not.toHaveBeenCalled();
  });

  test("returns 413 before MCP handling when content-length exceeds the v3 body limit", async () => {
    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        },
        {
          "content-length": String(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1),
          "x-request-id": "req_large",
        }
      )
    );

    expect(response.status).toBe(413);
    expect(response.headers.get("X-Request-Id")).toBe("req_large");
    expect(authenticateApiKeyFromHeaders).not.toHaveBeenCalled();
  });

  test("returns 413 for a body without content-length that exceeds the limit (ENG-3384)", async () => {
    // A chunked upload carries no Content-Length, so the header check passes and the SDK's own
    // `req.json()` would read the whole body. The route reads it itself, bounded, after authentication.
    const oversized = new TextEncoder().encode("x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1));
    const response = await POST(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-protocol-version": "2025-06-18",
          "x-api-key": "fbk_test",
          "x-request-id": "req_chunked",
        },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(oversized);
            controller.close();
          },
        }),
        duplex: "half",
      })
    );

    expect(response.status).toBe(413);
    expect(response.headers.get("X-Request-Id")).toBe("req_chunked");
    expect(authenticateApiKeyFromHeaders).toHaveBeenCalled();
    expect(listV3Surveys).not.toHaveBeenCalled();
  });

  test("refuses an oversized array argument before the SDK validates it (ENG-3384)", async () => {
    // The SDK validates arguments with Zod's `~standard.validate` ahead of the scope gate, one issue
    // per element; the route checks the array budget on the raw body first.
    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "create_survey",
            arguments: {
              workspaceId: "clxx1234567890123456789012",
              name: "Junk",
              blocks: Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => ({})),
            },
          },
        },
        { "x-request-id": "req_budget" }
      )
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("X-Request-Id")).toBe("req_budget");
    await expect(response.json()).resolves.toMatchObject({
      jsonrpc: "2.0",
      id: 7,
      error: {
        code: -32602,
        message: expect.stringContaining("params.arguments.blocks"),
        data: {
          invalid_params: [
            {
              name: "params.arguments.blocks",
              reason: `Too big: expected array to have <=${V3_REQUEST_ARRAY_MAX_ITEMS} items`,
            },
          ],
        },
      },
    });
    expect(createV3SurveyResponseFromRawInput).not.toHaveBeenCalled();
  });
});

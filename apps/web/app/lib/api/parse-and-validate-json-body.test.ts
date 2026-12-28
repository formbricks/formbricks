import { describe, expect, test } from "vitest";
import { z } from "zod";
import { parseAndValidateJsonBody } from "./parse-and-validate-json-body";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "./request-body";

describe("parseAndValidateJsonBody", () => {
  test("returns a malformed JSON response when request parsing fails", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: "{invalid-json",
    });

    const result = await parseAndValidateJsonBody({
      request,
      schema: z.object({
        finished: z.boolean(),
      }),
      malformedJsonMessage: "Malformed JSON in request body",
    });

    expect("response" in result).toBe(true);

    if (!("response" in result)) {
      throw new Error("Expected a response result");
    }

    expect(result.issue).toBe("invalid_json");
    expect(result.logError).toEqual({ errName: "SyntaxError", errStack: expect.any(String) });
    expect(result.details).toEqual({
      error: expect.any(String),
    });
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Malformed JSON in request body",
      details: {
        error: expect.any(String),
      },
    });
  });

  test("returns a payload too large response when the request body exceeds the body limit", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: {
        "Content-Length": String(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1),
        "Content-Type": "application/json",
      },
      body: "{}",
    });

    const result = await parseAndValidateJsonBody({
      request,
      schema: z.object({
        finished: z.boolean(),
      }),
    });

    expect("response" in result).toBe(true);

    if (!("response" in result)) {
      throw new Error("Expected a response result");
    }

    expect(result.issue).toBe("payload_too_large");
    expect(result.response.status).toBe(413);
    await expect(result.response.json()).resolves.toEqual({
      code: "payload_too_large",
      message: "Payload Too Large",
      details: {
        error: `Request body must not exceed ${DEFAULT_REQUEST_BODY_LIMIT_BYTES} bytes`,
      },
    });
  });

  test("returns a validation response when the parsed JSON does not match the schema", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        finished: "not-boolean",
      }),
    });

    const result = await parseAndValidateJsonBody({
      request,
      schema: z.object({
        finished: z.boolean(),
      }),
    });

    expect("response" in result).toBe(true);

    if (!("response" in result)) {
      throw new Error("Expected a response result");
    }

    expect(result.issue).toBe("invalid_body");
    expect(result.details).toEqual(
      expect.objectContaining({
        finished: expect.any(String),
      })
    );
    await expect(result.response.json()).resolves.toEqual({
      code: "bad_request",
      message: "Fields are missing or incorrectly formatted",
      details: expect.objectContaining({
        finished: expect.any(String),
      }),
    });
  });

  test("returns parsed data when JSON parsing and schema validation succeed", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        finished: true,
      }),
    });

    const result = await parseAndValidateJsonBody({
      request,
      schema: z.object({
        finished: z.boolean(),
        workspaceId: z.string(),
      }),
      buildInput: (jsonInput) => ({
        ...(jsonInput as Record<string, unknown>),
        workspaceId: "ws_123",
      }),
    });

    expect(result).toEqual({
      data: {
        workspaceId: "ws_123",
        finished: true,
      },
    });
  });
});

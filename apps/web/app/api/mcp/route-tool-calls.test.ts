import { describe, expect, test, vi } from "vitest";
import {
  POST,
  apiKeyAuth,
  createMcpRequest,
  createV3SurveyResponseFromRawInput,
  createdResponse,
  listV3Surveys,
  problemBadRequest,
  readMcpResponse,
  successResponse,
  validateV3SurveyFromRawInput,
} from "./route.test.fixtures";

describe("POST /api/mcp", () => {
  test("calls list_surveys through the MCP route", async () => {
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
              limit: 20,
              includeTotalCount: true,
            },
          },
        },
        {
          "x-request-id": "req_mcp",
        }
      )
    );

    expect(response.status).toBe(200);
    const message = await readMcpResponse(response);
    expect(message.result.structuredContent).toEqual({
      data: [],
      meta: { limit: 20, nextCursor: null, totalCount: 0 },
      requestId: "req_mcp",
    });
    expect(listV3Surveys).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: apiKeyAuth,
        requestId: "req_mcp",
        instance: "/api/mcp",
      })
    );
  });

  test("calls create_survey through the MCP route", async () => {
    vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValue(
      createdResponse(
        { id: "clsv1234567890123456789012" },
        { requestId: "req_create", location: "/api/v3/surveys/clsv1234567890123456789012" }
      )
    );

    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "create_survey",
            arguments: {
              workspaceId: "clxx1234567890123456789012",
              name: "MCP QA create",
              blocks: [
                {
                  id: "clbk1234567890123456789012",
                  name: "Main Block",
                  elements: [
                    {
                      id: "feedback",
                      type: "openText",
                      headline: { "en-US": "What should we improve?" },
                      required: true,
                    },
                  ],
                },
              ],
            },
          },
        },
        {
          "x-request-id": "req_create",
        }
      )
    );

    expect(response.status).toBe(200);
    const message = await readMcpResponse(response);
    expect(message.result.structuredContent).toEqual({
      data: { id: "clsv1234567890123456789012" },
      requestId: "req_create",
    });
    expect(createV3SurveyResponseFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({
        authentication: apiKeyAuth,
        requestId: "req_create",
        instance: "/api/mcp",
      })
    );
  });

  test("calls validate_survey patch through the MCP route", async () => {
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValue(
      successResponse({ valid: true, operation: "patch", invalid_params: [] }, { requestId: "req_validate" })
    );

    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "validate_survey",
            arguments: {
              operation: "patch",
              surveyId: "clsv1234567890123456789012",
              data: { name: "Updated survey" },
            },
          },
        },
        {
          "x-request-id": "req_validate",
        }
      )
    );

    expect(response.status).toBe(200);
    const message = await readMcpResponse(response);
    expect(message.result.structuredContent).toEqual({
      data: { valid: true, operation: "patch", invalid_params: [] },
      requestId: "req_validate",
    });
    expect(validateV3SurveyFromRawInput).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          operation: "patch",
          surveyId: "clsv1234567890123456789012",
          data: { name: "Updated survey" },
        },
        authentication: apiKeyAuth,
        requestId: "req_validate",
        instance: "/api/mcp",
      })
    );
  });

  test("maps v3 create and validate bad requests to MCP tool errors", async () => {
    vi.mocked(createV3SurveyResponseFromRawInput).mockResolvedValueOnce(
      problemBadRequest("req_create_invalid", "Invalid survey document", {
        instance: "/api/mcp",
        invalid_params: [{ name: "blocks.0.elements", reason: "Required" }],
      })
    );
    vi.mocked(validateV3SurveyFromRawInput).mockResolvedValueOnce(
      problemBadRequest("req_validate_invalid", "Invalid survey validation request", {
        instance: "/api/mcp",
        invalid_params: [{ name: "surveyId", reason: "Required" }],
      })
    );

    const createResponse = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "create_survey",
            arguments: {
              workspaceId: "clxx1234567890123456789012",
              name: "Invalid create",
              blocks: [{ id: "clbk1234567890123456789012" }],
            },
          },
        },
        { "x-request-id": "req_create_invalid" }
      )
    );
    const validateResponse = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "validate_survey",
            arguments: {
              operation: "patch",
              data: {},
            },
          },
        },
        { "x-request-id": "req_validate_invalid" }
      )
    );

    expect((await readMcpResponse(createResponse)).result.structuredContent.error).toMatchObject({
      status: 400,
      detail: "Invalid survey document",
      invalid_params: [{ name: "blocks.0.elements", reason: "Required" }],
    });
    expect((await readMcpResponse(validateResponse)).result.structuredContent.error).toMatchObject({
      status: 400,
      detail: "Invalid survey validation request",
      invalid_params: [{ name: "surveyId", reason: "Required" }],
    });
  });
});

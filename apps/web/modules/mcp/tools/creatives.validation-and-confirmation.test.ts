import { authInfo, createBody, createToolServer, creativeId, workspaceId } from "./__mocks__/creatives-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  createV3Creative,
  deleteV3Creative,
  listV3Creatives,
  patchV3Creative,
} from "@/app/api/v3/creatives/lib/operations";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { registerCreativeTools } from "./creatives";
import { type ToolCallEra, callToolOverHttp, elicitingOAuthContext, errorText } from "./test-utils";

/**
 * Pinned against the real SDK, like the ENG-2256 block in `surveys.argument-validation.test.ts`: every test in
 * `creatives.test.ts` calls the registered handler directly, which skips the SDK's input validation, and `create_creative` is the one
 * tool whose input is validated by the v3 create body behind a flat object. So the claim that a
 * mismatched `content` never reaches the operation is only provable through a real `tools/call`.
 */
describe("tool arguments are validated by the SDK", () => {
  const callTool = (name: string, args: Record<string, unknown>, era?: ToolCallEra) =>
    callToolOverHttp({ registerTools: registerCreativeTools, authInfo, name, args, era });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(queueV3AuditLog).mockResolvedValue(undefined);
  });

  test.each(["modern", "legacy"] as const)(
    "rejects an undeclared argument instead of silently dropping it (%s era)",
    async (era) => {
      const outcome = await callTool("list_creatives", { workspaceId, statuses: ["active"] }, era);

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("statuses");
      expect(listV3Creatives).not.toHaveBeenCalled();
    }
  );

  test.each(["modern", "legacy"] as const)(
    "refuses a banner's content on a feedback button before any operation runs (%s era)",
    async (era) => {
      const outcome = await callTool(
        "create_creative",
        {
          ...createBody,
          content: {
            message: { "en-US": [{ text: "Hi" }] },
            button: null,
            dismissible: true,
            accessibleName: null,
          },
        },
        era
      );

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("content");
      expect(createV3Creative).not.toHaveBeenCalled();
    }
  );

  test("hands create_creative the parsed v3 body, defaults filled in", async () => {
    // An error result skips the SDK's output validation, which is not what this test is about: the
    // output schema is held against real operation output in `creative-schemas.test.ts`.
    vi.mocked(createV3Creative).mockResolvedValue(
      problemForbidden("req_forbidden", "You are not authorized to access this resource", "/api/mcp")
    );
    const { status: _status, defaultLanguage: _defaultLanguage, ...withoutDefaults } = createBody;

    await callTool("create_creative", withoutDefaults);

    expect(createV3Creative).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createV3Creative).mock.calls[0][0].body).toMatchObject({
      type: "feedbackButton",
      status: "draft",
      defaultLanguage: "en-US",
    });
  });

  test("refuses a patch carrying a field the contract does not know", async () => {
    const outcome = await callTool("patch_creative", { creativeId, data: { type: "banner" } });

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain("type");
    expect(patchV3Creative).not.toHaveBeenCalled();
  });
});

describe("delete_creative confirmation", () => {
  const input = { creativeId };

  test("asks the user instead of deleting when called without confirm", async () => {
    const { tools } = createToolServer();

    const result = (await tools.get("delete_creative")!.handler(input, { http: { authInfo } })) as Record<
      string,
      unknown
    >;

    expect(result.resultType).toBe("input_required");
    expect(deleteV3Creative).not.toHaveBeenCalled();
  });

  test("a model-asserted confirm does not delete when the client can ask the user", async () => {
    const { tools } = createToolServer();

    const result = (await tools
      .get("delete_creative")!
      .handler({ ...input, confirm: true }, elicitingOAuthContext(authInfo))) as Record<string, unknown>;

    expect(result.resultType).toBe("input_required");
    expect(deleteV3Creative).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { successResponse } from "@/app/api/v3/lib/response";
import {
  getV3SurveyPreviewLink,
  resetV3SurveyPreviewLink,
  updateV3SurveyPreviewLink,
} from "@/app/api/v3/surveys/[surveyId]/preview-link/lib/operations";
import { mcpRequestStateCodec } from "../request-state";
import { registerSurveyPreviewLinkTools } from "./preview-link";

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@/app/api/v3/surveys/[surveyId]/preview-link/lib/operations", () => ({
  getV3SurveyPreviewLink: vi.fn(),
  resetV3SurveyPreviewLink: vi.fn(),
  updateV3SurveyPreviewLink: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const SURVEY_ID = "clsv000000000000000000001";
const on = {
  surveyId: SURVEY_ID,
  enabled: true,
  link: "https://surveys.example.com/preview/a-reviewers-token",
};
const off = { surveyId: SURVEY_ID, enabled: false, link: null };

/** A person's connection. `canAsk` is a client that can show the confirmation prompt. */
const contextOf = (options: { level?: "read" | "write"; canAsk?: boolean; mcpReq?: object } = {}) => ({
  http: {
    authInfo: {
      token: "oauth:user_1:client_1",
      clientId: "client_1",
      scopes: ["surveys:read", "surveys:write"],
      extra: {
        formbricksAuthentication: {
          user: { id: "user_1", email: "person@example.com", name: "Person" },
          expires: "2027-07-01T00:00:00.000Z",
        },
        requestId: "req_tool",
        authMethod: "oauth",
        grant: { access: "all", permissions: { surveys: options.level ?? "write" } },
      },
    },
  },
  mcpReq: {
    method: "tools/call",
    ...(options.canAsk && {
      envelope: { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } },
    }),
    ...options.mcpReq,
  },
});

/** The retry a client sends after its user answered the prompt for `tool`. */
const answered = async (tool: string, confirm: boolean) => {
  const ctx = contextOf({ canAsk: true }) as never;
  const state = await mcpRequestStateCodec.mint({ tool, resourceId: SURVEY_ID }, ctx);
  const verified = await mcpRequestStateCodec.verify(state, ctx);
  return contextOf({
    canAsk: true,
    mcpReq: {
      inputResponses: { confirm: { action: "accept", content: { confirm } } },
      requestState: () => verified,
    },
  });
};

const call = async (name: string, input: Record<string, unknown>, ctx: unknown = contextOf()) => {
  const tools = new Map<string, (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>>();
  registerSurveyPreviewLinkTools({
    registerTool: (tool: string, _config: unknown, handler: never) => tools.set(tool, handler),
  } as never);
  const tool = tools.get(name);
  if (!tool) throw new Error(`${name} is not registered`);
  return await tool({ surveyId: SURVEY_ID, ...input }, ctx);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getV3SurveyPreviewLink).mockResolvedValue(successResponse(on, { requestId: "r" }));
  vi.mocked(updateV3SurveyPreviewLink).mockResolvedValue(successResponse(on, { requestId: "r" }));
  vi.mocked(resetV3SurveyPreviewLink).mockResolvedValue(successResponse(on, { requestId: "r" }));
});

describe("a connection with Surveys at Read", () => {
  test("reads the state and the address", async () => {
    const result = await call("get_survey_preview_link", {}, contextOf({ level: "read" }));
    expect(result).toHaveProperty("structuredContent.data", on);
  });

  test("changes nothing", async () => {
    const readOnly = contextOf({ level: "read" });
    for (const [name, input] of [
      ["set_survey_preview_link", { enabled: true, confirm: true }],
      ["set_survey_preview_link", { enabled: false }],
      ["reset_survey_preview_link", { confirm: true }],
    ] as const) {
      expect((await call(name, input, readOnly)).isError, name).toBe(true);
    }
    expect(updateV3SurveyPreviewLink).not.toHaveBeenCalled();
    expect(resetV3SurveyPreviewLink).not.toHaveBeenCalled();
  });
});

const CONFIRMED = [
  ["set_survey_preview_link", { enabled: true }, updateV3SurveyPreviewLink],
  ["reset_survey_preview_link", {}, resetV3SurveyPreviewLink],
] as const;

describe.each(CONFIRMED)("%s %j", (name, input, operation) => {
  test("asks the user first, whatever the model passes as confirm", async () => {
    const result = await call(name, { ...input, confirm: true }, contextOf({ canAsk: true }));
    expect(result).toHaveProperty("inputRequests");
    expect(operation).not.toHaveBeenCalled();
  });

  test("changes nothing when the user refuses", async () => {
    const result = await call(name, input, await answered(name, false));
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("nothing was changed");
    expect(operation).not.toHaveBeenCalled();
  });

  test("changes nothing on an agreement given to the other tool", async () => {
    const other = CONFIRMED.find(([tool]) => tool !== name)?.[0] ?? "";
    expect((await call(name, input, await answered(other, true))).isError).toBe(true);
    expect(operation).not.toHaveBeenCalled();
  });

  test("runs once the user agrees", async () => {
    const result = await call(name, input, await answered(name, true));
    expect(result).toHaveProperty("structuredContent.data", on);
    expect(operation).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledWith(expect.objectContaining({ surveyId: SURVEY_ID }));
  });

  test("runs with confirm where the client can't ask", async () => {
    await call(name, { ...input, confirm: true });
    expect(operation).toHaveBeenCalledOnce();
  });
});

test("turning the link off runs without a prompt", async () => {
  vi.mocked(updateV3SurveyPreviewLink).mockResolvedValue(successResponse(off, { requestId: "r" }));

  const result = await call("set_survey_preview_link", { enabled: false }, contextOf({ canAsk: true }));

  expect(result).toHaveProperty("structuredContent.data", off);
  expect(updateV3SurveyPreviewLink).toHaveBeenCalledWith(
    expect.objectContaining({ surveyId: SURVEY_ID, body: { enabled: false } })
  );
});

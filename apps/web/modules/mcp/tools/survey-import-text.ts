import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { importV3SurveyText } from "@/app/api/v3/surveys/import-text/operations";
import { ZV3SurveyImportTextBody } from "@/app/api/v3/surveys/import-text/schemas";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { getMcpAuthentication, getMcpRequestId, getMcpToolAuthInfo } from "../auth";
import { responseToMcpToolResult } from "../errors";
import { registerMcpTool } from "./guard-permissions";
import { ZMcpImportedSurveyTextOutput } from "./survey-output-schemas";

/**
 * `import_survey_text` (ENG-7264): an MCP-only fallback that turns a questionnaire's text into a survey
 * draft with the editor's import, for an agent that cannot write the survey document itself. It has no
 * v3 route on purpose: an API caller writes the document and sends it to `POST /api/v3/surveys`
 * (`mcp-server.mdx`, "Adding a tool"). Kept out of `surveys.ts` so that file stays the survey CRUD tools.
 */

/** The v3 text-import body, extended only to describe each field: its bounds are the operation's own. */
export const ZMcpImportSurveyTextInput = ZV3SurveyImportTextBody.extend({
  workspaceId: ZV3SurveyImportTextBody.shape.workspaceId.describe("Workspace the draft is for."),
  text: ZV3SurveyImportTextBody.shape.text.describe(
    "The questionnaire as plain text: Markdown (headings, numbered questions, option lists, tables) or CSV (a question per row). Not a file, not base64."
  ),
  name: ZV3SurveyImportTextBody.shape.name.describe(
    "Survey name to use when the text declares no title of its own."
  ),
}).strict();

export type TMcpImportSurveyTextInput = z.infer<typeof ZMcpImportSurveyTextInput>;

export function registerImportSurveyTextTool(server: McpServer): void {
  // Persists nothing, but declares Surveys: Write like generate_survey: each call runs a model on the
  // organization's AI budget, charged to the same Create-with-AI bucket.
  registerMcpTool(
    server,
    "import_survey_text",
    {
      title: "Import survey from text",
      description: [
        "Fallback only: use this when you cannot write the survey document yourself. If you can, build the survey",
        "with create_survey and edit_survey_blocks instead: this spends the organization's AI and is slower.",
        "Turns a questionnaire written as Markdown or CSV text (questions, their options, routing notes) into a",
        "survey draft with the import Formbricks' editor uses. Saves nothing: review `payload` and `report` (what",
        "the text held that the draft could not), then pass `payload` to create_survey. `validation` says whether",
        "create_survey would accept it as is. Every survey text is copied from your text word for word. Takes up to",
        "240,000 characters and about a minute; a longer questionnaire may come back with part of it unplanned,",
        "named in `report`. Shares generate_survey's limit of 10 calls a minute; needs AI enabled for the",
        "organization.",
      ].join(" "),
      inputSchema: ZMcpImportSurveyTextInput,
      outputSchema: ZMcpImportedSurveyTextOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpImportSurveyTextInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await importV3SurveyText({
        body: input,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
        signal: ctx.mcpReq?.signal,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );
}

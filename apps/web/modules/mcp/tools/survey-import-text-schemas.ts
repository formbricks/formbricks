import { z } from "zod";
import { ZV3SurveyImportTextBody } from "@/app/api/v3/surveys/import-text/schemas";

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

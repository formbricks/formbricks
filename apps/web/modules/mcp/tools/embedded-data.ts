import type { McpServer } from "@modelcontextprotocol/server";
import {
  bulkCreateEmbeddedDataOperation,
  listEmbeddedDataWithUsageOperation,
  promoteSurveyEmbeddedFieldOperation,
  updateEmbeddedDataOperation,
} from "@/app/api/internal/embedded-data/lib/operations";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { responseToMcpToolResult } from "../errors";
import {
  ZMcpEmbeddedDataBulkCreateOutput,
  ZMcpEmbeddedDataFieldListOutput,
  ZMcpEmbeddedDataFieldOutput,
} from "./embedded-data-output-schemas";
import {
  type TMcpCreateEmbeddedDataFieldsInput,
  type TMcpListEmbeddedDataFieldsInput,
  type TMcpPromoteSurveyEmbeddedFieldInput,
  type TMcpUpdateEmbeddedDataFieldInput,
  ZMcpCreateEmbeddedDataFieldsInput,
  ZMcpListEmbeddedDataFieldsInput,
  ZMcpPromoteSurveyEmbeddedFieldInput,
  ZMcpUpdateEmbeddedDataFieldInput,
} from "./embedded-data-schemas";
import { registerMcpTool } from "./guard-permissions";
import { runMcpMutation } from "./run-mcp-mutation";
import {
  DESTRUCTIVE_WRITE_ANNOTATIONS,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  toolContext,
} from "./tool-context";
import { EMBEDDED_DATA_TEXT_NOTE } from "./user-text-notes";

/**
 * MCP tools over a workspace's Embedded Data library (ENG-8404): list the shared fields, add several,
 * change one, and promote a survey's own field. Surveys link a library field by `key` through the survey
 * tools' `embeddedFields`; nothing here changes a survey's document.
 *
 * **No delete tool.** Deleting a field is permanent, so it stays in the app.
 *
 * **No data type change.** It reinterprets values already collected, which the app asks the author to
 * acknowledge, so `update_embedded_data_field` leaves `dataType` out.
 *
 * **OAuth only.** `/api/internal/embedded-data` is session-only, so an API key is refused here as it is over
 * HTTP, like the tag tools.
 *
 * The operations own the access checks, the write budget and every rule of the library.
 */

const API_KEY_REFUSAL =
  "The Embedded Data library can only be managed by a signed-in user. Connect over OAuth; API keys have no access to it.";

/** The operation's answer, or a 403 for an API key, which the internal routes don't accept either. */
const asUser = (
  authentication: TV3Authentication,
  requestId: string,
  operation: () => Promise<Response>
): Promise<Response> =>
  authentication && "apiKeyId" in authentication
    ? Promise.resolve(problemForbidden(requestId, API_KEY_REFUSAL, MCP_API_ROUTE))
    : operation();

export function registerEmbeddedDataTools(server: McpServer): void {
  registerMcpTool(
    server,
    "list_embedded_data_fields",
    {
      title: "List Embedded Data fields",
      description: [
        "List every field of a workspace's Embedded Data library: the definitions surveys share, each with surveyCount, some of the surveys using it by name, and hiddenSurveyCount for those you may not see.",
        "Use a field in a survey by sending { key } in the survey's embeddedFields. A survey's own fields are in get_survey, not here.",
        EMBEDDED_DATA_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpListEmbeddedDataFieldsInput,
      outputSchema: ZMcpEmbeddedDataFieldListOutput,
      annotations: READ_ANNOTATIONS,
    },
    [{ permission: "embeddedData", level: "read" }],
    async ({ workspaceId }: TMcpListEmbeddedDataFieldsInput, ctx) => {
      const context = toolContext(ctx);
      const response = await asUser(context.authentication, context.requestId, () =>
        listEmbeddedDataWithUsageOperation({ workspaceId, ...context })
      );
      return await responseToMcpToolResult(response, context.requestId);
    }
  );

  registerMcpTool(
    server,
    "create_embedded_data_fields",
    {
      title: "Create Embedded Data fields",
      description: [
        "Add fields to a workspace's Embedded Data library, for any of its surveys to link by key.",
        "If any field is invalid or a key repeats in the request, nothing is created and every problem is named.",
        "A key the library already has is left as it is: its row says unchanged, or conflict with the stored definition when that differs, so the call is safe to repeat.",
        "Fields can't be removed here; the user does that in the app.",
        EMBEDDED_DATA_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpCreateEmbeddedDataFieldsInput,
      outputSchema: ZMcpEmbeddedDataBulkCreateOutput,
      audit: { action: "bulkCreated", targetType: "embeddedData" },
      annotations: WRITE_ANNOTATIONS,
    },
    [{ permission: "embeddedData", level: "write" }],
    async ({ workspaceId, fields }: TMcpCreateEmbeddedDataFieldsInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "bulkCreated", resource: "embeddedData", logContext: { workspaceId } },
        ({ authentication, requestId, auditLog }) =>
          asUser(authentication, requestId, () =>
            bulkCreateEmbeddedDataOperation({
              workspaceId,
              body: { fields },
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
            })
          )
      )
  );

  registerMcpTool(
    server,
    "update_embedded_data_field",
    {
      title: "Update Embedded Data field",
      description: [
        "Change a library field's name, description, default value or lock. The change applies to every survey that uses the field, published ones included; list_embedded_data_fields shows which.",
        "The key and source can't change; the data type changes only in the app.",
        EMBEDDED_DATA_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpUpdateEmbeddedDataFieldInput,
      outputSchema: ZMcpEmbeddedDataFieldOutput,
      audit: { action: "updated", targetType: "embeddedData", targetIdArg: "embeddedDataId" },
      annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    },
    [{ permission: "embeddedData", level: "write" }],
    async ({ embeddedDataId, ...body }: TMcpUpdateEmbeddedDataFieldInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "updated", resource: "embeddedData", logContext: { embeddedDataId } },
        ({ authentication, requestId, auditLog }) =>
          asUser(authentication, requestId, () =>
            updateEmbeddedDataOperation({
              embeddedDataId,
              body,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
            })
          )
      )
  );

  registerMcpTool(
    server,
    "promote_survey_embedded_field",
    {
      title: "Promote survey field to library",
      description: [
        "Move a survey's own Embedded Data field into the workspace's library under a key, so other surveys can link it.",
        "The survey keeps the field, its storageKey and its collected values. Needs write access to the survey.",
        "It can't be moved back. A key the library already has answers 409 with that field's id.",
        EMBEDDED_DATA_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpPromoteSurveyEmbeddedFieldInput,
      outputSchema: ZMcpEmbeddedDataFieldOutput,
      audit: { action: "updated", targetType: "embeddedData" },
      annotations: WRITE_ANNOTATIONS,
    },
    [{ permission: "embeddedData", level: "write" }],
    async ({ surveyId, storageKey, ...body }: TMcpPromoteSurveyEmbeddedFieldInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "updated", resource: "embeddedData", logContext: { surveyId } },
        ({ authentication, requestId, auditLog }) =>
          asUser(authentication, requestId, () =>
            promoteSurveyEmbeddedFieldOperation({
              surveyId,
              storageKey,
              body,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
            })
          )
      )
  );
}

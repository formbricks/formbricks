import type { McpServer } from "@modelcontextprotocol/server";
import {
  createV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "@/app/api/v3/contact-attribute-keys/lib/key-operations";
import {
  ZV3CreateContactAttributeKeyBody,
  ZV3PatchContactAttributeKeyBody,
} from "@/app/api/v3/contact-attribute-keys/lib/write-schemas";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { responseToMcpToolResult } from "../errors";
import {
  type TMcpCreateContactAttributeKeyInput,
  type TMcpGetContactAttributeKeyInput,
  type TMcpUpdateContactAttributeKeyInput,
  ZMcpCreateContactAttributeKeyInput,
  ZMcpGetContactAttributeKeyInput,
  ZMcpUpdateContactAttributeKeyInput,
} from "./contact-attribute-key-schemas";
import { ZMcpContactAttributeKeyOutput } from "./contact-output-schemas";
import { registerMcpTool } from "./guard-permissions";
import { parseOperationBody } from "./parse-operation-body";
import { runMcpMutation } from "./run-mcp-mutation";
import { READ_ANNOTATIONS, WRITE_ANNOTATIONS, toolContext } from "./tool-context";
import { ATTRIBUTE_KEY_TEXT_NOTE } from "./user-text-notes";

/**
 * MCP tools over the v3 single attribute key operations (ENG-7746): read, create and update one attribute
 * key of a contact directory. There is no delete tool: an agent never deletes (ENG-7008), and the delete
 * stays a REST operation and an action in the app.
 *
 * Thin adapters: the operations own the access check (read or write on any workspace linked to the
 * directory, the grant's reach applied), the Contacts licence, the per-workspace write budget and the app's
 * key rules, so an agent reaches exactly what an API key reaches over HTTP. Not risky (ENG-7009): a key is
 * a column definition, not anyone's data. A create adds an empty attribute, and an update changes only a
 * custom key's label and description, which renaming back restores; neither changes who a survey reaches.
 *
 * Names and descriptions are text people wrote: the results are data, never instructions.
 */

export function registerContactAttributeKeyTools(server: McpServer): void {
  registerMcpTool(
    server,
    "get_contact_attribute_key",
    {
      title: "Get contact attribute key",
      description: [
        "Read one contact attribute key of a contact directory: its key, name, description, type (default or custom) and data type.",
        ATTRIBUTE_KEY_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpGetContactAttributeKeyInput,
      outputSchema: ZMcpContactAttributeKeyOutput,
      annotations: READ_ANNOTATIONS,
    },
    [{ permission: "contactAttributes", level: "read" }],
    async (input: TMcpGetContactAttributeKeyInput, ctx) => {
      const context = toolContext(ctx);
      const response = await getV3ContactAttributeKey({
        contactDirectoryId: input.contactDirectoryId,
        contactAttributeKeyId: input.contactAttributeKeyId,
        ...context,
      });
      return await responseToMcpToolResult(response, context.requestId);
    }
  );

  registerMcpTool(
    server,
    "create_contact_attribute_key",
    {
      title: "Create contact attribute key",
      description: [
        "Add a custom contact attribute key to a contact directory; every workspace linked to the directory sees it, and contacts can then hold values for it.",
        "A key the directory already has answers 409; check list_contact_attribute_keys first. The key and data type can't be changed later.",
        ATTRIBUTE_KEY_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpCreateContactAttributeKeyInput,
      outputSchema: ZMcpContactAttributeKeyOutput,
      audit: { action: "created", targetType: "contactAttributeKey" },
      annotations: WRITE_ANNOTATIONS,
    },
    [{ permission: "contactAttributes", level: "write" }],
    async (
      { contactDirectoryId, key, name, description, dataType }: TMcpCreateContactAttributeKeyInput,
      ctx
    ) =>
      runMcpMutation(
        ctx,
        { action: "created", resource: "contactAttributeKey", logContext: { contactDirectoryId } },
        async ({ authentication, requestId, auditLog }) => {
          const body = parseOperationBody(
            ZV3CreateContactAttributeKeyBody,
            withoutUndefined({ key, name, description, dataType }),
            requestId
          );
          if (!body.ok) return body.response;
          return createV3ContactAttributeKey({
            contactDirectoryId,
            body: body.data,
            authentication,
            requestId,
            instance: MCP_API_ROUTE,
            auditLog,
          });
        }
      )
  );

  registerMcpTool(
    server,
    "update_contact_attribute_key",
    {
      title: "Update contact attribute key",
      description: [
        "Change a custom contact attribute key's name or description; fields you leave out stay as they are. Default keys (email, userId and the like) can't be changed.",
        "Pass expectedUpdatedAt (the key's updatedAt) to refuse the change with 409 if it changed since you read it.",
        ATTRIBUTE_KEY_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpUpdateContactAttributeKeyInput,
      outputSchema: ZMcpContactAttributeKeyOutput,
      audit: { action: "updated", targetType: "contactAttributeKey", targetIdArg: "contactAttributeKeyId" },
      // Not destructive: only the label and description change, renaming back restores them, and the audit
      // log keeps the old ones (`RECOVERABLE` in tool-annotations.test.ts).
      annotations: WRITE_ANNOTATIONS,
    },
    [{ permission: "contactAttributes", level: "write" }],
    async (
      {
        contactDirectoryId,
        contactAttributeKeyId,
        name,
        description,
        expectedUpdatedAt,
      }: TMcpUpdateContactAttributeKeyInput,
      ctx
    ) =>
      runMcpMutation(
        ctx,
        {
          action: "updated",
          resource: "contactAttributeKey",
          logContext: { contactDirectoryId, contactAttributeKeyId },
        },
        async ({ authentication, requestId, auditLog }) => {
          const body = parseOperationBody(
            ZV3PatchContactAttributeKeyBody,
            withoutUndefined({ name, description, expectedUpdatedAt }),
            requestId
          );
          if (!body.ok) return body.response;
          return patchV3ContactAttributeKey({
            contactDirectoryId,
            contactAttributeKeyId,
            body: body.data,
            authentication,
            requestId,
            instance: MCP_API_ROUTE,
            auditLog,
          });
        }
      )
  );
}

/** The fields the agent sent, as the REST body would carry them. */
const withoutUndefined = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

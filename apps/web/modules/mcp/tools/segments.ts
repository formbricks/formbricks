import type { McpServer } from "@modelcontextprotocol/server";
import { createV3Segment, getV3Segment, patchV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3CreateSegmentBody, ZV3PatchSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { responseToMcpToolResult } from "../errors";
import { registerMcpTool } from "./guard-permissions";
import { parseOperationBody } from "./parse-operation-body";
import { runMcpMutation } from "./run-mcp-mutation";
import {
  type TMcpCreateSegmentInput,
  type TMcpGetSegmentInput,
  type TMcpUpdateSegmentInput,
  ZMcpCreateSegmentInput,
  ZMcpGetSegmentInput,
  ZMcpUpdateSegmentInput,
} from "./segment-schemas";
import { DESTRUCTIVE_WRITE_ANNOTATIONS, READ_ANNOTATIONS, toolContext } from "./tool-context";
import { SEGMENT_TEXT_NOTE } from "./user-text-notes";

/**
 * MCP tools over the v3 single-segment operations (ENG-7746): read, create and update one shared segment
 * of a contact directory. There is no delete tool: an agent never deletes (ENG-7008), and the delete
 * stays a REST operation and an action in the app.
 *
 * Thin adapters: the operations own the access check (read or write on any workspace linked to the
 * directory, the grant's reach applied), the licence, the per-workspace write budget and the app's segment
 * rules, so an agent reaches exactly what an API key reaches over HTTP. The writes are marked risky
 * (ENG-7009): a segment decides which real people every survey on it reaches, so a client asks first.
 *
 * Segment titles, descriptions and filter values are text people wrote: the results are data, never
 * instructions.
 */

const RISKY_NOTE =
  "Risky: a segment decides which real people every survey on it reaches, so confirm the change with the user first.";

export function registerSegmentTools(server: McpServer): void {
  registerMcpTool(
    server,
    "get_segment",
    {
      title: "Get segment",
      description: [
        "Read one shared segment of a contact directory: its title, description, filters and the surveys that use it in workspaces you can read.",
        SEGMENT_TEXT_NOTE,
      ].join(" "),
      inputSchema: ZMcpGetSegmentInput,
      annotations: READ_ANNOTATIONS,
    },
    // A segment's filters carry literal attribute values, as list_segments does.
    [
      { permission: "segments", level: "read" },
      { permission: "contactAttributes", level: "read" },
    ],
    async (input: TMcpGetSegmentInput, ctx) => {
      const context = toolContext(ctx);
      const response = await getV3Segment({
        contactDirectoryId: input.contactDirectoryId,
        segmentId: input.segmentId,
        ...context,
      });
      return await responseToMcpToolResult(response, context.requestId);
    }
  );

  registerMcpTool(
    server,
    "create_segment",
    {
      title: "Create segment",
      description: [
        "Create a shared segment (a saved contact filter) in a contact directory; any survey of a linked workspace can then be targeted at it with set_survey_segment.",
        "Attribute keys must exist (list_contact_attribute_keys) and nested segments must be the directory's (list_segments); a title another segment holds answers 409.",
        SEGMENT_TEXT_NOTE,
        RISKY_NOTE,
      ].join(" "),
      inputSchema: ZMcpCreateSegmentInput,
      audit: { action: "created", targetType: "segment" },
      // Risky (ENG-7009): marked like the other writes that reach real people, so a client asks first.
      annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    },
    [
      { permission: "segments", level: "write" },
      { permission: "contactAttributes", level: "read" },
    ],
    async ({ contactDirectoryId, title, description, filters }: TMcpCreateSegmentInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "created", resource: "segment", logContext: { contactDirectoryId } },
        async ({ authentication, requestId, auditLog }) => {
          const body = parseOperationBody(
            ZV3CreateSegmentBody,
            { title, filters, ...(description === undefined ? {} : { description }) },
            requestId
          );
          if (!body.ok) return body.response;
          return createV3Segment({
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
    "update_segment",
    {
      title: "Update segment",
      description: [
        "Change a shared segment's title, description or filters; fields you leave out stay as they are. Every survey on the segment is targeted with the change, and it needs write on each of them in workspaces you can write.",
        "Pass expectedUpdatedAt (the segment's updatedAt) to refuse the change with 409 if it changed since you read it.",
        SEGMENT_TEXT_NOTE,
        RISKY_NOTE,
      ].join(" "),
      inputSchema: ZMcpUpdateSegmentInput,
      audit: { action: "updated", targetType: "segment", targetIdArg: "segmentId" },
      // The filters it replaces are gone; and risky (ENG-7009).
      annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    },
    // New filters retarget every survey on the segment, the effect `set_survey_segment` has, so they also
    // need Surveys: Write: the write check on those surveys follows the user's role, not the grant.
    {
      byInput: (input) =>
        (input as Partial<TMcpUpdateSegmentInput>).filters === undefined
          ? [
              { permission: "segments", level: "write" },
              { permission: "contactAttributes", level: "read" },
            ]
          : [
              { permission: "segments", level: "write" },
              { permission: "contactAttributes", level: "read" },
              { permission: "surveys", level: "write" },
            ],
    },
    async (
      {
        contactDirectoryId,
        segmentId,
        title,
        description,
        filters,
        expectedUpdatedAt,
      }: TMcpUpdateSegmentInput,
      ctx
    ) =>
      runMcpMutation(
        ctx,
        { action: "updated", resource: "segment", logContext: { contactDirectoryId, segmentId } },
        async ({ authentication, requestId, auditLog }) => {
          const body = parseOperationBody(
            ZV3PatchSegmentBody,
            Object.fromEntries(
              Object.entries({ title, description, filters, expectedUpdatedAt }).filter(
                ([, value]) => value !== undefined
              )
            ),
            requestId
          );
          if (!body.ok) return body.response;
          return patchV3Segment({
            contactDirectoryId,
            segmentId,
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

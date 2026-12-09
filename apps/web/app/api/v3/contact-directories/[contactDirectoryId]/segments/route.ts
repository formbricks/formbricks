/**
 * /api/v3/contact-directories/{contactDirectoryId}/segments — the directory's saved segments (ADR 0070):
 * list them (GET), searched, sorted and counted on the server, with read on any workspace linked to the
 * directory, or create one (POST), with write on any of them. Contacts-licence gated (the app's
 * advanced-targeting licence). A segment's surveys are only those of linked workspaces the caller can read.
 *
 * Thin adapters: the orchestration lives in the operations, which the MCP `list_segments` and
 * `create_segment` tools call too.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { listV3Segments } from "@/app/api/v3/segments/lib/operations";
import { createV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3CreateSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactDirectoryIdParams },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    listV3Segments({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      searchParams: new URL(req.url).searchParams,
      authentication,
      requestId,
      instance,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "created",
  targetType: "segment",
  schemas: { params: ZV3ContactDirectoryIdParams, body: ZV3CreateSegmentBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3Segment({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

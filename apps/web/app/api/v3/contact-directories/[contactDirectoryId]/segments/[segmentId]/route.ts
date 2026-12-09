/**
 * /api/v3/contact-directories/{contactDirectoryId}/segments/{segmentId} — read (GET), change (PATCH) and
 * delete (DELETE) one shared segment of a contact directory (ADR 0070). Read or write on any workspace
 * linked to the directory, Contacts-licence gated (the app's advanced-targeting licence). An unknown
 * directory, one the caller can't reach, a segment of another directory and a survey's own private
 * segment all answer 403.
 *
 * Thin adapters: the operations own the access check and the writes; `get_segment` and `update_segment`
 * call them too. The delete has no MCP tool (agents never delete).
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { deleteV3Segment, getV3Segment, patchV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3PatchSegmentBody, ZV3SegmentIdParams } from "@/app/api/v3/segments/lib/write-schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SegmentIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3Segment({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "segment",
  schemas: { params: ZV3SegmentIdParams, body: ZV3PatchSegmentBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    patchV3Segment({
      ...parsedInput.params,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "both",
  action: "deleted",
  targetType: "segment",
  schemas: { params: ZV3SegmentIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteV3Segment({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});

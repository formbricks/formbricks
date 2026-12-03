/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/segments — the directory's saved segments
 * (ADR 0065), searched, sorted and counted on the server. Read on any workspace linked to the directory;
 * Contacts-licence gated. A segment's surveys are only those of linked workspaces the caller can read.
 *
 * Thin adapter: the orchestration lives in the operation, which the MCP `list_segments` tool calls too.
 */
import { ZV3ContactDirectoryIdParams } from "@/app/api/v3/contact-directories/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listV3Segments } from "@/app/api/v3/segments/lib/operations";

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

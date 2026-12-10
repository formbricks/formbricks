/**
 * GET /api/v3/contact-directories/{contactDirectoryId}/targeted-surveys — the surveys each linked
 * workspace's unlinking would cut off, grouped by workspace. Contact directories read; an unknown or
 * unreachable directory answers 403.
 *
 * Thin adapter over the operation the MCP `list_contact_directory_targeted_surveys` tool calls too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { ZV3ContactDirectoryIdParams } from "../../lib/schemas";
import { listV3ContactDirectoryTargetedSurveys } from "../../lib/workspace-link-operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3ContactDirectoryTargetedSurveys({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      authentication,
      requestId,
      instance,
    }),
});

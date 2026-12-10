/**
 * POST /api/v3/contact-directories/{contactDirectoryId}/archive — set aside a contact directory no
 * workspace uses (409 while one does, ADR 0064).
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { archiveV3ContactDirectory } from "../../lib/operations";
import { ZV3ContactDirectoryIdParams } from "../../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "archived",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    archiveV3ContactDirectory({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

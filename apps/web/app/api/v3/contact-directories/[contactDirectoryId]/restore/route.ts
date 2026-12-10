/**
 * POST /api/v3/contact-directories/{contactDirectoryId}/restore — bring an archived contact directory
 * back, with no workspace linked (ADR 0064).
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { restoreV3ContactDirectory } from "../../lib/operations";
import { ZV3ContactDirectoryIdParams } from "../../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "restored",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    restoreV3ContactDirectory({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { duplicateBrandKitOperation } from "../../lib/operations";
import { ZBrandKitParams } from "../../schemas";

/**
 * `POST /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}/copies`: duplicate a kit, for
 * the kit card's Duplicate. Internal (session only, no OpenAPI entry); owners and managers only.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams },
  action: "created",
  targetType: "brandKit",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    duplicateBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      requestId,
      instance,
      auditLog,
    }),
});

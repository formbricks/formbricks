import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { updateOrganizationBrandingOperation } from "./lib/operations";
import { ZOrganizationBrandingParams, ZOrganizationBrandingPatchBody } from "./schemas";

/** `PATCH /api/internal/organizations/{organizationId}/branding`: the general settings page's branding toggles. */
export const PATCH = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZOrganizationBrandingParams, body: ZOrganizationBrandingPatchBody },
  action: "updated",
  targetType: "organization",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    updateOrganizationBrandingOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

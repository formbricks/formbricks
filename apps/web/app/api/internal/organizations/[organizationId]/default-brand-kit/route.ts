import { setOrganizationDefaultBrandKitOperation } from "@/app/api/internal/organizations/[organizationId]/brand-kits/lib/operations";
import {
  ZBrandKitsParams,
  ZOrganizationDefaultBrandKitBody,
} from "@/app/api/internal/organizations/[organizationId]/brand-kits/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

/**
 * `PUT /api/internal/organizations/{organizationId}/default-brand-kit`: make a kit the Organization default
 * kit, the kit new workspaces start with (ENG-7666, the kit card's "Make organization default"). Owners and
 * managers only (`brandKit.manage` on the kit).
 */
export const PUT = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitsParams, body: ZOrganizationDefaultBrandKitBody },
  action: "updated",
  targetType: "organization",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    setOrganizationDefaultBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

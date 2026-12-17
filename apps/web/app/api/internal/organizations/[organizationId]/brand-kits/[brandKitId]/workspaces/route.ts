import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listBrandKitWorkspacesOperation } from "../../lib/operations";
import { ZBrandKitParams } from "../../schemas";

/**
 * `GET /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}/workspaces`: the kit editor's
 * Settings tab (ENG-7666) — every workspace of the organization with whether the kit is available there,
 * its Workspace default kit and how many of its surveys use the kit. Owners and managers only.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listBrandKitWorkspacesOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      requestId,
      instance,
    }),
});

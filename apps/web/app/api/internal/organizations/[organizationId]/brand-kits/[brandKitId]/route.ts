import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { deleteBrandKitOperation, getBrandKitOperation, updateBrandKitOperation } from "../lib/operations";
import { ZBrandKitDeleteQuery, ZBrandKitParams, ZBrandKitUpdateBody } from "../schemas";

/** `GET /api/internal/organizations/{organizationId}/brand-kits/{brandKitId}`: one kit, for the kit editor. */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      requestId,
      instance,
    }),
});

/**
 * `PATCH …/brand-kits/{brandKitId}`: rename a kit or save the kit editor's Style tab. Applies to every
 * survey using the kit at once.
 */
export const PATCH = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams, body: ZBrandKitUpdateBody },
  action: "updated",
  targetType: "brandKit",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    updateBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

/**
 * `DELETE …/brand-kits/{brandKitId}`: delete a kit nothing uses; 409 `brand_kit_in_use` otherwise. With
 * `?replacementBrandKitId=`, the kit's surveys and workspaces switch to that kit and it is deleted.
 */
export const DELETE = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitParams, query: ZBrandKitDeleteQuery },
  action: "deleted",
  targetType: "brandKit",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    deleteBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      brandKitId: parsedInput.params.brandKitId,
      replacementBrandKitId: parsedInput.query.replacementBrandKitId,
      requestId,
      instance,
      auditLog,
    }),
});

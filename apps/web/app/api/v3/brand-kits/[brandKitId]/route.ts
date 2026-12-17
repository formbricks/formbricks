/**
 * GET    /api/v3/brand-kits/{brandKitId} — one kit.
 * PATCH  /api/v3/brand-kits/{brandKitId} — change its look, CSS, images, lock or availability.
 * DELETE /api/v3/brand-kits/{brandKitId} — delete a kit nothing uses.
 *
 * See `../lib/access.ts` for who reaches a kit and `../lib/operations.ts` for the rules.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { deleteV3BrandKit, getV3BrandKit, patchV3BrandKit } from "../lib/operations";
import { ZV3BrandKitParams, ZV3BrandKitPatchBody } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { params: ZV3BrandKitParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3BrandKit({ authentication, brandKitId: parsedInput.params.brandKitId, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "updated",
  targetType: "brandKit",
  schemas: { params: ZV3BrandKitParams, query: ZV3EmptyQuery, body: ZV3BrandKitPatchBody },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    patchV3BrandKit({
      authentication,
      brandKitId: parsedInput.params.brandKitId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "deleted",
  targetType: "brandKit",
  schemas: { params: ZV3BrandKitParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    deleteV3BrandKit({
      authentication,
      brandKitId: parsedInput.params.brandKitId,
      requestId,
      instance,
      auditLog,
    }),
});

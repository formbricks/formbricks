import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { createBrandKitOperation, listBrandKitsOperation } from "./lib/operations";
import { ZBrandKitCreateBody, ZBrandKitsParams } from "./schemas";

/**
 * `GET /api/internal/organizations/{organizationId}/brand-kits`: the organization's brand kits with where
 * each is the default and how many surveys use it, for Organization settings › Brand kits (ENG-7662).
 * Internal (session only, no OpenAPI entry); owners and managers only. Reads aren't audited.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitsParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listBrandKitsOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      requestId,
      instance,
    }),
});

/** `POST /api/internal/organizations/{organizationId}/brand-kits`: a new kit, by name. */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZBrandKitsParams, body: ZBrandKitCreateBody },
  action: "created",
  targetType: "brandKit",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    createBrandKitOperation({
      authentication,
      organizationId: parsedInput.params.organizationId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

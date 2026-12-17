/**
 * GET  /api/v3/brand-kits?organizationId=…&limit=…&cursor=… — a page of the organization's brand kits.
 * POST /api/v3/brand-kits — create a kit.
 *
 * Owners and Managers (session), or an API key of the organization with Access Control read (GET) /
 * write (POST). See `lib/access.ts` and `lib/operations.ts`.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { createV3BrandKit, listV3BrandKits } from "./lib/operations";
import { ZV3BrandKitCreateBody, ZV3BrandKitListQuery } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { query: ZV3BrandKitListQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3BrandKits({
      authentication,
      organizationId: parsedInput.query.organizationId,
      limit: parsedInput.query.limit,
      cursor: parsedInput.query.cursor,
      requestId,
      instance,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "created",
  targetType: "brandKit",
  schemas: { query: ZV3EmptyQuery, body: ZV3BrandKitCreateBody },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    createV3BrandKit({ authentication, body: parsedInput.body, requestId, instance, auditLog }),
});

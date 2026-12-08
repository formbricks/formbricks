/**
 * GET   /api/v3/organizations/{organizationId} — the organization with its Organization default kit.
 * PATCH /api/v3/organizations/{organizationId} — set `defaultBrandKitId` (owners and managers, or an
 *       API key with Access Control write).
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import {
  ZV3OrganizationParams,
  ZV3OrganizationPatchBody,
  getV3Organization,
  patchV3Organization,
} from "./lib/organization-resource";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3OrganizationParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3Organization({
      authentication,
      organizationId: parsedInput.params.organizationId,
      requestId,
      instance,
    }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "organization",
  schemas: { params: ZV3OrganizationParams, query: ZV3EmptyQuery, body: ZV3OrganizationPatchBody },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    patchV3Organization({
      authentication,
      organizationId: parsedInput.params.organizationId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

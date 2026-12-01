import "server-only";
import { requireActionAccess } from "@/app/api/internal/lib/action-access";
import { requireOrgActionAccess } from "@/app/api/internal/lib/organization-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getBrandKitOrganizationId } from "@/modules/brand-kits/lib/kits";

type TAccessParams = {
  authentication: TV3Authentication;
  organizationId: string;
  requestId: string;
  instance?: string;
};

/**
 * Owners and managers of the organization (`organization.manage`, decision ENG-7131), for reads as well as
 * writes: the list shows every workspace's kit and survey counts. Never an API key (session only).
 */
export const requireBrandKitsOrgAccess = (
  params: TAccessParams
): Promise<Response | { organizationId: string; userId: string }> =>
  requireOrgActionAccess({ ...params, action: "organization.manage" });

/**
 * The same people for one kit, asked as the kit's own `brandKit.manage` (ADR-0066). A kit of another
 * organization, or an unknown kit, answers the same 403 as one the caller can't manage, so kit ids can't be
 * probed through the organization in the path.
 */
export async function requireBrandKitAccess({
  brandKitId,
  ...params
}: TAccessParams & { brandKitId: string }): Promise<Response | { organizationId: string; userId: string }> {
  const organizationId = await getBrandKitOrganizationId(brandKitId);
  if (organizationId !== params.organizationId) {
    return problemForbidden(params.requestId, undefined, params.instance);
  }
  const access = await requireActionAccess({
    authentication: params.authentication,
    action: "brandKit.manage",
    resource: { type: "brandKit", id: brandKitId },
    requestId: params.requestId,
    instance: params.instance,
  });
  if (access instanceof Response) return access;
  return { organizationId, userId: access.userId };
}

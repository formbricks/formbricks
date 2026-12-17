import type { TOrganizationBrandingPatchBody } from "@/app/api/internal/organizations/[organizationId]/branding/schemas";
import type { TOrganizationBrandingResource } from "@/app/api/internal/organizations/[organizationId]/branding/serializers";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

/** Show or hide the Formbricks badge on the organization's link or in-app surveys, or its respondent-email line. */
export const updateOrganizationBranding = ({
  organizationId,
  body,
}: {
  organizationId: string;
  body: TOrganizationBrandingPatchBody;
}) =>
  sendApiRequest<TOrganizationBrandingResource>(
    `/api/internal/organizations/${encodeURIComponent(organizationId)}/branding`,
    { method: "PATCH", body }
  );

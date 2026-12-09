import "server-only";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getOrganization } from "@/lib/organization/service";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";

type TBrandingInput = Readonly<{
  inAppSurveyBranding?: boolean;
  linkSurveyBranding?: boolean;
  emailBranding?: boolean;
}>;

/**
 * The remove-branding licence gate on the organization's branding write. Setting any field at all
 * needs the licence, re-showing the badge included, as it always has (ENG-6840).
 */
export const assertBrandingChangeAllowed = async (
  organizationId: string,
  data: TBrandingInput
): Promise<void> => {
  if (
    data.inAppSurveyBranding === undefined &&
    data.linkSurveyBranding === undefined &&
    data.emailBranding === undefined
  ) {
    return;
  }

  const organization = await getOrganization(organizationId);
  if (!organization) {
    throw new ResourceNotFoundError("Organization", organizationId);
  }

  if (await getRemoveBrandingPermission(organizationId)) return;

  if (data.inAppSurveyBranding !== undefined) {
    throw new OperationNotAllowedError("You are not allowed to remove in-app branding");
  }
  if (data.linkSurveyBranding !== undefined) {
    throw new OperationNotAllowedError("You are not allowed to remove link survey branding");
  }
  throw new OperationNotAllowedError("You are not allowed to remove email branding");
};

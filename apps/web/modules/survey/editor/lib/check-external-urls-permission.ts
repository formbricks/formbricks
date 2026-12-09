import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurvey } from "@formbricks/types/surveys/types";
import { addsExternalCtaUrl, addsExternalEndingLink } from "@/lib/survey/external-button-links";
import { addsRichTextLink } from "@/lib/survey/rich-text-links";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";

/**
 * Checks if external URLs can be added or modified for the given organization.
 * Grandfathers existing external URLs (allows keeping them even on free plan).
 *
 * @param { string } organizationId  The ID of the organization to check.
 * @param { TSurvey } newSurvey  The new survey state.
 * @param { TSurvey | null } oldSurvey  The old survey state (or null for new surveys).
 * @returns { Promise<void> }  A promise that resolves if the permission is granted.
 * @throws { ResourceNotFoundError }  If the organization is not found.
 * @throws { OperationNotAllowedError }  If external URLs are not allowed and new/changed URLs are detected.
 */
export const checkExternalUrlsPermission = async (
  organizationId: string,
  newSurvey: TSurvey,
  oldSurvey: TSurvey | null
): Promise<void> => {
  const organizationBilling = await getOrganizationBilling(organizationId);
  if (!organizationBilling) {
    throw new ResourceNotFoundError("Organization", organizationId);
  }

  const isExternalUrlsAllowed = await getExternalUrlsPermission(organizationId);
  if (isExternalUrlsAllowed) {
    return;
  }

  // Check ending cards for new/changed button links
  if (addsExternalEndingLink(newSurvey, oldSurvey)) {
    throw new OperationNotAllowedError(
      "External URLs are not enabled for this organization. Upgrade to use external button links."
    );
  }

  // Check CTA questions for new/changed external button URLs
  if (addsExternalCtaUrl(newSurvey, oldSurvey)) {
    throw new OperationNotAllowedError(
      "External URLs are not enabled for this organization. Upgrade to use external CTA buttons."
    );
  }

  // Check rich text (headlines, subheaders, welcome and ending cards) for new links (ENG-3891)
  if (addsRichTextLink(newSurvey, oldSurvey)) {
    throw new OperationNotAllowedError(
      "External URLs are not enabled for this organization. Upgrade to use links in survey text."
    );
  }
};

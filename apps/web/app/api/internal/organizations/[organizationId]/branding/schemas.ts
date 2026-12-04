import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { ZOrganizationBrandingUpdateInput } from "@/modules/ee/whitelabel/remove-branding/types/branding";

export const ZOrganizationBrandingParams = z.object({ organizationId: ZId }).strict();

/** Whether link and in-app surveys show the Formbricks badge. Either or both, never neither. */
export const ZOrganizationBrandingPatchBody = ZOrganizationBrandingUpdateInput.strict().refine(
  (body) => body.linkSurveyBranding !== undefined || body.inAppSurveyBranding !== undefined,
  { error: "Provide at least one field to update." }
);

export type TOrganizationBrandingPatchBody = z.infer<typeof ZOrganizationBrandingPatchBody>;

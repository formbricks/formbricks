import { z } from "zod";

/** A change to the organization's branding: whether link and in-app surveys show the Formbricks badge. */
export const ZOrganizationBrandingUpdateInput = z.object({
  linkSurveyBranding: z.boolean().optional(),
  inAppSurveyBranding: z.boolean().optional(),
});

export type TOrganizationBrandingUpdateInput = z.infer<typeof ZOrganizationBrandingUpdateInput>;

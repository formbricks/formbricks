import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { DatabaseError } from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";
import { type TOrganizationBrandingUpdateInput, ZOrganizationBrandingUpdateInput } from "../types/branding";
import type { TOrganizationBrandingSettings } from "./organization-branding";

const brandingSelect = { linkSurveyBranding: true, inAppSurveyBranding: true, emailBranding: true } as const;

/** The organization's branding, or null for an organization that does not exist. */
export const getOrganizationBranding = async (
  organizationId: string
): Promise<TOrganizationBrandingSettings | null> => {
  validateInputs([organizationId, ZId]);
  try {
    return await prisma.organization.findUnique({ where: { id: organizationId }, select: brandingSelect });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw new DatabaseError(error.message);
    throw error;
  }
};

/** Sets the organization's branding; answers it as stored. */
export const updateOrganizationBranding = async (
  organizationId: string,
  data: TOrganizationBrandingUpdateInput
): Promise<TOrganizationBrandingSettings> => {
  validateInputs([organizationId, ZId], [data, ZOrganizationBrandingUpdateInput]);
  try {
    return await prisma.organization.update({
      where: { id: organizationId },
      data: {
        linkSurveyBranding: data.linkSurveyBranding,
        inAppSurveyBranding: data.inAppSurveyBranding,
        emailBranding: data.emailBranding,
      },
      select: brandingSelect,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) throw new DatabaseError(error.message);
    throw error;
  }
};

import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { type TBrandKitLook, brandKitLookSelect } from "./kit-look";

/** The look of a survey's brand kit (ADR-0065). Throws `ResourceNotFoundError` for an unknown survey. */
export const getSurveyBrandKitLook = reactCache(async (surveyId: string): Promise<TBrandKitLook> => {
  const survey = await prisma.survey.findUnique({
    where: { id: surveyId },
    select: { brandKit: { select: brandKitLookSelect } },
  });
  if (!survey) {
    throw new ResourceNotFoundError("Survey", surveyId);
  }
  return survey.brandKit;
});

import { z } from "zod";
import { ZId } from "@formbricks/types/common";

export const ZSurveyPreviewEmailParams = z.object({ surveyId: ZId }).strict();

/** The distribution whose link the email carries; none for the survey's Survey link. */
export const ZSurveyPreviewEmailQuery = z.object({ distributionId: ZId.optional() }).strict();

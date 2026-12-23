import { z } from "zod";
import { ZId } from "@formbricks/types/common";

export const ZPreviewSurveyParams = z.object({ surveyId: ZId }).strict();

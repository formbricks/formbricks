import { z } from "zod";
import { ZId } from "@formbricks/types/common";

export const ZSurveyBrandKitParams = z.object({ surveyId: ZId }).strict();

import { z } from "zod";

export const surveyIdSchema = z
  .cuid2()
  .meta({
    id: "surveyId",
  })
  .describe("The ID of the survey");

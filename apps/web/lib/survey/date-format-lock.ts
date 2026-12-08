import "server-only";
import { prisma } from "@formbricks/database";

type TSurveyWithBlocks = {
  id: string;
  blocks: readonly { elements: readonly { type: string }[] }[];
};

/**
 * ENG-3944: whether the survey's responses lock the order of its date questions. Asks the database only
 * when the survey has a date question, so a save of any other survey costs no extra query.
 */
export const hasResponsesLockingDateFormats = async (survey: TSurveyWithBlocks): Promise<boolean> => {
  const hasDateQuestion = survey.blocks.some((block) =>
    block.elements.some((element) => element.type === "date")
  );
  if (!hasDateQuestion) return false;
  const response = await prisma.response.findFirst({
    where: { surveyId: survey.id },
    select: { id: true },
  });
  return response !== null;
};

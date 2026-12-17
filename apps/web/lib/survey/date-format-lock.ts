import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";

type TSurveyWithBlocks = {
  id: string;
  blocks: readonly { elements: readonly { type: string }[] }[];
};

/**
 * ENG-3944: whether the survey's responses lock the order of its date questions. Asks the database only
 * when the survey has a date question, so a save of any other survey costs no extra query. Pass the
 * caller's transaction client when there is one, so the read does not take a second connection.
 *
 * The editor's save (`updateSurveyInternal`) locks the survey row before calling this, so no response can
 * land before its write. The v3 patch reads before its write without that lock, so a response landing in
 * between lets one order change through there; like the published lock, that prevents accidents.
 */
export const hasResponsesLockingDateFormats = async (
  survey: TSurveyWithBlocks,
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  const hasDateQuestion = survey.blocks.some((block) =>
    block.elements.some((element) => element.type === "date")
  );
  if (!hasDateQuestion) return false;
  const response = await client.response.findFirst({
    where: { surveyId: survey.id },
    select: { id: true },
  });
  return response !== null;
};

/** Whether a patch body sends blocks: one without them cannot change a date question's order. */
export const patchSendsBlocks = (input: unknown): boolean =>
  typeof input === "object" && input !== null && "blocks" in input;

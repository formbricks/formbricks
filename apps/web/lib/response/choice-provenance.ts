import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { type TResponseChoiceIds, mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseData } from "@formbricks/types/responses";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";

/** Validate new identity claims against the survey; historical untouched claims keep their original meaning. */
export const validateCollectedChoiceIds = async (
  tx: Prisma.TransactionClient,
  surveyId: string,
  data: TResponseData,
  incoming: TResponseChoiceIds | undefined
): Promise<TResponseChoiceIds | undefined> => {
  if (incoming === undefined) return undefined;
  const shaped = mergeResponseChoiceIds(undefined, data, incoming, data);
  if (!Object.keys(shaped).length) return {};
  const survey = await tx.survey.findUnique({ where: { id: surveyId }, select: { blocks: true } });
  const blocks = (survey?.blocks ?? []) as TSurveyBlock[];
  const choices = new Map(
    blocks.flatMap((block) =>
      block.elements.flatMap((element) =>
        "choices" in element
          ? [[element.id, new Set(element.choices.map((choice) => choice.id))] as const]
          : []
      )
    )
  );
  return Object.fromEntries(
    Object.entries(shaped).flatMap(([elementId, ids]) => {
      const authored = choices.get(elementId);
      return authored ? [[elementId, ids.map((id) => (id !== null && authored.has(id) ? id : null))]] : [];
    })
  );
};

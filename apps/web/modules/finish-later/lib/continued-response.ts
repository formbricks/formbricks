import "server-only";
import { prisma } from "@formbricks/database";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseData, TResponseMeta, TResponseTtc } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { pickKeys } from "@/lib/utils/object";
import { getBrowserReadStorageKeys } from "@/modules/survey/lib/field-use";
import { VERIFIED_EMAIL_RESPONSE_KEY } from "@/modules/survey/link/lib/verify-email-gate";

/**
 * What continuing an unfinished response hands the browser (ADR 0090): the response's ID, its answers to
 * the survey's questions as they are now, the time spent per question and its language. Not what a Set value
 * computed, and no position: the survey replays its logic over the answers to find its place. The answer to
 * a question removed since is left out; it stays on the response. Null when the response is gone or finished.
 *
 * `embeddedData` is the response's own, only the fields the browser reads (ADR 0095). An invite sends its
 * invite's instead.
 *
 * It checks no access: the caller has checked the invite's token or the browser's continue key. With
 * `verifiedEmail`, the address the visitor verified, a response of another address or of none is null too.
 */
export const getContinuedResponse = async (
  responseId: string,
  survey: TSurvey,
  { verifiedEmail }: { verifiedEmail?: string } = {}
): Promise<{ continuedResponse: TSurveyContinuedResponse; embeddedData: TResponseData } | null> => {
  const response = await prisma.response.findUnique({
    where: { id: responseId },
    select: { id: true, finished: true, data: true, ttc: true, language: true, meta: true },
  });
  if (!response || response.finished) return null;

  const stored = response.data as TResponseData;
  if (verifiedEmail !== undefined && stored[VERIFIED_EMAIL_RESPONSE_KEY] !== verifiedEmail) return null;
  const questionIds = new Set(getElementsFromBlocks(survey.blocks).map((element) => element.id));
  const data = pickKeys(stored, questionIds);
  const choiceIds = mergeResponseChoiceIds(
    undefined,
    data,
    (response.meta as TResponseMeta | null)?.choiceIds,
    data
  );
  return {
    continuedResponse: {
      id: response.id,
      data,
      ...(Object.keys(choiceIds).length > 0 ? { choiceIds } : {}),
      ttc: pickKeys(response.ttc as TResponseTtc, questionIds),
      language: response.language,
    },
    embeddedData: pickKeys(stored, getBrowserReadStorageKeys(survey)),
  };
};

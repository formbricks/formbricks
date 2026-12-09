import { ZId } from "@formbricks/types/common";
import type { TResponseWithQuotas } from "@formbricks/types/responses";

/**
 * A response opened through a response link (`?responseId=<id>`, ADR 0089): the page opens its card
 * on load, also when it is not on the first page or the page's filters hide it, and says so when it
 * no longer exists.
 */
export type TLinkedResponse =
  | { kind: "none" }
  | { kind: "found"; response: TResponseWithQuotas }
  | { kind: "missing" };

/**
 * Loads the response a link names, by its ID and apart from the list, so neither the page the list is
 * on nor its filters decide whether it opens. `loadResponse` answers the response only when it is one
 * of this survey's; anything else, a value that is no ID included, reads as missing, the same as a
 * deleted response.
 */
export const loadLinkedResponse = async ({
  surveyId,
  responseIdParam,
  loadResponse,
}: {
  surveyId: string;
  responseIdParam: string | string[] | undefined;
  loadResponse: (surveyId: string, responseId: string) => Promise<TResponseWithQuotas | null>;
}): Promise<TLinkedResponse> => {
  if (responseIdParam === undefined) return { kind: "none" };
  const responseId = ZId.safeParse(responseIdParam);
  if (!responseId.success) return { kind: "missing" };

  const response = await loadResponse(surveyId, responseId.data);
  return response ? { kind: "found", response } : { kind: "missing" };
};

/**
 * The responses the card can show and step through: the list, with a linked response the list doesn't
 * hold put first. The table itself keeps showing the list alone.
 */
export const withLinkedResponse = <TRow extends { id: string }>(
  responses: TRow[],
  linked: TRow | null
): TRow[] => {
  if (!linked || responses.some((response) => response.id === linked.id)) return responses;
  return [linked, ...responses];
};

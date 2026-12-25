import "server-only";
import type { TResponseWithQuotaFull } from "@formbricks/types/quota";
import { getCrossOriginRefusal } from "@/app/lib/api/origin-check";
import {
  type TIssuedContinueSecret,
  findResponseByContinueKey,
  formatContinueKey,
  issueContinueSecret,
} from "./continue-key";
import { readFinishLater } from "./in-progress";
import {
  type TFinishLaterDistribution,
  clearContinueCookie,
  readContinueCookie,
  setContinueCookie,
} from "./link-cookie";
import type { TRespondentSave } from "./respondent-save";

/**
 * Finish later on the two public response calls of a survey link (ADR 0119). Those calls answer every origin,
 * so the cookie is set only for a page of our own origin; the save itself is never refused for it.
 */

type TLinkCreate = {
  /** What the create stores. */
  save: TRespondentSave;
  /** Gives the browser its key on the create's answer, once the response is known to be unfinished. */
  giveKey: (
    answer: Response,
    created: Pick<TResponseWithQuotaFull, "id" | "finished" | "quotaFull">
  ) => Response;
};

/**
 * Prepares a respondent's create. Only this save can give a key, never a later one: anyone who knows a
 * response's ID could otherwise save once and then read everything. No key without a distribution (Website &
 * App surveys), with an invite, which its token continues, or when the page didn't ask for one.
 */
export const prepareLinkCreate = (
  request: Request,
  {
    distributionCheck,
    input,
  }: {
    distributionCheck: { refused: true } | { refused: false; distribution: TFinishLaterDistribution | null };
    input: { finished: boolean; requestContinueKey?: true; inviteToken?: string | null };
  }
): TLinkCreate => {
  const answeredAt = new Date();
  const distribution = distributionCheck.refused ? null : distributionCheck.distribution;
  const mayGiveKey =
    distribution &&
    readFinishLater(distribution.finishLater)?.enabled &&
    input.requestContinueKey &&
    !input.finished &&
    input.inviteToken == null &&
    getCrossOriginRefusal(request) === null;
  if (!mayGiveKey) return { save: { answeredAt }, giveKey: (answer) => answer };

  const issued: TIssuedContinueSecret = issueContinueSecret();
  return {
    save: { answeredAt, continueKeyHash: issued.hash },
    giveKey: (answer, created) => {
      // A quota that ends the survey finished the response in the same create.
      if (created.finished || created.quotaFull?.action === "endSurvey") return answer;
      setContinueCookie(answer, request, {
        distribution,
        key: formatContinueKey(created.id, issued.secret),
        lastAnsweredAt: answeredAt,
        now: answeredAt,
      });
      return answer;
    },
  };
};

/**
 * After a later save: renews the key the browser holds for this response, or removes it once the response is
 * finished. A save without the right key changes no cookie.
 */
export const renewLinkKeyAfterSave = async (
  answer: Response,
  request: Request,
  { distribution, responseId }: { distribution: TFinishLaterDistribution | null; responseId: string }
): Promise<Response> => {
  if (!distribution) return answer;
  const key = readContinueCookie(request.headers.get("cookie"), distribution.id);
  if (!key?.startsWith(`${responseId}.`) || getCrossOriginRefusal(request) !== null) return answer;

  const response = await findResponseByContinueKey(key);
  if (response?.finished) clearContinueCookie(answer, request, distribution.id);
  else if (response?.isKeyValid) {
    setContinueCookie(answer, request, {
      distribution,
      key,
      lastAnsweredAt: response.lastAnsweredAt,
      now: new Date(),
    });
  }
  return answer;
};

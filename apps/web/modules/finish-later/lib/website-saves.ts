import "server-only";
import type { TResponseWithQuotaFull } from "@formbricks/types/quota";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createContinueSecret, formatContinueKey, hashContinueSecret } from "./continue-key";
import { readFinishLater } from "./in-progress";
import { type TRespondentSave, isFinishedByCreate } from "./respondent-save";

type TWebsiteCreate = {
  /** What the create stores beside its time. */
  save: Pick<TRespondentSave, "continueKeyHash">;
  /** The key as the create's answer carries it, once the response is known to be unfinished. */
  getAnswerFields: (created: Pick<TResponseWithQuotaFull, "id" | "finished" | "quotaFull">) => {
    continueKey?: string;
  };
};

/**
 * Finish later on the create of a Website & App survey (ADR 0124). The page is another website, so the key
 * goes back in the answer instead of a cookie, and only to a script that asked for it: the old script never
 * does. A mobile app sends the secret it was given before the survey opened. As on a link, no later save can
 * give one.
 */
export const prepareWebsiteCreate = (
  survey: Pick<TSurvey, "type" | "finishLater">,
  input: { finished: boolean; requestContinueKey?: true; continueSecret?: string }
): TWebsiteCreate => {
  const mayGiveKey =
    survey.type === "app" &&
    readFinishLater(survey.finishLater)?.enabled &&
    (input.requestContinueKey ?? input.continueSecret) &&
    !input.finished;
  if (!mayGiveKey) return { save: {}, getAnswerFields: () => ({}) };

  const secret = input.continueSecret ?? createContinueSecret();
  return {
    save: { continueKeyHash: hashContinueSecret(secret) },
    getAnswerFields: (created) =>
      isFinishedByCreate(created) ? {} : { continueKey: formatContinueKey(created.id, secret) },
  };
};

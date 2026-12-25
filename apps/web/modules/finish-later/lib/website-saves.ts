import "server-only";
import type { TResponseWithQuotaFull } from "@formbricks/types/quota";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { formatContinueKey, issueContinueSecret } from "./continue-key";
import { readFinishLater } from "./in-progress";
import type { TRespondentSave } from "./respondent-save";

type TWebsiteCreate = {
  /** What the create stores beside its time. */
  save: Pick<TRespondentSave, "continueKeyHash">;
  /** The key as the create's answer carries it, once the response is known to be unfinished. */
  getAnswerFields: (created: Pick<TResponseWithQuotaFull, "id" | "finished" | "quotaFull">) => {
    continueKey?: string;
  };
};

/**
 * Finish later on the create of a Website & App survey (ADR 0119). The page is another website, so the key
 * goes back in the answer instead of a cookie, and only to a script that asked for it: the old script and the
 * mobile SDKs never do. As on a link, no later save can give one.
 */
export const prepareWebsiteCreate = (
  survey: Pick<TSurvey, "type" | "finishLater">,
  input: { finished: boolean; requestContinueKey?: true }
): TWebsiteCreate => {
  const mayGiveKey =
    survey.type === "app" &&
    readFinishLater(survey.finishLater)?.enabled &&
    input.requestContinueKey &&
    !input.finished;
  if (!mayGiveKey) return { save: {}, getAnswerFields: () => ({}) };

  const { secret, hash } = issueContinueSecret();
  return {
    save: { continueKeyHash: hash },
    // A quota that ends the survey finished the response in the same create.
    getAnswerFields: (created) =>
      created.finished || created.quotaFull?.action === "endSurvey"
        ? {}
        : { continueKey: formatContinueKey(created.id, secret) },
  };
};

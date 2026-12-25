import type { Prisma } from "@formbricks/database/prisma";
import type { TResponseWithQuotaFull } from "@formbricks/types/quota";

/**
 * What a respondent's own create stores for Finish later. A route sets it beside the parsed input, never from
 * it: a management create, an import or an example response has none.
 */
export type TRespondentSave = {
  answeredAt: Date;
  /** Set when the save gives the browser a key (ADR 0119). */
  continueKeyHash?: string;
};

export const getRespondentSaveColumns = (
  save: TRespondentSave | undefined
): Pick<Prisma.ResponseCreateInput, "lastAnsweredAt" | "continueKeyHash"> =>
  save ? { lastAnsweredAt: save.answeredAt, continueKeyHash: save.continueKeyHash } : {};

/** Whether the create left the response finished: by itself, or by a quota that ends the survey. */
export const isFinishedByCreate = (
  created: Pick<TResponseWithQuotaFull, "finished" | "quotaFull">
): boolean => created.finished || created.quotaFull?.action === "endSurvey";

/**
 * What an update changes: the time only on the respondent's own save, the key's end on every finish. Every
 * update that can write `finished` spreads this, or a response reopened later could be continued again.
 */
export const getFinishLaterUpdateColumns = ({
  answeredAt,
  finished,
}: {
  answeredAt?: Date;
  finished: boolean | undefined;
}): { lastAnsweredAt?: Date; continueKeyHash?: null } => ({
  ...(answeredAt && { lastAnsweredAt: answeredAt }),
  // A finished response can't be continued, also when a quota or a teammate finished it (ADR 0119).
  ...(finished && { continueKeyHash: null }),
});

import type { Prisma } from "@formbricks/database/prisma";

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

/** What an update changes: the time only on the respondent's own save, the key's end on every finish. */
export const getFinishLaterUpdateColumns = ({
  answeredAt,
  finished,
}: {
  answeredAt: Date | undefined;
  finished: boolean;
}): Pick<Prisma.ResponseUpdateInput, "lastAnsweredAt" | "continueKeyHash"> => ({
  ...(answeredAt && { lastAnsweredAt: answeredAt }),
  // A finished response can't be continued, also when a quota or a teammate finished it (ADR 0119).
  ...(finished && { continueKeyHash: null }),
});

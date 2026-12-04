import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import type { TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import type { TResponseData } from "@formbricks/types/responses";
import type { TIngestContractSurvey } from "@/lib/response/ingest";
import { type TSurveyInviteAccess, type TSurveyInviteGateSurvey, decideSurveyInviteAccess } from "./gate";
import { type TSurveyInviteForLink, lockSurveyInvite, resolveSurveyInviteEmbeddedData } from "./link";

/**
 * A response saved through an invite link (ADR 0071): the checks the save repeats under the invite's row
 * lock, and the invite's Embedded Data over what the browser sent. The public response routes call these;
 * what a refusal answers is theirs.
 */

/** The gate refused a save once the invite's row was locked: the invite changed since the route checked. */
export class SurveyInviteWriteRefusedError extends Error {
  constructor(readonly access: Exclude<TSurveyInviteAccess, { decision: "allow" }>) {
    super(`Survey invite write refused: ${access.decision}`);
    this.name = "SurveyInviteWriteRefusedError";
  }
}

/**
 * A create found the invite's response already there once it held the invite's lock: another tab or a
 * retried create made it first. The route continues that response instead (ADR 0071).
 */
export class SurveyInviteResponseExistsError extends Error {
  constructor(readonly responseId: string) {
    super("The survey invite already has a response");
    this.name = "SurveyInviteResponseExistsError";
  }
}

/** What a create through an invite link carries into its transaction, beside the parsed input. */
export type TSurveyInviteCreate = { inviteId: string; survey: TSurveyInviteGateSurvey };

/**
 * Inside a create's transaction, before the response is written: lock the invite and decide again, so two
 * creates at once write one response (the second continues it) and a revoke or an expiry that landed after
 * the route's check still refuses.
 */
export const claimSurveyInviteForCreate = async (
  tx: Prisma.TransactionClient,
  { inviteId, survey }: TSurveyInviteCreate
): Promise<void> => {
  const invite = await lockSurveyInvite(tx, inviteId);
  const access = decideSurveyInviteAccess({
    intent: "create",
    invite,
    survey,
    now: new Date(),
    call: { surveyId: survey.id, workspaceId: survey.workspaceId, carriesIdentity: false },
  });
  if (access.decision !== "allow") throw new SurveyInviteWriteRefusedError(access);
  if (access.continuesResponseId) throw new SurveyInviteResponseExistsError(access.continuesResponseId);
};

/**
 * Inside an update's transaction, after the response's row is locked: an invite's response takes only a
 * save that carries its invite's token, and nothing once the invite is revoked. `lockedInviteId` is the
 * locked response's invite; `tokenInviteId` the invite the call's token named, if it carried one.
 */
export const assertSurveyInviteUpdate = async (
  tx: Prisma.TransactionClient,
  {
    lockedInviteId,
    tokenInviteId,
    hasToken,
    survey,
    workspaceId,
  }: {
    lockedInviteId: string | null;
    tokenInviteId: string | null;
    hasToken: boolean;
    survey: TSurveyInviteGateSurvey | null;
    workspaceId: string;
  }
): Promise<void> => {
  const invite = tokenInviteId ? await lockSurveyInvite(tx, tokenInviteId) : null;
  const access = decideSurveyInviteAccess({
    intent: "update",
    invite,
    survey,
    now: new Date(),
    hasToken,
    call: {
      workspaceId,
      response: { surveyId: survey?.id ?? invite?.surveyId ?? "", inviteId: lockedInviteId },
    },
  });
  if (access.decision !== "allow") throw new SurveyInviteWriteRefusedError(access);
};

/** The response data without the values of fields the invite holds: the browser can't change those. */
export const withoutSurveyInviteFields = (
  data: TResponseData | undefined,
  heldKeys: ReadonlySet<string>
): TResponseData | undefined =>
  data && Object.fromEntries(Object.entries(data).filter(([key]) => !heldKeys.has(key)));

/**
 * The invite's Embedded Data over what the browser sent (ADR 0071, 0072): every field the invite holds takes
 * the invite's value, or none, never the browser's or a link parameter's; every other field keeps what the
 * ingest contract made of the browser's. The flags follow the values they describe.
 */
export const overlaySurveyInviteEmbeddedData = (
  survey: TIngestContractSurvey,
  invite: Pick<TSurveyInviteForLink, "embeddedData">,
  browser: { data: TResponseData; flags: readonly TIngestFlag[] }
): { data: TResponseData; flags: TIngestFlag[]; heldKeys: Set<string> } => {
  const resolved = resolveSurveyInviteEmbeddedData(survey, invite.embeddedData);
  return {
    data: { ...withoutSurveyInviteFields(browser.data, resolved.heldKeys), ...resolved.data },
    flags: [...browser.flags.filter((flag) => !resolved.heldKeys.has(flag.key)), ...resolved.flags],
    heldKeys: resolved.heldKeys,
  };
};

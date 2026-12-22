import "server-only";
import { prisma } from "@formbricks/database";
import type { DistributionStatus, Prisma, SurveyInviteSelect } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { getIngestedEmbeddedFields } from "@formbricks/types/embedded-data-fields";
import { type TIngestFlag, applyIngestContract } from "@formbricks/types/embedded-data-ingest";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseData, TResponseMeta, TResponseTtc } from "@formbricks/types/responses";
import { indexFieldsByName, matchDeclaredField } from "@/app/api/v3/responses/lib/write-plan";
import type { TIngestContractSurvey } from "@/lib/response/ingest";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { pickKeys } from "@/lib/utils/object";
import type { TSurveyInviteEmbeddedData } from "./embedded-data";
import type { TSurveyInviteGateInvite } from "./gate";
import { type TSurveyInviteLinkSurface, recordSurveyInviteLinkLookup } from "./metrics";
import { hashSurveyInviteToken, isSurveyInviteTokenShape } from "./token";

/**
 * An invite link at work (spec 5.1): finding an invite by its token, the invite's timestamps as the
 * respondent's visit writes them, and the invite's Embedded Data as the survey reads it now. The `/i/` page,
 * the open call and the public response calls use this; what each may do is the gate's (`gate.ts`).
 */

/** What an invite link needs of its invite: the gate's fields, its Embedded Data and its contact. */
export type TSurveyInviteForLink = TSurveyInviteGateInvite & {
  embeddedData: TSurveyInviteEmbeddedData;
  contactId: string | null;
  /** The Link it belongs to (ADR 0108); none on an invite made before distributions: the Survey link. */
  distributionId: string | null;
};

const inviteForLinkSelect = {
  id: true,
  surveyId: true,
  workspaceId: true,
  embeddedData: true,
  contactId: true,
  distributionId: true,
  expiresAt: true,
  openedAt: true,
  startedAt: true,
  completedAt: true,
  revokedAt: true,
  response: { select: { id: true, finished: true } },
} satisfies SurveyInviteSelect;

/**
 * The invite a token names, or null. A value that isn't 22 letters and digits is refused before any read.
 * The token never reaches a log line: a miss is logged by the first eight characters of the token's hash,
 * and every lookup is counted (`formbricks_survey_invite_link_lookups_total`).
 */
export const findSurveyInviteByToken = async (
  token: string | null | undefined,
  surface: TSurveyInviteLinkSurface
): Promise<TSurveyInviteForLink | null> => {
  if (typeof token !== "string" || !isSurveyInviteTokenShape(token)) {
    recordSurveyInviteLinkLookup("malformed", surface);
    return null;
  }

  const tokenHash = hashSurveyInviteToken(token);
  const invite = await prisma.surveyInvite.findUnique({ where: { tokenHash }, select: inviteForLinkSelect });
  if (!invite) {
    recordSurveyInviteLinkLookup("unknown", surface);
    logger.info({ tokenHashPrefix: tokenHash.slice(0, 8), surface }, "Survey invite token matched no invite");
    return null;
  }

  recordSurveyInviteLinkLookup("found", surface);
  return invite;
};

/**
 * The Link an invite belongs to: its status, for the gate, and the settings an invite's page takes from it
 * (reCAPTCHA and share card; its PIN and email verification don't apply to an invite, ADR 0094). An invite
 * the backfill hasn't reached yet has no `distributionId` and belongs to its survey's Survey link (ADR 0108).
 */
export const getSurveyInviteLinkDistribution = async (
  invite: Pick<TSurveyInviteForLink, "surveyId" | "distributionId">
): Promise<{ status: DistributionStatus; recaptcha: unknown; metadata: unknown } | null> =>
  prisma.distribution.findFirst({
    where: invite.distributionId
      ? { id: invite.distributionId, surveyId: invite.surveyId }
      : { surveyId: invite.surveyId, isSurveyLink: true },
    select: { status: true, recaptcha: true, metadata: true },
  });

/**
 * Lock an invite's row for a write that depends on its state (a response saved through its link), and read
 * it under the lock. A revoke, an Embedded Data change and a second create for the same invite wait.
 */
export const lockSurveyInvite = async (
  tx: Prisma.TransactionClient,
  inviteId: string
): Promise<TSurveyInviteForLink | null> => {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "SurveyInvite" WHERE "id" = ${inviteId} FOR UPDATE`;
  if (locked.length === 0) return null;
  return tx.surveyInvite.findUnique({ where: { id: inviteId }, select: inviteForLinkSelect });
};

/**
 * The first open (ADR 0093): `openedAt`, once, and the invite's Embedded Data as that same statement left
 * it, or null when the invite is gone. Only the open call writes it, never the page request. One statement,
 * so an Embedded Data change (which locks the row and refuses once `openedAt` is set) either commits
 * before it, and its values are the ones returned, or waits and is refused: none slips in between.
 */
export const recordSurveyInviteOpen = async (
  inviteId: string
): Promise<{ embeddedData: TSurveyInviteEmbeddedData } | null> => {
  const [opened] = await prisma.$queryRaw<{ embeddedData: TSurveyInviteEmbeddedData }[]>`
    UPDATE "SurveyInvite"
    SET "openedAt" = COALESCE("openedAt", now()),
        "updated_at" = CASE WHEN "openedAt" IS NULL THEN now() ELSE "updated_at" END
    WHERE "id" = ${inviteId}
    RETURNING "embeddedData"`;
  return opened ?? null;
};

/**
 * What a save through the link writes on its invite (ADR 0092), in the save's own transaction: `startedAt`
 * once a response exists, `completedAt` once it is finished, and `openedAt` if it is still empty. A
 * timestamp already written is kept. Also the repair the gate asks for when a finished response's invite
 * has no `completedAt` (a save that landed on a server of the previous release during an upgrade).
 */
export const recordSurveyInviteProgress = async (
  client: Prisma.TransactionClient,
  inviteId: string,
  finished: boolean
): Promise<void> => {
  await client.$executeRaw`
    UPDATE "SurveyInvite"
    SET "openedAt" = COALESCE("openedAt", now()),
        "startedAt" = COALESCE("startedAt", now()),
        "completedAt" = CASE WHEN ${finished} THEN COALESCE("completedAt", now()) ELSE "completedAt" END,
        "updated_at" = now()
    WHERE "id" = ${inviteId}`;
};

/**
 * What finishing a response writes on its invite when the write did not come through the link (spec 5.1):
 * a quota that ends the survey, or a Management API update. Call it in the transaction that finished the
 * response; it writes `completedAt` (and `startedAt`, which a response implies) only when the response is
 * finished and tied to an invite whose `completedAt` is empty, so on any other response it changes nothing.
 * A revoked invite stays revoked (ADR 0069: revoking is final): its response can still be finished through
 * the Management API, but the invite's status doesn't turn to completed.
 */
export const recordSurveyInviteCompletion = async (
  client: Prisma.TransactionClient,
  responseId: string
): Promise<void> => {
  await client.$executeRaw`
    UPDATE "SurveyInvite" AS i
    SET "startedAt" = COALESCE(i."startedAt", now()),
        "completedAt" = now(),
        "updated_at" = now()
    FROM "Response" AS r
    WHERE r."id" = ${responseId}
      AND r."finished"
      AND i."id" = r."inviteId"
      AND i."completedAt" IS NULL
      AND i."revokedAt" IS NULL`;
};

/** The gate's repair: write the missing `completedAt` (and any earlier timestamp) of a finished invite. */
export const repairSurveyInviteCompletedAt = (inviteId: string): Promise<void> =>
  recordSurveyInviteProgress(prisma, inviteId, true);

export type TResolvedSurveyInviteEmbeddedData = {
  /** The values the response gets, by storage key, after the ingest contract. */
  data: TResponseData;
  flags: TIngestFlag[];
  /** The storage keys of every field the invite holds a value for, also one its lock overrides. */
  heldKeys: Set<string>;
};

/**
 * The invite's Embedded Data as the survey reads it now (ADR 0095): matched to the survey's fields by name
 * as when the invite was made, then through the same ingest contract as a link parameter. A field removed
 * since is skipped; a field locked since keeps its fixed value; a value that no longer fits a changed type
 * is stored as it is and flagged. The invite itself is never rewritten.
 */
export const resolveSurveyInviteEmbeddedData = (
  survey: TIngestContractSurvey,
  embeddedData: TSurveyInviteEmbeddedData
): TResolvedSurveyInviteEmbeddedData => {
  const ingestedFields = getIngestedEmbeddedFields(survey);
  const byName = indexFieldsByName(ingestedFields);
  // Null-prototype: field names are caller text, and `__proto__` must land as a key.
  const incoming = Object.create(null) as Record<string, string | number | boolean>;
  const heldKeys = new Set<string>();

  for (const [name, value] of Object.entries(embeddedData)) {
    const matched = matchDeclaredField(byName, name);
    if (!matched.ok) continue;
    const { storageKey } = matched.linked.link;
    heldKeys.add(storageKey);
    incoming[storageKey] = value;
  }

  const result = applyIngestContract({
    incoming,
    ingestedFields,
    elementIds: getElementsFromBlocks(survey.blocks).map((element) => element.id),
  });
  return { data: result.data, flags: result.flags, heldKeys };
};

/**
 * What continuing an unfinished invite hands the browser (ADR 0090): the response's ID, its answers to
 * the survey's questions as they are now, the time spent per question and its language. Not its
 * Embedded Data, which reaches the browser only under ADR 0095, not what a Set value computed, and no
 * position: the survey replays its logic over the answers to find its place. The answer to a question
 * removed since is left out; it stays on the response. Null when the response is gone or finished.
 */
export const getSurveyInviteContinuedResponse = async (
  responseId: string,
  survey: Pick<TIngestContractSurvey, "blocks">
): Promise<TSurveyContinuedResponse | null> => {
  const response = await prisma.response.findUnique({
    where: { id: responseId },
    select: { id: true, finished: true, data: true, ttc: true, language: true, meta: true },
  });
  if (!response || response.finished) return null;

  const questionIds = new Set(getElementsFromBlocks(survey.blocks).map((element) => element.id));
  const data = pickKeys(response.data as TResponseData, questionIds);
  const choiceIds = mergeResponseChoiceIds(
    undefined,
    data,
    (response.meta as TResponseMeta | null)?.choiceIds,
    data
  );
  return {
    id: response.id,
    data,
    ...(Object.keys(choiceIds).length > 0 ? { choiceIds } : {}),
    ttc: pickKeys(response.ttc as TResponseTtc, questionIds),
    language: response.language,
  };
};

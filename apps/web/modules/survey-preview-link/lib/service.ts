import "server-only";
import { prisma } from "@formbricks/database";
import { isForeignKeyConstraintError } from "@formbricks/database/errors";
import type { SurveyPreviewLinkGetPayload, SurveyPreviewLinkSelect } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { hashLinkToken, isLinkTokenShape, issueLinkToken, readLinkToken } from "@/lib/link-token";
import { getSurveyNotDeletingWhere } from "@/modules/survey/archive/lib/purge-eligibility";

/**
 * A survey's preview link (ADR 0116): one row per survey, made the first time the link is turned on. No
 * function here checks access; the caller authorizes the survey first.
 */

/** The address is null while the link is off, for every caller. */
export type TSurveyPreviewLink = { enabled: boolean; link: string | null };

export type TSurveyPreviewLinkChange = { previewLink: TSurveyPreviewLink; changed: boolean };

const previewLinkSelect = { enabled: true, tokenEncrypted: true } satisfies SurveyPreviewLinkSelect;

/** Built from the current public domain each time and never stored, so a domain change moves it too. */
const buildPreviewLink = (tokenEncrypted: string): string =>
  `${getPublicDomain()}/preview/${readLinkToken(tokenEncrypted)}`;

type TPreviewLinkRow = SurveyPreviewLinkGetPayload<{ select: typeof previewLinkSelect }>;

const toPreviewLink = (row: TPreviewLinkRow | null): TSurveyPreviewLink =>
  row?.enabled
    ? { enabled: true, link: buildPreviewLink(row.tokenEncrypted) }
    : { enabled: false, link: null };

export const getSurveyPreviewLink = async (surveyId: string): Promise<TSurveyPreviewLink> =>
  toPreviewLink(
    await prisma.surveyPreviewLink.findUnique({ where: { surveyId }, select: previewLinkSelect })
  );

/** What a write left behind, or, when it matched no row, the link as it is. */
const toChange = async (
  surveyId: string,
  row: TPreviewLinkRow | undefined
): Promise<TSurveyPreviewLinkChange> =>
  row
    ? { previewLink: toPreviewLink(row), changed: true }
    : { previewLink: await getSurveyPreviewLink(surveyId), changed: false };

/** Make the survey's link, turned on. Nothing when it already has one, also one made a moment ago. */
const createPreviewLink = async (surveyId: string): Promise<TPreviewLinkRow | undefined> => {
  const { hash, encrypted } = issueLinkToken();
  try {
    const [row] = await prisma.surveyPreviewLink.createManyAndReturn({
      data: [{ surveyId, enabled: true, tokenHash: hash, tokenEncrypted: encrypted }],
      skipDuplicates: true,
      select: previewLinkSelect,
    });
    return row;
  } catch (error) {
    // The survey was deleted after the caller was authorized on it.
    if (isForeignKeyConstraintError(error)) throw new ResourceNotFoundError("Survey", surveyId);
    throw error;
  }
};

/**
 * Turn the link on or off. The state it changes from is the write's own condition, so of several calls at
 * once only the one that made the change says `changed`, and a first turn-on makes one token.
 */
export const setSurveyPreviewLinkEnabled = async (
  surveyId: string,
  enabled: boolean
): Promise<TSurveyPreviewLinkChange> => {
  const [updated] = await prisma.surveyPreviewLink.updateManyAndReturn({
    where: { surveyId, enabled: !enabled },
    data: { enabled },
    select: previewLinkSelect,
  });
  return toChange(surveyId, updated ?? (enabled ? await createPreviewLink(surveyId) : undefined));
};

/**
 * Replace the token, so the old address stops working for good. The link stays on or off as it was. A
 * survey whose link was never on has no token to replace, and nothing changes.
 */
export const resetSurveyPreviewLink = async (surveyId: string): Promise<TSurveyPreviewLinkChange> => {
  const { hash, encrypted } = issueLinkToken();
  const [updated] = await prisma.surveyPreviewLink.updateManyAndReturn({
    where: { surveyId },
    data: { tokenHash: hash, tokenEncrypted: encrypted },
    select: previewLinkSelect,
  });
  return toChange(surveyId, updated);
};

/**
 * The survey a preview link's token opens, or null: a malformed token (refused before any read), an unknown
 * or reset one, one whose link is off and one whose survey is being deleted all answer the same.
 */
export const findSurveyIdByPreviewToken = async (token: string): Promise<string | null> => {
  if (!isLinkTokenShape(token)) return null;
  const row = await prisma.surveyPreviewLink.findUnique({
    where: { tokenHash: hashLinkToken(token), enabled: true, survey: getSurveyNotDeletingWhere() },
    select: { surveyId: true },
  });
  return row?.surveyId ?? null;
};

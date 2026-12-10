import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { TSegment, TSegmentUpdateInput } from "@formbricks/types/segment";
import { isUniqueConstraintError } from "@/lib/utils/prisma-error";
import { SEGMENT_TITLE_TAKEN_ERROR_MESSAGE } from "./segment-errors";

/**
 * The surveys whose ids may title a segment of this directory, or of this workspace for a segment
 * without a directory (made before the workspace had one).
 */
const surveysSharingTitles = (
  directoryId: string | null,
  workspaceId: string | null
): Prisma.SurveyWhereInput =>
  directoryId
    ? { workspace: { contactDirectoryId: directoryId } }
    : { workspaceId: workspaceId ?? undefined };

/**
 * Whether a survey whose private segment would share the title's scope has this title as its id: any survey
 * of the directory, since titles are unique per directory (decision 24), or of the workspace for a segment
 * without a directory.
 */
export const isTitleASurveyId = async (
  directoryId: string | null,
  workspaceId: string | null,
  title: string,
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  const survey = await client.survey.findFirst({
    where: { id: title, ...surveysSharingTitles(directoryId, workspaceId) },
    select: { id: true },
  });
  return Boolean(survey);
};

/**
 * ENG-7561: whether a segment other than the survey's own private one holds the survey's id as its title, in
 * either of the scopes a title is unique in: the directory, or the workspace (the previous release's index,
 * kept until 7.0). The survey's own is private, in `directoryId`, and used by no other survey.
 */
export const isSurveyIdTitleHeldByOtherSegment = async (
  client: Prisma.TransactionClient,
  {
    surveyId,
    workspaceId,
    directoryId,
  }: { surveyId: string; workspaceId: string; directoryId: string | null }
): Promise<boolean> => {
  const holders = await client.segment.findMany({
    where: { title: surveyId, OR: [{ workspaceId }, ...(directoryId ? [{ directoryId }] : [])] },
    select: {
      isPrivate: true,
      directoryId: true,
      surveys: { where: { id: { not: surveyId } }, select: { id: true }, take: 1 },
    },
    take: 2,
  });
  return holders.some(
    (holder) => !holder.isPrivate || holder.directoryId !== directoryId || holder.surveys.length > 0
  );
};

/**
 * ENG-6956: a survey's private targeting segment is stored under the survey's id as its title, and the
 * survey save finds (or connects to) it by that title. A segment a caller titles freely must therefore
 * never take the id of a survey whose private segment would share its title scope.
 */
export const assertTitleIsNotSurveyId = async (
  directoryId: string | null,
  workspaceId: string | null,
  title: string,
  /** The write's transaction, when there is one: every query of a transaction goes through it. */
  client: Prisma.TransactionClient = prisma
): Promise<void> => {
  if (await isTitleASurveyId(directoryId, workspaceId, title, client)) {
    throw new InvalidInputError("A segment cannot be titled with the id of a survey");
  }
};

const isRename = (data: TSegmentUpdateInput, current: TSegment): boolean =>
  data.title !== undefined && data.title !== current.title;

/**
 * A segment that stays private keeps its survey's id as title: the survey save finds it by that title, so
 * a renamed one would be left behind and a new one created (ENG-6956). Turning it shared may rename it.
 */
export const assertPrivateSegmentKeepsTitle = (data: TSegmentUpdateInput, current: TSegment): void => {
  const staysPrivate = current.isPrivate && data.isPrivate !== false;
  if (staysPrivate && isRename(data, current)) {
    throw new InvalidInputError("A private segment keeps the id of its survey as title");
  }
};

/**
 * A rename, or a private segment turned shared while it keeps its survey's id as title, stores a title
 * the caller chose for a segment the survey save may later pick up by that title (ENG-6956).
 */
export const needsSurveyIdTitleCheck = (data: TSegmentUpdateInput, current: TSegment): boolean => {
  const becomesShared = current.isPrivate && data.isPrivate === false;
  return isRename(data, current) || becomesShared;
};

/**
 * Titles are unique per directory, so a create or rename onto a title another segment holds (a survey's
 * private segment included) is the caller's input error, not a database fault.
 */
export const throwSegmentTitleTaken = (error: unknown): void => {
  if (isUniqueConstraintError(error)) {
    throw new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE);
  }
};

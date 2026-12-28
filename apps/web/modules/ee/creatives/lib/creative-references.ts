import "server-only";
import { lockBrandKitsForUse } from "@/modules/brand-kits/lib/kit-use";
import type { TCreativeState } from "./creative";
import { CreativeReferenceError } from "./creative-errors";
import { getPopupHeldSurveyId } from "./popup";
import { getInstanceOrigins, isWorkspaceUploadUrl } from "./popup-uploads";
import { getAddedPopupUploads } from "./popup-write-rules";
import { getLinkedSurveyId, getLinkedSurveyIssue } from "./record";
import {
  type TBrandKitIssue,
  type TDestinationPopupIssue,
  getCreativeReferenceProblems,
} from "./reference-rules";
import {
  type TCreativeTx,
  findWorkspaceActionClassIds,
  lockDestinationPopup,
  lockDestinationSurvey,
} from "./repository";

/**
 * What a creative write newly links to, checked against the database inside its transaction
 * (`service.ts`): the survey, the Pop-up it opens, a Pop-up's kit and files, and its actions. The rules
 * that turn what is found into `invalid_params` are pure, in `reference-rules.ts`.
 */

export const linkedPopupId = (state: Pick<TCreativeState, "destination"> | null): string | null =>
  state?.destination?.type === "popup" ? state.destination.popupId : null;

/** Whether the state's linked survey is one a Pop-up's Survey item holds, not a Destination. */
const holdsSurvey = (state: TCreativeState | null): boolean =>
  state?.type === "popup" && getPopupHeldSurveyId(state.content) !== null;

const brandKitIdOf = (state: TCreativeState | null): string | null =>
  state?.type === "popup" ? (state.styling.brandKitId ?? null) : null;

/** Why the Pop-up a feedback button or banner links can't be its Destination, or `null`. */
export const getDestinationPopupIssue = async (
  tx: TCreativeTx,
  popupId: string,
  { workspaceId, creativeId }: { workspaceId: string; creativeId: string | null }
): Promise<TDestinationPopupIssue | null> => {
  if (popupId === creativeId) return "self";
  const popup = await lockDestinationPopup(tx, popupId, workspaceId);
  if (!popup) return "notFound";
  if (popup.type !== "popup") return "notPopup";
  return popup.archivedAt ? "archived" : null;
};

/** Whether a Pop-up's kit is usable in the workspace, under the share lock a kit's narrowing waits for. */
const getBrandKitIssue = async (
  tx: TCreativeTx,
  brandKitId: string,
  workspaceId: string
): Promise<TBrandKitIssue | null> => {
  const verdict = (await lockBrandKitsForUse(tx, { brandKitIds: [brandKitId], workspaceId })).get(brandKitId);
  return verdict === "usable" ? null : (verdict ?? "not_found");
};

/**
 * What the write's operation found reading a Pop-up's new uploads before the transaction: the URLs it
 * read and the `invalid_params` names of those that aren't an image of their type.
 */
export type TCheckedUploads = Readonly<{
  urls: ReadonlySet<string>;
  wrongTypeParams: readonly string[];
  /** The `invalid_params` names of those storage has no file for. */
  missingParams: readonly string[];
  /** The `invalid_params` names of those over the 5 MB a Pop-up image may be. */
  tooLargeParams: readonly string[];
}>;

export const NO_CHECKED_UPLOADS: TCheckedUploads = {
  urls: new Set(),
  wrongTypeParams: [],
  missingParams: [],
  tooLargeParams: [],
};

export const uploadNotRead = (): Error =>
  new Error("A Pop-up upload reached the write without its type being read");

/**
 * Checks what a write newly references, against `previous` (the stored state, `null` on a create): the
 * survey it links (a Destination survey, or the survey a Pop-up holds), the Pop-up it opens, a Pop-up's
 * kit and files, and every action it shows on. A reference already stored is not checked again: an
 * unrelated edit must not fail because of it, and the warnings already say what's wrong.
 */
export const assertCreativeReferences = async (
  tx: TCreativeTx,
  {
    workspaceId,
    creativeId,
    state,
    previous,
    checkedUploads = NO_CHECKED_UPLOADS,
    uncheckedError = uploadNotRead,
  }: {
    workspaceId: string;
    creativeId: string | null;
    /** The uploads whose bytes were read before the transaction (`checkAddedPopupUploads`). */
    checkedUploads?: TCheckedUploads;
    /** What an added upload that was never read throws. */
    uncheckedError?: () => Error;
    state: TCreativeState;
    previous: TCreativeState | null;
  }
): Promise<void> => {
  const surveyId = getLinkedSurveyId(state);
  const previousSurveyId = previous ? getLinkedSurveyId(previous) : null;
  // The same survey moving from a Pop-up's Button to its Survey item takes on stricter rules (an
  // Intercept survey only), so a change of role is checked like a change of survey.
  const changesRole = holdsSurvey(state) !== holdsSurvey(previous);
  const destinationIssue =
    surveyId && (surveyId !== previousSurveyId || changesRole)
      ? getLinkedSurveyIssue(state, await lockDestinationSurvey(tx, surveyId, workspaceId))
      : null;

  const popupId = linkedPopupId(state);
  const popupIssue =
    popupId && popupId !== linkedPopupId(previous)
      ? await getDestinationPopupIssue(tx, popupId, { workspaceId, creativeId })
      : null;

  const brandKitId = brandKitIdOf(state);
  const brandKitIssue =
    brandKitId && brandKitId !== brandKitIdOf(previous)
      ? await getBrandKitIssue(tx, brandKitId, workspaceId)
      : null;

  const origins = getInstanceOrigins();
  const addedUploads = getAddedPopupUploads(state, previous);
  const invalidUploadParams = addedUploads
    .filter(({ url }) => !isWorkspaceUploadUrl(url, workspaceId, origins))
    .map(({ path }) => path);
  // Their bytes were read before the transaction, against the creative as read then. One added since
  // (the stored creative changed in between) was never read: the write is refused, not let through.
  if (
    addedUploads.some(({ path, url }) => !invalidUploadParams.includes(path) && !checkedUploads.urls.has(url))
  ) {
    throw uncheckedError();
  }

  const actionClassIds = state.distribution.triggers.map(({ actionClassId }) => actionClassId);
  const found = new Set(await findWorkspaceActionClassIds(tx, workspaceId, actionClassIds));
  const missingActionClassIds = new Set(actionClassIds.filter((id) => !found.has(id)));

  const problems = getCreativeReferenceProblems({
    state,
    destinationIssue,
    popupIssue,
    brandKitIssue,
    invalidUploadParams,
    wrongTypeUploadParams: checkedUploads.wrongTypeParams,
    missingUploadParams: checkedUploads.missingParams,
    tooLargeUploadParams: checkedUploads.tooLargeParams,
    missingActionClassIds,
  });
  if (problems.length > 0) throw new CreativeReferenceError(problems);
};

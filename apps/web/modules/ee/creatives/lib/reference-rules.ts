import type { InvalidParam } from "@/app/api/v3/lib/response";
import {
  DESTINATION_SURVEY_ISSUE_REASONS,
  type TCreativeState,
  type TDestinationSurveyIssue,
} from "./creative";
import { getPopupHeldSurveyId, getPopupItems } from "./popup";
import { POPUP_MAX_IMAGE_SIZE_MB } from "./popup-limits";

/**
 * The write rules about what a creative links to, which the service checks against the database inside
 * the write's transaction: the references it refused, as `invalid_params`, and what restore and duplicate
 * turn a creative into when a link can no longer be made. Pure functions over the state.
 */

const MAX_NAME_LENGTH = 255;
const COPY_SUFFIX = " (copy)";

/** Why a Pop-up can't be a feedback button's or banner's Destination, found inside the write. */
export type TDestinationPopupIssue = "notFound" | "notPopup" | "archived" | "self";

const DESTINATION_POPUP_ISSUE_REASONS: Record<TDestinationPopupIssue, string> = {
  notFound: "No creative with this id exists in the creative's workspace.",
  notPopup: "This creative isn't a Pop-up: only a Pop-up can be opened as a Destination.",
  archived: "This Pop-up is archived. Restore it, or choose another Pop-up.",
  self: "A creative can't open itself.",
};

/** Why a Pop-up's brand kit can't be used, as `lockBrandKitsForUse` answers. */
export type TBrandKitIssue = "not_found" | "not_available";

const BRAND_KIT_ISSUE_REASONS: Record<TBrandKitIssue, string> = {
  not_found: "No brand kit with this id exists in the creative's organization.",
  not_available: "This brand kit isn't available in the creative's workspace.",
};

/** Where the write names its linked survey: the Destination, or the Survey item of a Pop-up. */
const getLinkedSurveyParam = (state: TCreativeState): string => {
  if (state.type === "popup") {
    const surveyItem = getPopupItems(state.content).find(({ item }) => item.type === "survey");
    if (surveyItem) return `${surveyItem.path}.surveyId`;
  }
  return "destination.surveyId";
};

/** The references a write's state makes that the database refused, as `invalid_params`. */
export const getCreativeReferenceProblems = ({
  state,
  destinationIssue,
  popupIssue = null,
  brandKitIssue = null,
  invalidUploadParams = [],
  wrongTypeUploadParams = [],
  missingUploadParams = [],
  tooLargeUploadParams = [],
  missingActionClassIds,
}: {
  state: TCreativeState;
  /** The linked survey's: the Destination survey, or the survey a Pop-up's Survey item holds. */
  destinationIssue: TDestinationSurveyIssue | null;
  popupIssue?: TDestinationPopupIssue | null;
  brandKitIssue?: TBrandKitIssue | null;
  /** The `invalid_params` names of the Pop-up's file URLs that aren't this workspace's uploads. */
  invalidUploadParams?: readonly string[];
  /** The `invalid_params` names of the Pop-up's uploads whose bytes aren't an image of their name's type. */
  wrongTypeUploadParams?: readonly string[];
  /** The `invalid_params` names of the Pop-up's uploads that storage has no file for. */
  missingUploadParams?: readonly string[];
  /** The `invalid_params` names of the Pop-up's uploads over the 5 MB an image may be. */
  tooLargeUploadParams?: readonly string[];
  missingActionClassIds: ReadonlySet<string>;
}): InvalidParam[] => {
  const problems: InvalidParam[] = [];
  if (destinationIssue) {
    problems.push({
      name: getLinkedSurveyParam(state),
      reason: DESTINATION_SURVEY_ISSUE_REASONS[destinationIssue],
      code: "invalid_reference",
    });
  }
  if (popupIssue) {
    problems.push({
      name: "destination.popupId",
      reason: DESTINATION_POPUP_ISSUE_REASONS[popupIssue],
      code: "invalid_reference",
    });
  }
  if (brandKitIssue) {
    problems.push({
      name: "styling.brandKitId",
      reason: BRAND_KIT_ISSUE_REASONS[brandKitIssue],
      code: "invalid_reference",
    });
  }
  for (const name of invalidUploadParams) {
    problems.push({
      name,
      reason:
        "Must be a file uploaded to this Formbricks instance for the creative's workspace; external and data: URLs aren't allowed.",
      code: "invalid_reference",
    });
  }
  for (const name of wrongTypeUploadParams) {
    problems.push({
      name,
      reason:
        "Must be a PNG, JPEG, WebP or GIF image of the type its file name says; this file's content is not.",
      code: "invalid_reference",
    });
  }
  for (const name of missingUploadParams) {
    problems.push({
      name,
      reason: "No file is stored at this URL: upload the image again.",
      code: "invalid_reference",
    });
  }
  for (const name of tooLargeUploadParams) {
    problems.push({
      name,
      reason: `Must be at most ${POPUP_MAX_IMAGE_SIZE_MB.toString()} MB; this file is larger.`,
      code: "invalid_reference",
    });
  }
  state.distribution.triggers.forEach(({ actionClassId }, index) => {
    if (missingActionClassIds.has(actionClassId)) {
      problems.push({
        name: `distribution.triggers[${index}].actionClassId`,
        reason: "No action with this id exists in the creative's workspace.",
        code: "invalid_reference",
      });
    }
  });
  return problems;
};

/**
 * The state without a linked survey that can no longer be linked: a Destination survey becomes no
 * Destination, a Pop-up's held survey leaves its Survey item empty.
 */
const withoutIneligibleSurvey = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null
): TCreativeState => {
  if (!destinationIssue) return state;
  if (state.destination?.type === "survey") return { ...state, destination: null };
  if (state.type === "popup" && getPopupHeldSurveyId(state.content) !== null) {
    return {
      ...state,
      content: {
        ...state.content,
        sections: state.content.sections.map((section) => ({
          ...section,
          items: section.items.map((item) => (item.type === "survey" ? { ...item, surveyId: null } : item)),
        })),
      },
    };
  }
  return state;
};

/** The state without a Pop-up Destination that can no longer be opened (archived, or gone). */
const withoutIneligiblePopup = (
  state: TCreativeState,
  popupIssue: TDestinationPopupIssue | null
): TCreativeState =>
  popupIssue && state.destination?.type === "popup" ? { ...state, destination: null } : state;

/**
 * An archived creative coming back, always as a Draft, so it never reappears on a site
 * by surprise: its author publishes it again. A survey that can no longer be a Destination (or be held
 * by a Pop-up), and a Pop-up that can no longer be opened, are unlinked. `publishedAt` stays: it records when the creative was first published.
 */
export const planCreativeRestore = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null,
  popupIssue: TDestinationPopupIssue | null = null
): TCreativeState => ({
  ...withoutIneligiblePopup(withoutIneligibleSurvey(state, destinationIssue), popupIssue),
  status: "draft",
  archivedAt: null,
});

/** A copy as a new Draft, never archived; a survey or Pop-up that can no longer be linked is left out. */
export const planCreativeDuplicate = (
  state: TCreativeState,
  destinationIssue: TDestinationSurveyIssue | null,
  popupIssue: TDestinationPopupIssue | null = null
): TCreativeState => ({
  ...withoutIneligiblePopup(withoutIneligibleSurvey(state, destinationIssue), popupIssue),
  name: `${state.name.slice(0, MAX_NAME_LENGTH - COPY_SUFFIX.length)}${COPY_SUFFIX}`,
  status: "draft",
  publishedAt: null,
  archivedAt: null,
});

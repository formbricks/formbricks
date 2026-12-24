import { ZShowConditions } from "@formbricks/types/show-conditions";
import { getEffectiveVisibility } from "@/lib/survey/visibility/policy";
import {
  type TCreativeState,
  type TCreativeTypedGroups,
  type TDestinationSurveyIssue,
  parseCreativeTypedGroups,
  toCreativeShowConditions,
} from "./creative";
import {
  HELD_SURVEY_TYPES,
  getPopupHeldSurveyId,
  popupHasSurveyItem,
  toStoredPopupContent,
  toStoredPopupStyling,
} from "./popup";
import type { TCreativeRecord, TCreativeRowData, TDestinationSurveyFacts } from "./repository";

/**
 * Between a stored row and the domain state. The JSON columns are parsed with the same per-type schemas
 * every write is validated with, so a row that no longer fits fails loudly here rather than reaching a
 * client in a shape the contract doesn't promise.
 */

const parseTypedGroups = (record: TCreativeRecord): TCreativeTypedGroups => {
  const groups = parseCreativeTypedGroups(record);
  if (!groups) throw new Error(`Creative ${record.id} has content or styling that no longer fits its type`);
  return groups;
};

/**
 * The Destination as stored. A Pop-up with a Survey item keeps the survey it holds in `surveyId` too,
 * which is not a Destination: it reads in its `content` instead.
 */
const getDestination = (
  record: TCreativeRecord,
  groups: TCreativeTypedGroups
): TCreativeState["destination"] => {
  if (record.popupId) return { type: "popup", popupId: record.popupId };
  if (groups.type === "popup" && popupHasSurveyItem(groups.content)) return null;
  if (record.surveyId) return { type: "survey", surveyId: record.surveyId };
  if (record.linkUrl) return { type: "link", url: record.linkUrl };
  return null;
};

export const toCreativeState = (record: TCreativeRecord): TCreativeState => {
  const defaultLanguage = record.languages.find((language) => language.default)?.language.code ?? "en-US";

  const groups = parseTypedGroups(record);
  return {
    ...groups,
    name: record.name,
    status: record.status,
    publishedAt: record.publishedAt,
    archivedAt: record.archivedAt,
    defaultLanguage,
    languages: record.languages
      .filter((language) => !language.default)
      .map((language) => ({ code: language.language.code, enabled: language.enabled }))
      .sort((left, right) => left.code.localeCompare(right.code)),
    autoSelectLanguage: record.autoSelectLanguage,
    destination: getDestination(record, groups),
    distribution: {
      showOn: record.showOn,
      triggers: record.triggers.map(({ actionClassId }) => ({ actionClassId })),
      conditions: ZShowConditions.parse(record.showConditions ?? null),
      displayPercentage: record.displayPercentage,
      delaySeconds: record.delaySeconds ?? 0,
    },
    schedule: { startAt: record.startAt, endAt: record.endAt },
  };
};

/**
 * The survey a state links in `Creative.surveyId`: its Destination survey, or the survey a Pop-up's
 * Survey item holds (never both: a Pop-up with a Survey item has no Destination).
 */
export const getLinkedSurveyId = (state: TCreativeState): string | null => {
  if (state.destination?.type === "survey") return state.destination.surveyId;
  return state.type === "popup" ? getPopupHeldSurveyId(state.content) : null;
};

/**
 * The columns a state writes; triggers and languages are written beside them by the repository. A
 * Pop-up's survey and kit go to their columns and out of its JSON (`toStoredPopupContent`).
 */
export const toCreativeRowData = (state: TCreativeState): TCreativeRowData => ({
  name: state.name,
  status: state.status,
  publishedAt: state.publishedAt,
  archivedAt: state.archivedAt,
  content: state.type === "popup" ? toStoredPopupContent(state.content) : state.content,
  styling: state.type === "popup" ? toStoredPopupStyling(state.styling) : state.styling,
  autoSelectLanguage: state.autoSelectLanguage,
  surveyId: getLinkedSurveyId(state),
  linkUrl: state.destination?.type === "link" ? state.destination.url : null,
  popupId: state.destination?.type === "popup" ? state.destination.popupId : null,
  brandKitId: state.type === "popup" ? (state.styling.brandKitId ?? null) : null,
  delaySeconds: state.type === "popup" ? state.distribution.delaySeconds : null,
  showOn: state.distribution.showOn,
  showConditions: toCreativeShowConditions(state.distribution.conditions),
  displayPercentage: state.distribution.displayPercentage,
  startAt: state.schedule.startAt,
  endAt: state.schedule.endAt,
});

/** Every language a state needs as a workspace `Language`, the default first and always enabled. */
export const getCreativeLanguageRequests = (
  state: Pick<TCreativeState, "defaultLanguage" | "languages">
): { code: string; default: boolean; enabled: boolean }[] => [
  { code: state.defaultLanguage, default: true, enabled: true },
  ...state.languages
    .filter(({ code }) => code !== state.defaultLanguage)
    .map(({ code, enabled }) => ({ code, default: false, enabled })),
];

export const isSingleUseEnabled = (singleUse: TDestinationSurveyFacts["singleUse"]): boolean =>
  typeof singleUse === "object" &&
  singleUse !== null &&
  !Array.isArray(singleUse) &&
  "enabled" in singleUse &&
  singleUse.enabled === true;

/**
 * Whether a survey can be a creative's Destination (ENG-3868): in the creative's workspace (a missing
 * row means it isn't), visible to the whole workspace now (a pending change counts as Restricted), and
 * neither single-use nor PIN-protected. Email verification is fine.
 */
export const getDestinationSurveyIssue = (
  facts: TDestinationSurveyFacts | null
): TDestinationSurveyIssue | null => {
  if (!facts) return "notFound";
  if (getEffectiveVisibility(facts) !== "workspace") return "restricted";
  if (isSingleUseEnabled(facts.singleUse)) return "singleUse";
  if (facts.pin) return "pin";
  return null;
};

/**
 * Whether a survey can be held by a Pop-up's Survey item: everything a Destination survey needs, and an
 * Intercept survey (`type: app`), since it runs inside the Pop-up on the customer's page.
 */
export const getHeldSurveyIssue = (facts: TDestinationSurveyFacts | null): TDestinationSurveyIssue | null =>
  getDestinationSurveyIssue(facts) ??
  (facts && (HELD_SURVEY_TYPES as readonly string[]).includes(facts.type) ? null : "notAppSurvey");

/** The issue of the survey a state links: a Pop-up's held survey or a Destination survey. */
export const getLinkedSurveyIssue = (
  state: TCreativeState,
  facts: TDestinationSurveyFacts | null
): TDestinationSurveyIssue | null =>
  state.type === "popup" && getPopupHeldSurveyId(state.content) !== null
    ? getHeldSurveyIssue(facts)
    : getDestinationSurveyIssue(facts);

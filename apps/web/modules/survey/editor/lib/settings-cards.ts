import type { TOverlay, TPlacement } from "@formbricks/types/common";
import type { TBaseFilters, TSegment } from "@formbricks/types/segment";
import { getDisplayIntervalDays } from "@formbricks/types/surveys/display-interval";
import type { TSurvey, TSurveyWorkspaceOverwrites } from "@formbricks/types/surveys/types";
import { countShowConditions } from "@/modules/ee/creatives/lib/panel-summaries";
import type { TEditorIssue } from "./validation-issue-types";

/*
 * What the survey editor's folded Settings cards say about their values (`EditorPanel`'s `summary`), and
 * which card a refused save or publish points at. Each summary is a description, not copy: the cards turn
 * it into literal `t()` keys, which the i18n scanner needs, and join the parts with " · ".
 */

export type TSettingsCardId = "trigger" | "audience" | "response" | "recontact";

// The Settings-tab issue fields (`TEditorIssue.field`) by the card that edits them.
const ISSUE_FIELD_CARDS: Record<string, TSettingsCardId> = {
  trigger: "trigger",
  triggers: "trigger",
  showConditions: "trigger",
  delay: "trigger",
  autoClose: "trigger",
  displayPercentage: "trigger",
  targeting: "audience",
  segment: "audience",
  responseLimit: "response",
  autoComplete: "response",
  publishOn: "response",
  closeOn: "response",
  closedMessage: "response",
  surveyClosedMessage: "response",
  recaptcha: "response",
  displayOption: "recontact",
  displayIntervalDays: "recontact",
  displayLimit: "recontact",
  recontactDays: "recontact",
};

/** The Settings card a refused save or publish points at, or null when no card edits the field. */
export const getSettingsIssueCard = (issue: Pick<TEditorIssue, "tab" | "field">): TSettingsCardId | null =>
  issue.tab === "settings" && issue.field ? (ISSUE_FIELD_CARDS[issue.field] ?? null) : null;

/** The issues on one Settings card. */
export const getSettingsCardIssues = (
  issues: readonly TEditorIssue[],
  card: TSettingsCardId
): TEditorIssue[] => issues.filter((issue) => getSettingsIssueCard(issue) === card);

export interface TTriggerSummary {
  /** The actions that show the survey, by name. */
  actionNames: string[];
  openedByCreatives: boolean;
  conditionCount: number;
  /** Seconds after the trigger; 0 is none. */
  delay: number;
  displayPercentage: number | null;
}

export const getTriggerSummary = (
  survey: Pick<TSurvey, "triggers" | "showConditions" | "delay" | "displayPercentage">,
  creativeCount: number
): TTriggerSummary => ({
  actionNames: survey.triggers.filter(Boolean).map((trigger) => trigger.actionClass.name),
  openedByCreatives: creativeCount > 0,
  conditionCount: countShowConditions(survey.showConditions ?? null),
  delay: survey.delay,
  displayPercentage: survey.displayPercentage ?? null,
});

/** How many filters a segment holds, counting those inside groups. */
export const countSegmentFilters = (filters: TBaseFilters): number =>
  filters.reduce(
    (count, filter) => count + (Array.isArray(filter.resource) ? countSegmentFilters(filter.resource) : 1),
    0
  );

export type TTargetingSummary =
  | { kind: "everyone" }
  | { kind: "segment"; title: string }
  | { kind: "filters"; count: number };

/** A saved segment by its title, a survey's own filters by their count, no filters as everyone. */
export const getTargetingSummary = (
  segment: Pick<TSegment, "isPrivate" | "title" | "filters"> | null
): TTargetingSummary => {
  if (segment && !segment.isPrivate) return { kind: "segment", title: segment.title };
  const count = segment ? countSegmentFilters(segment.filters) : 0;
  return count === 0 ? { kind: "everyone" } : { kind: "filters", count };
};

export type TResponseOptionPart =
  | "startsOnDate"
  | "closesOnDate"
  | "responseLimit"
  | "spamProtection"
  | "finishLater"
  | "closedMessage"
  | "autoAdvance"
  | "hideBackButton"
  | "captureIp"
  | "anonymize";

/** The Response options that are on, in the card's order. None on reads as "No limits". */
export const getResponseOptionsSummary = (
  survey: Pick<
    TSurvey,
    | "type"
    | "publishOn"
    | "closeOn"
    | "autoComplete"
    | "recaptcha"
    | "finishLater"
    | "surveyClosedMessage"
    | "isAutoProgressingEnabled"
    | "isBackButtonHidden"
    | "isCaptureIpEnabled"
    | "isAnonymizeResponsesEnabled"
  >,
  isSpamProtectionAllowed: boolean
): TResponseOptionPart[] => {
  const isLink = survey.type === "link";
  const isOn: [TResponseOptionPart, boolean][] = [
    ["startsOnDate", !!survey.publishOn],
    ["closesOnDate", !!survey.closeOn],
    ["responseLimit", survey.autoComplete !== null],
    // A link survey's reCAPTCHA, PIN and email verification belong to its Links (ADR 0116), so only an app
    // survey's card has spam protection.
    ["spamProtection", !isLink && isSpamProtectionAllowed && !!survey.recaptcha?.enabled],
    ["finishLater", !isLink && !!survey.finishLater?.enabled],
    // The closed message only exists on link surveys.
    ["closedMessage", isLink && !!survey.surveyClosedMessage],
    ["autoAdvance", survey.isAutoProgressingEnabled],
    ["hideBackButton", survey.isBackButtonHidden],
    // Anonymizing overrides IP capture, as the card's switch shows.
    ["captureIp", survey.isCaptureIpEnabled && !survey.isAnonymizeResponsesEnabled],
    ["anonymize", survey.isAnonymizeResponsesEnabled],
  ];
  return isOn.filter(([, on]) => on).map(([part]) => part);
};

export type TCooldownSummary = { kind: "workspace" } | { kind: "none" } | { kind: "days"; days: number };

export type TRecontactSummary =
  | { kind: "creativesOnly" }
  | {
      kind: "options";
      displayOption: TSurvey["displayOption"];
      displayLimit: number | null;
      /** The days of "Show at intervals until they respond", stored as `displayOnce` (ADR 0128). */
      displayIntervalDays: number | null;
      cooldown: TCooldownSummary;
    };

/** How often the survey shows and its cooldown; only creatives opening it switches both off. */
export const getRecontactSummary = (
  survey: Pick<TSurvey, "displayOption" | "displayIntervalDays" | "displayLimit" | "recontactDays">,
  isCreativesOnly: boolean
): TRecontactSummary => {
  if (isCreativesOnly) return { kind: "creativesOnly" };
  let cooldown: TCooldownSummary = { kind: "days", days: survey.recontactDays ?? 0 };
  if (survey.recontactDays === null) cooldown = { kind: "workspace" };
  else if (survey.recontactDays === 0) cooldown = { kind: "none" };
  return {
    kind: "options",
    displayOption: survey.displayOption,
    displayLimit: survey.displayOption === "displaySome" ? (survey.displayLimit ?? 1) : null,
    displayIntervalDays: getDisplayIntervalDays(survey),
    cooldown,
  };
};

export type TPlacementSummary =
  | { kind: "workspaceDefault" }
  | { kind: "own"; placement: TPlacement; overlay: TOverlay };

/**
 * The workspace's placement until the survey sets any of it (placement, overlay or click-outside close)
 * itself; then the placement and overlay it shows with, its own and the workspace's together.
 */
export const getPlacementSummary = (
  overwrites: TSurveyWorkspaceOverwrites | null | undefined,
  resolved: { placement: TPlacement; overlay: TOverlay }
): TPlacementSummary =>
  overwrites?.placement == null && overwrites?.overlay == null && overwrites?.clickOutsideClose == null
    ? { kind: "workspaceDefault" }
    : { kind: "own", placement: resolved.placement, overlay: resolved.overlay };

import { z } from "zod";
import type { CreativeResourceBaseZodType } from "@formbricks/api-v3-schemas";
import type { TSurveyStatus, TSurveyType } from "@formbricks/types/surveys/types";
import { isAppSurveyMissingTriggersToPublish } from "@/lib/survey/publish-rule";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TSurveyVisibilityBlocker } from "@/modules/survey/visibility/types";
import { type TCreativeDestinationSurveyState, getCreativeDisplayState } from "./display-status";

/**
 * What the survey screens show about the creatives that open a survey (ENG-3579, ENG-3868): who
 * a status change affects, what the editor's cards say, and why a change is refused. Pure functions
 * over the creatives `GET /api/v3/creatives?surveyId=` returns; the screens fetch, these decide.
 */

/**
 * A **linked creative** as the survey screens read it: never archived, and either its Destination is this
 * survey or, for a Pop-up, its Survey item holds it.
 */
export type TSurveyLinkedCreative = Pick<
  CreativeResourceBaseZodType,
  | "id"
  | "name"
  | "type"
  | "status"
  | "displayStatus"
  | "displayStatusReason"
  | "archivedAt"
  | "schedule"
  | "destination"
>;

/**
 * How a linked creative uses the survey. A Pop-up with a Survey item **shows** it, inside the Pop-up, and
 * follows its Display and Recontact options; a feedback button, a banner, or a Pop-up through its Button
 * **opens** it on a click, whatever those options say (ENG-3579).
 */
export type TSurveyLinkRole = "shows" | "opens";

/** A Pop-up that holds the survey has no Destination; every other linked creative has the survey as one. */
export const getSurveyLinkRole = (
  creative: Pick<TSurveyLinkedCreative, "type" | "destination">
): TSurveyLinkRole => (creative.type === "popup" && creative.destination === null ? "shows" : "opens");

/** The linked creatives that show the survey: the Pop-ups that hold it. */
export const getPopupsShowingSurvey = <T extends Pick<TSurveyLinkedCreative, "type" | "destination">>(
  creatives: readonly T[]
): T[] => creatives.filter((creative) => getSurveyLinkRole(creative) === "shows");

const ACTIVE_SURVEY: TCreativeDestinationSurveyState = { status: "inProgress", archivedAt: null };

const toDate = (value: string | null): Date | null => (value === null ? null : new Date(value));

/**
 * Whether the creative shows, now or once its schedule starts, while its survey is Active: the ones a
 * survey pausing takes down with it (Paused with its survey) and a survey resuming brings back. Drafts,
 * creatives their author paused or closed, and finished schedules are unaffected either way.
 */
const showsWithActiveSurvey = (creative: TSurveyLinkedCreative, now: Date): boolean => {
  const { status } = getCreativeDisplayState(
    {
      status: creative.status,
      archivedAt: toDate(creative.archivedAt),
      startAt: toDate(creative.schedule.startAt),
      endAt: toDate(creative.schedule.endAt),
      destinationSurvey: ACTIVE_SURVEY,
      // A linked creative has its Destination; an action it lacks is what the server reported.
      deliveryGap: creative.displayStatusReason === "actionMissing" ? "actionMissing" : null,
    },
    now
  );
  return status === "active" || status === "scheduled";
};

export type TSurveyStatusChangeKind = "pause" | "close" | "resume";

export type TSurveyStatusChangePlan = Readonly<{
  kind: TSurveyStatusChangeKind;
  /** Every creative that opens the survey (drafts and paused ones too), in the order given. */
  creatives: TSurveyLinkedCreative[];
  /** The ones the change pauses or brings back: those that show while the survey is Active. */
  affected: TSurveyLinkedCreative[];
}>;

const getStatusChangeKind = (from: TSurveyStatus, to: TSurveyStatus): TSurveyStatusChangeKind | null => {
  if (from === "inProgress" && to === "paused") return "pause";
  if (from === "inProgress" && to === "completed") return "close";
  if ((from === "paused" || from === "completed") && to === "inProgress") return "resume";
  return null;
};

/**
 * The confirmation a survey status change needs, or `null` when it needs none: the change doesn't
 * stop or restart the survey, or no creative opens it. It names every creative that opens the survey,
 * and which of them the change takes down or brings back.
 */
export const planSurveyStatusChange = ({
  from,
  to,
  creatives,
  now,
}: Readonly<{
  from: TSurveyStatus;
  to: TSurveyStatus;
  creatives: readonly TSurveyLinkedCreative[];
  now: Date;
}>): TSurveyStatusChangePlan | null => {
  const kind = getStatusChangeKind(from, to);
  if (!kind || creatives.length === 0) return null;
  const affected = creatives.filter((creative) => showsWithActiveSurvey(creative, now));
  return { kind, creatives: [...creatives], affected };
};

/**
 * Whether to pause the survey's creatives before it resumes: the author chose to keep the ones the
 * resume would bring back paused. One request pauses every In progress creative the survey opens,
 * however many (`POST /api/v3/creatives/pause`, never a draft, which pausing would publish). Pausing
 * writes the creative's own status, so it stays paused through later survey changes until its author
 * resumes it.
 */
export const shouldKeepCreativesPaused = (plan: TSurveyStatusChangePlan, keepPaused: boolean): boolean =>
  plan.kind === "resume" && keepPaused && plan.affected.length > 0;

/**
 * How creatives open the survey, for the editor's Recontact & Visibility card. A click ignores the
 * survey's recontact, cooldown and display limits (ENG-3579), so when only creatives open it those
 * settings govern nothing and are switched off; with actions of its own they still govern its
 * automatic popups. A Pop-up that shows the survey follows them (`shownByPopup`), so they stay editable
 * whatever else opens it. `null` when no linked creative opens or shows it.
 */
export type TCreativeOpenedMode = "creativesOnly" | "creativesAndActions" | "shownByPopup";

export const getCreativeOpenedMode = ({
  triggers,
  creatives,
}: Readonly<{
  /** The survey's own triggers; the editor's list can hold empty slots, which aren't actions. */
  triggers: readonly unknown[];
  creatives: readonly TSurveyLinkedCreative[];
}>): TCreativeOpenedMode | null => {
  if (creatives.length === 0) return null;
  if (getPopupsShowingSurvey(creatives).length > 0) return "shownByPopup";
  return triggers.some(Boolean) ? "creativesAndActions" : "creativesOnly";
};

/**
 * Whether the switch for single-use links or a PIN is locked: a creative's Destination can't have
 * either, so a survey creatives open can't turn one on. The server refuses only turning one on
 * (409), so a setting already on stays free to turn off.
 */
export const isDestinationSettingLocked = ({
  creatives,
  isOn,
}: Readonly<{ creatives: readonly TSurveyLinkedCreative[]; isOn: boolean }>): boolean =>
  creatives.length > 0 && !isOn;

/** What decides whether a survey shows without the creative about to stop opening it. */
export type TOpenedSurveyFacts = Readonly<{
  type: TSurveyType;
  status: TSurveyStatus;
  /** Its own actions (`distribution.triggers`). */
  triggers: readonly unknown[];
}>;

/**
 * Whether archiving, deleting or relinking `creativeId` leaves a live app survey that nothing opens: it
 * is In progress, has no action of its own (the publish rule's case, `publish-rule.ts`), and no other
 * non-archived creative opens it. The change still goes through; the admin screens confirm it first.
 */
export const leavesSurveyUnopened = ({
  survey,
  linkedCreatives,
  creativeId,
}: Readonly<{
  survey: TOpenedSurveyFacts;
  linkedCreatives: readonly TSurveyLinkedCreative[];
  creativeId: string;
}>): boolean =>
  survey.status === "inProgress" &&
  isAppSurveyMissingTriggersToPublish({
    type: survey.type,
    status: survey.status,
    triggers: survey.triggers,
    isOpenedByCreative: linkedCreatives.some(({ id }) => id !== creativeId),
  });

/**
 * The creatives' names as one list in the UI's language ("A, B and C"), for the survey screens' copy
 * ("{creatives}" placeholders).
 */
export const joinCreativeNames = (
  creatives: readonly Readonly<{ name: string }>[],
  language: string
): string => new Intl.ListFormat(language, { type: "conjunction" }).format(creatives.map(({ name }) => name));

const LINKED_CREATIVES_PROBLEM_CODE = "survey_has_linked_creatives";

// `LinkedCreativesProblem.yml`'s `details`; the problem schemas aren't generated, so it is read here.
const ZLinkedCreativesDetails = z.object({
  creatives: z.array(z.object({ id: z.string(), name: z.string() })),
});

/**
 * The creatives that refused a survey delete (409 `survey_has_linked_creatives`), as blockers for
 * the visibility blockers UI, or `null` when the error is anything else. A refusal whose `details`
 * can't be read still counts, naming no one.
 */
export const getLinkedCreativesBlockers = (error: unknown): TSurveyVisibilityBlocker[] | null => {
  if (!(error instanceof V3ApiError) || error.code !== LINKED_CREATIVES_PROBLEM_CODE) return null;
  const details = ZLinkedCreativesDetails.safeParse(error.details);
  if (!details.success) return [];
  return details.data.creatives.map(({ id, name }) => ({ id, name, type: "creative" }));
};

import type {
  CreativeDisplayStatusReasonZodType,
  CreativeDisplayStatusZodType,
  CreativeStatusZodType,
} from "@formbricks/api-v3-schemas";

// The status a creative shows is derived, never stored: the author's own status, narrowed by
// archiving, its schedule, what delivery needs (a Destination, an action), the survey it opens or holds and
// the Pop-up it opens. Nothing writes a status when a schedule ends or a
// survey pauses, so the list, the editor, the API and the SDK can't disagree. `creativeDisplayStatusSql`
// (display-status-sql.ts) is the SQL twin the list filter uses; `display-status-cases.ts` holds both to
// one case table.

/** Stored on the row: the author's intent, the same values as a survey's status. */
export type TCreativeStatus = CreativeStatusZodType;
export type TCreativeDisplayStatus = CreativeDisplayStatusZodType;
export type TCreativeDisplayStatusReason = CreativeDisplayStatusReasonZodType;

/** The Destination survey's own lifecycle facts. Active means `inProgress` and not archived. */
export interface TCreativeDestinationSurveyState {
  status: "draft" | "inProgress" | "paused" | "completed";
  archivedAt: Date | null;
}

/**
 * Why the SDK can never show a published creative (`toCreativePayloads` leaves it out): it needs a
 * Destination and has none, or it shows on an action and has none (`getCreativeDeliveryGap`).
 */
export type TCreativeDeliveryGap = Extract<
  TCreativeDisplayStatusReason,
  "destinationMissing" | "actionMissing"
>;

/** The one rule delivery and the derived status share for what keeps a creative off every site. */
export const getCreativeDeliveryGap = ({
  needsDestination,
  hasDestination,
  showOn,
  triggerCount,
}: Readonly<{
  /**
   * A feedback button, a banner or a Pop-up with a button, or a Pop-up with a Survey item (which needs
   * the survey it holds).
   */
  needsDestination: boolean;
  /** It has that Destination, or that held survey. */
  hasDestination: boolean;
  showOn: "pageView" | "action" | "creative";
  triggerCount: number;
}>): TCreativeDeliveryGap | null => {
  if (needsDestination && !hasDestination) return "destinationMissing";
  if (showOn === "action" && triggerCount === 0) return "actionMissing";
  return null;
};

export interface TCreativeStatusInput {
  status: TCreativeStatus;
  archivedAt: Date | null;
  startAt: Date | null;
  endAt: Date | null;
  /** The survey the creative opens; `null` when it opens a link or nothing. */
  destinationSurvey: TCreativeDestinationSurveyState | null;
  /** What it lacks to be delivered at all; `null` when nothing. */
  deliveryGap: TCreativeDeliveryGap | null;
  /**
   * The derived status of the Pop-up a feedback button or a banner opens; `null` (or absent) when it
   * opens no Pop-up. Anything but `active` pauses it ("Paused with its Pop-up").
   */
  destinationPopupStatus?: TCreativeDisplayStatus | null;
}

export interface TCreativeDisplayState {
  status: TCreativeDisplayStatus;
  reason: TCreativeDisplayStatusReason;
}

export const isDestinationSurveyActive = (survey: TCreativeDestinationSurveyState): boolean =>
  survey.status === "inProgress" && survey.archivedAt === null;

export const getCreativeDisplayState = (
  {
    status,
    archivedAt,
    startAt,
    endAt,
    destinationSurvey,
    deliveryGap,
    destinationPopupStatus,
  }: TCreativeStatusInput,
  now: Date
): TCreativeDisplayState => {
  if (archivedAt) return { status: "archived", reason: null };
  if (status === "draft") return { status: "draft", reason: null };
  if (status === "completed") return { status: "closed", reason: null };
  if (endAt && endAt <= now) return { status: "closed", reason: "scheduleEnded" };
  if (status === "paused") return { status: "paused", reason: null };
  // Never delivered, so never shown: Paused, with what it lacks, rather than Scheduled or Active.
  if (deliveryGap) return { status: "paused", reason: deliveryGap };
  if (startAt && startAt > now) return { status: "scheduled", reason: null };
  if (destinationSurvey && !isDestinationSurveyActive(destinationSurvey)) {
    return { status: "paused", reason: "surveyNotActive" };
  }
  if (destinationPopupStatus && destinationPopupStatus !== "active") {
    return { status: "paused", reason: "popupNotActive" };
  }
  return { status: "active", reason: null };
};

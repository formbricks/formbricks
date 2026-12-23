import "server-only";
import type { CreativeDestinationZodType, CreativeResourceZodType } from "@formbricks/api-v3-schemas";
import {
  type TCreativeState,
  getCreativeWarnings,
  needsDestination,
  needsHeldSurvey,
  toCreativeShowConditions,
} from "@/modules/ee/creatives/lib/creative";
import {
  type TCreativeDisplayStatus,
  getCreativeDeliveryGap,
  getCreativeDisplayState,
} from "@/modules/ee/creatives/lib/display-status";
import {
  getPopupHeldSurveyId,
  storedPopupHasItem,
  withPopupSurveyName,
} from "@/modules/ee/creatives/lib/popup";
import { getLinkedSurveyIssue, toCreativeState } from "@/modules/ee/creatives/lib/record";
import type { TCreativeRecord, TDestinationPopupFacts } from "@/modules/ee/creatives/lib/repository";

/**
 * A stored creative as the v3 `CreativeResource`. The read-only fields are derived here and only here:
 * `displayStatus` and its reason (from the author's status, archiving, the schedule and the Destination
 * survey at `now`), `destination.opensAs` (from the survey's type), the opened Pop-up's own
 * `destination.popupDisplayStatus` and `warnings`.
 */

export type TV3CreativeResource = CreativeResourceZodType;

const serializeDestination = (
  record: TCreativeRecord,
  state: TCreativeState,
  popupDisplayStatus: TCreativeDisplayStatus | null
): CreativeDestinationZodType | null => {
  if (state.destination === null) return null;
  if (record.popup && popupDisplayStatus) {
    return { type: "popup", popupId: record.popup.id, popupName: record.popup.name, popupDisplayStatus };
  }
  if (record.survey) {
    return {
      type: "survey",
      surveyId: record.survey.id,
      surveyName: record.survey.name,
      opensAs: record.survey.type === "app" ? "popup" : "newTab",
    };
  }
  if (record.linkUrl) return { type: "link", url: record.linkUrl, opensAs: "newTab" };
  return null;
};

/**
 * The two facts delivery needs of a creative: what it must have to be shown (a Destination, or a
 * Pop-up's held survey) and whether it has it.
 */
const getDeliveryNeeds = (state: TCreativeState): { needsDestination: boolean; hasDestination: boolean } => {
  if (needsHeldSurvey(state)) {
    return {
      needsDestination: true,
      hasDestination: state.type === "popup" && getPopupHeldSurveyId(state.content) !== null,
    };
  }
  return { needsDestination: needsDestination(state), hasDestination: state.destination !== null };
};

/** The derived status of the Pop-up a feedback button or banner opens, from its row as the opener's read includes it. */
const getDestinationPopupStatus = (popup: TDestinationPopupFacts, now: Date): TCreativeDisplayStatus => {
  const holdsSurvey = storedPopupHasItem(popup.content, "survey");
  return getCreativeDisplayState(
    {
      status: popup.status,
      archivedAt: popup.archivedAt,
      startAt: popup.startAt,
      endAt: popup.endAt,
      destinationSurvey: popup.survey,
      deliveryGap: getCreativeDeliveryGap({
        needsDestination: holdsSurvey || storedPopupHasItem(popup.content, "button"),
        hasDestination: popup.surveyId !== null || popup.linkUrl !== null,
        showOn: popup.showOn,
        triggerCount: popup._count.triggers,
      }),
    },
    now
  ).status;
};

export const serializeV3Creative = (record: TCreativeRecord, now: Date): TV3CreativeResource => {
  const state = toCreativeState(record);
  const destinationPopupStatus = record.popup ? getDestinationPopupStatus(record.popup, now) : null;
  const display = getCreativeDisplayState(
    {
      status: state.status,
      archivedAt: state.archivedAt,
      startAt: state.schedule.startAt,
      endAt: state.schedule.endAt,
      destinationSurvey: record.survey
        ? { status: record.survey.status, archivedAt: record.survey.archivedAt }
        : null,
      deliveryGap: getCreativeDeliveryGap({
        ...getDeliveryNeeds(state),
        showOn: state.distribution.showOn,
        triggerCount: state.distribution.triggers.length,
      }),
      destinationPopupStatus,
    },
    now
  );

  const base = {
    id: record.id,
    workspaceId: record.workspaceId,
    name: state.name,
    status: state.status,
    displayStatus: display.status,
    displayStatusReason: display.reason,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    publishedAt: state.publishedAt?.toISOString() ?? null,
    archivedAt: state.archivedAt?.toISOString() ?? null,
    creator: record.creator ? { name: record.creator.name } : null,
    defaultLanguage: state.defaultLanguage,
    languages: [
      { code: state.defaultLanguage, default: true, enabled: true },
      ...state.languages.map(({ code, enabled }) => ({ code, default: false, enabled })),
    ],
    autoSelectLanguage: state.autoSelectLanguage,
    destination: serializeDestination(record, state, destinationPopupStatus),
    distribution: {
      ...state.distribution,
      conditions: toCreativeShowConditions(state.distribution.conditions),
    },
    schedule: {
      startAt: state.schedule.startAt?.toISOString() ?? null,
      endAt: state.schedule.endAt?.toISOString() ?? null,
    },
    warnings: getCreativeWarnings(state, record.survey ? getLinkedSurveyIssue(state, record.survey) : null),
  };

  if (state.type === "feedbackButton") {
    return { ...base, type: "feedbackButton", content: state.content, styling: state.styling };
  }
  if (state.type === "banner") {
    return { ...base, type: "banner", content: state.content, styling: state.styling };
  }
  // A Pop-up holds its survey in `Creative.surveyId`, so the row's survey is the one its Survey item names.
  const content = withPopupSurveyName(state.content, record.survey?.name ?? null);
  return { ...base, type: "popup", content, styling: state.styling };
};

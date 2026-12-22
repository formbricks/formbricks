import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ZId, ZOptionalNumber } from "@formbricks/types/common";
import { labelEmbeddedFields } from "@formbricks/types/embedded-data-label";
import { getIngestedEmbeddedFields } from "@formbricks/types/embedded-data-resolver";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TResponseContact,
  TResponseContactAttributes,
  TResponseData,
  TResponseFilterCriteria,
  TResponseTtc,
  ZResponseFilterCriteria,
} from "@formbricks/types/responses";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { listFormFieldAnswers } from "@formbricks/types/surveys/form-fields";
import { findByLocalizedLabel, matrixRowKeysOf } from "@formbricks/types/surveys/localized-label";
import {
  type TNotShownRecordKey,
  type TResponseNotShown,
  getNotShownElementIds,
  getNotShownIds,
} from "@formbricks/types/surveys/not-shown";
import {
  TSurvey,
  TSurveyElementSummaryAddress,
  TSurveyElementSummaryContactInfo,
  TSurveyElementSummaryDate,
  TSurveyElementSummaryFileUpload,
  TSurveyElementSummaryFormFields,
  TSurveyElementSummaryHiddenFields,
  TSurveyElementSummaryMultipleChoice,
  TSurveyElementSummaryOpenText,
  TSurveyElementSummaryRanking,
  TSurveyLanguage,
  TSurveySummary,
} from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getQuotasSummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { RESPONSES_PER_PAGE } from "@/lib/constants";
import { getDisplayCountBySurveyId } from "@/lib/display/service";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { TResponseCursor, ZResponseCursor, whereAfterResponseCursor } from "@/lib/response/pagination";
import { resultsContactSelection, toResultsResponseContact } from "@/lib/response/results-contact";
import { buildWhereClause } from "@/lib/response/where-clause";
import { getSurvey } from "@/lib/survey/service";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { displayEmbeddedValue } from "@/modules/embedded-data/lib/value-display";
import { createSignatureSummaryAccumulator } from "./signature-summary";
import { convertFloatTo2Decimal } from "./utils";

interface TSurveySummaryResponse {
  id: string;
  data: TResponseData;
  updatedAt: Date;
  contact: TResponseContact | null;
  contactAttributes: TResponseContactAttributes;
  language: string | null;
  ttc: TResponseTtc;
  finished: boolean;
  /** What the respondent was not shown (ENG-6936); `null` or absent means unknown, read as today. */
  notShown?: TResponseNotShown | null;
}

type TNotShownLookup = (response: TSurveySummaryResponse, elementId: string) => boolean;

/**
 * Whether a response's not-shown record lists an element (ENG-6936). Read from the record written at
 * answer time, never by re-running today's show-if, so editing a show-if leaves past results as
 * they were. Resolved once per response.
 */
const createNotShownLookup = (survey: TSurvey): TNotShownLookup => {
  const resolved = new WeakMap<TSurveySummaryResponse, Set<string>>();
  return (response: TSurveySummaryResponse, elementId: string): boolean => {
    let notShown = resolved.get(response);
    if (!notShown) {
      notShown = getNotShownElementIds(response.notShown, survey.blocks);
      resolved.set(response, notShown);
    }
    return notShown.has(elementId);
  };
};

/**
 * Option bases (ENG-6937): adds one answered respondent (one in an element's base) to `counts`, the
 * number not shown each option, matrix row or matrix column, by id. Read from the response's record; a
 * response without one (`null`, from before 6.2) saw every option, as results read it today. Only ids
 * in `knownIds` (the element's options or rows today) are counted, so ids in stored records cannot
 * grow `counts` past the survey's own size.
 */
const addOptionsNotShown = (
  counts: Record<string, number>,
  knownIds: ReadonlySet<string>,
  response: TSurveySummaryResponse,
  recordKey: TNotShownRecordKey,
  elementId: string
): void => {
  for (const optionId of new Set(getNotShownIds(response.notShown, recordKey, elementId))) {
    if (knownIds.has(optionId)) counts[optionId] = (counts[optionId] ?? 0) + 1;
  }
};

/**
 * Whether the response's record lists an option, row or column of an element as not shown. A pick of
 * one that survives in the stored answer (an answer given before a language switch, or kept by an
 * older bundle) is left out of the counts, as the export leaves it blank (P51): otherwise an option's
 * count could exceed the respondents it was shown to.
 */
const wasOptionNotShown = (
  response: TSurveySummaryResponse,
  recordKey: TNotShownRecordKey,
  elementId: string,
  optionId: string | undefined
): boolean =>
  optionId !== undefined && getNotShownIds(response.notShown, recordKey, elementId).includes(optionId);

/**
 * An option's share over the respondents shown it: `base` (who answered the element) less those not
 * shown it. `shownCount` is set only when that base is smaller than the element's, so a survey without
 * option show-if reads exactly as before. A Hidden option carries `hidden`, so results label it.
 */
const getOptionBase = (
  count: number,
  base: number,
  notShownCount: number | undefined,
  option: { hidden?: boolean } | undefined
): { percentage: number; shownCount?: number; hidden?: true } => {
  const shown = base - (notShownCount ?? 0);
  return {
    percentage: shown > 0 ? convertFloatTo2Decimal((count / shown) * 100) : 0,
    ...(notShownCount ? { shownCount: shown } : {}),
    ...(option?.hidden ? { hidden: true as const } : {}),
  };
};

/** A summary response as fetched, with the `createdAt` the batch loop continues after. */
type TSurveySummaryResponseRow = TSurveySummaryResponse & { createdAt: Date };

const getElementIdToBlockIdMap = (survey: TSurvey): Record<string, string> => {
  return survey.blocks.reduce<Record<string, string>>((acc, block) => {
    // A stored block can lack `elements` (an unvalidated draft or migrated block, ENG-2497).
    (block.elements ?? []).forEach((element) => {
      acc[element.id] = block.id;
    });
    return acc;
  }, {});
};

const getBlockTimesForResponse = (
  response: TSurveySummaryResponse,
  survey: TSurvey
): Record<string, number> => {
  return survey.blocks.reduce<Record<string, number>>((acc, block) => {
    const maxElementTtc = (block.elements ?? []).reduce((maxTtc, element) => {
      const elementTtc = response.ttc?.[element.id] ?? 0;
      return Math.max(maxTtc, elementTtc);
    }, 0);

    acc[block.id] = maxElementTtc;
    return acc;
  }, {});
};

/**
 * The summary's meta, folded one response at a time. `blockTimes` lets the caller share the per-block
 * times it already worked out for the drop-off.
 */
const createMetaAccumulator = (survey: TSurvey) => {
  let responseCount = 0;
  let completedResponses = 0;
  let ttcResponseCount = 0;
  let ttcSum = 0;

  return {
    add: (
      response: TSurveySummaryResponse,
      blockTimes: Record<string, number> = getBlockTimesForResponse(response, survey)
    ) => {
      responseCount++;
      if (!response.finished) return;

      completedResponses++;

      const responseBlockTtcTotal = Object.values(blockTimes).reduce((sum, ttc) => sum + ttc, 0);
      // Fall back to _total without block mappings.
      const responseTtcTotal =
        responseBlockTtcTotal > 0 ? responseBlockTtcTotal : (response.ttc?._total ?? 0);
      if (responseTtcTotal > 0) {
        ttcResponseCount++;
        ttcSum += responseTtcTotal;
      }
    },
    finish: (displayCount: number, quotas: TSurveySummary["quotas"]): TSurveySummary["meta"] => {
      const startsPercentage = displayCount > 0 ? (responseCount / displayCount) * 100 : 0;
      const completedPercentage = displayCount > 0 ? (completedResponses / displayCount) * 100 : 0;
      const dropOffCount = responseCount - completedResponses;
      const dropOffPercentage = responseCount > 0 ? (dropOffCount / responseCount) * 100 : 0;
      const ttcAverage = ttcResponseCount > 0 ? ttcSum / ttcResponseCount : 0;

      const quotasCompleted = quotas.filter((quota) => quota.count >= quota.limit).length;
      const quotasCompletedPercentage = quotas.length > 0 ? (quotasCompleted / quotas.length) * 100 : 0;

      return {
        displayCount: displayCount || 0,
        totalResponses: responseCount,
        startsPercentage: convertFloatTo2Decimal(startsPercentage),
        completedResponses,
        completedPercentage: convertFloatTo2Decimal(completedPercentage),
        dropOffCount,
        dropOffPercentage: convertFloatTo2Decimal(dropOffPercentage),
        ttcAverage: convertFloatTo2Decimal(ttcAverage),
        quotasCompleted,
        quotasCompletedPercentage,
      };
    },
  };
};

export const getSurveySummaryMeta = (
  survey: TSurvey,
  responses: TSurveySummaryResponse[],
  displayCount: number,
  quotas: TSurveySummary["quotas"]
): TSurveySummary["meta"] => {
  const meta = createMetaAccumulator(survey);
  responses.forEach((response) => meta.add(response));
  return meta.finish(displayCount, quotas);
};

// Determine whether a response interacted with a given element.
// An element was "seen" if the respondent has a ttc entry for it OR provided an answer.
// This is more reliable than replaying survey logic, which can misattribute impressions
// when branching logic skips elements or when partial response data is insufficient
// to evaluate conditions correctly.
const wasElementSeen = (response: TSurveySummaryResponse, elementId: string): boolean => {
  return (response.ttc != null && response.ttc[elementId] > 0) || response.data[elementId] !== undefined;
};

/** The drop-off, folded one response at a time; the display count is only known at the end. */
const createDropOffAccumulator = (
  survey: TSurvey,
  elements: TSurveyElement[],
  isNotShown: TNotShownLookup = createNotShownLookup(survey)
) => {
  const totalTtc: Record<string, number> = {};
  const responseCounts: Record<string, number> = {};
  for (const element of elements) {
    totalTtc[element.id] = 0;
    responseCounts[element.id] = 0;
  }

  const dropOffArr = new Array(elements.length).fill(0) as number[];
  const impressionsArr = new Array(elements.length).fill(0) as number[];
  const notShownArr = new Array(elements.length).fill(0) as number[];
  const elementIdToBlockId = getElementIdToBlockIdMap(survey);

  return {
    add: (
      response: TSurveySummaryResponse,
      blockTimes: Record<string, number> = getBlockTimesForResponse(response, survey)
    ) => {
      // Calculate total time-to-completion per element
      Object.keys(totalTtc).forEach((elementId) => {
        const blockId = elementIdToBlockId[elementId];
        const blockTtc = blockId ? (blockTimes[blockId] ?? 0) : 0;
        if (blockTtc > 0 && !isNotShown(response, elementId)) {
          totalTtc[elementId] += blockTtc;
          responseCounts[elementId]++;
        }
      });

      // Count impressions based on actual interaction data (ttc + response data)
      // instead of replaying survey logic which is unreliable with branching
      let lastSeenIdx = -1;

      for (let i = 0; i < elements.length; i++) {
        const element = elements[i];
        // Not shown counts as neither seen nor skipped, so it is no impression and no drop-off either.
        if (isNotShown(response, element.id)) {
          notShownArr[i]++;
          continue;
        }
        if (wasElementSeen(response, element.id)) {
          impressionsArr[i]++;
          lastSeenIdx = i;
        }
      }

      // Attribute drop-off to the last element the respondent interacted with
      if (!response.finished && lastSeenIdx >= 0) {
        dropOffArr[lastSeenIdx]++;
      }
    },
    finish: (displayCount: number): TSurveySummary["dropOff"] => {
      const averageTtc: Record<string, number> = {};
      Object.keys(totalTtc).forEach((elementId) => {
        averageTtc[elementId] =
          responseCounts[elementId] > 0 ? totalTtc[elementId] / responseCounts[elementId] : 0;
      });

      const dropOffPercentageArr = new Array(elements.length).fill(0) as number[];

      // When the welcome card is disabled, the first element's impressions should equal displayCount
      // because every survey display is an impression of the first element
      if (!survey.welcomeCard.enabled) {
        dropOffArr[0] = displayCount - impressionsArr[0];

        dropOffPercentageArr[0] =
          impressionsArr[0] - displayCount >= 0
            ? 0
            : ((displayCount - impressionsArr[0]) / displayCount) * 100 || 0;

        impressionsArr[0] = displayCount;
      } else {
        dropOffPercentageArr[0] = impressionsArr[0] > 0 ? (dropOffArr[0] / impressionsArr[0]) * 100 : 0;
      }

      for (let i = 1; i < elements.length; i++) {
        if (impressionsArr[i] !== 0) {
          dropOffPercentageArr[i] = (dropOffArr[i] / impressionsArr[i]) * 100;
        }
      }

      return elements.map((element, index) => ({
        elementId: element.id,
        elementType: element.type,
        headline: getTextContent(getLocalizedValue(element.headline, "default")),
        ttc: convertFloatTo2Decimal(averageTtc[element.id]) || 0,
        impressions: impressionsArr[index] || 0,
        dropOffCount: dropOffArr[index] || 0,
        dropOffPercentage: convertFloatTo2Decimal(dropOffPercentageArr[index]) || 0,
        notShownCount: notShownArr[index] || 0,
      }));
    },
  };
};

export const getSurveySummaryDropOff = (
  survey: TSurvey,
  elements: TSurveyElement[],
  responses: TSurveySummaryResponse[],
  displayCount: number
): TSurveySummary["dropOff"] => {
  const dropOff = createDropOffAccumulator(survey, elements);
  responses.forEach((response) => dropOff.add(response));
  return dropOff.finish(displayCount);
};

const getLanguageCode = (surveyLanguages: TSurveyLanguage[], languageCode: string | null) => {
  if (!surveyLanguages?.length || !languageCode) return "default";
  const language = surveyLanguages.find((surveyLanguage) => surveyLanguage.language.code === languageCode);
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty language code reads as the default
  return language?.default ? "default" : language?.language.code || "default";
};

/**
 * One element's summary, folded one response at a time (ENG-3754): `add` takes each response in its
 * base, newest first, and `finish` builds the summary once all are in. Nothing keeps the responses
 * themselves, only counts and the first `VALUES_LIMIT` samples, so memory stays flat however many
 * responses a survey has.
 */
interface TElementSummaryAccumulator {
  add: (response: TSurveySummaryResponse) => void;
  finish: (dropOff: TSurveySummary["dropOff"]) => TSurveySummary["summary"][number] | undefined;
}

const VALUES_LIMIT = 50;

/** The first `VALUES_LIMIT` samples and how many there were in all. */
const createSampleList = <TSample>() => {
  const samples: TSample[] = [];
  let count = 0;
  return {
    add: (makeSample: () => TSample) => {
      count++;
      if (samples.length < VALUES_LIMIT) samples.push(makeSample());
    },
    get count() {
      return count;
    },
    samples,
  };
};

const createNumericScaleCounter = (elementId: string, range: number) => {
  const choiceCountMap: Record<number, number> = {};
  for (let i = 1; i <= range; i++) {
    choiceCountMap[i] = 0;
  }

  let totalResponseCount = 0;
  let totalRating = 0;
  let dismissed = 0;

  return {
    add: (response: TSurveySummaryResponse) => {
      const answer = response.data[elementId];
      if (typeof answer === "number") {
        totalResponseCount++;
        // A score outside today's scale (the range was shortened, or a bad write) still counts in the
        // total and average, as before, but gets no bucket: only 1..range are kept.
        if (Object.hasOwn(choiceCountMap, answer)) choiceCountMap[answer]++;
        totalRating += answer;
      } else if (response.ttc && response.ttc[elementId] > 0) {
        dismissed++;
      }
    },
    result: () => {
      const choices = Object.entries(choiceCountMap).map(([label, count]) => ({
        rating: Number.parseInt(label),
        count,
        percentage: totalResponseCount > 0 ? convertFloatTo2Decimal((count / totalResponseCount) * 100) : 0,
      }));
      const average = totalResponseCount > 0 ? convertFloatTo2Decimal(totalRating / totalResponseCount) : 0;
      return { choices, choiceCountMap, totalResponseCount, dismissed, average };
    },
  };
};

const createOpenTextAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.OpenText }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryOpenText["samples"][number]>();
  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (answer && typeof answer === "string") {
        values.add(() => ({
          id: response.id,
          updatedAt: response.updatedAt,
          value: answer,
          contact: response.contact,
          contactAttributes: response.contactAttributes,
        }));
      }
    },
    finish: () => ({
      type: element.type,
      element: element,
      responseCount: values.count,
      samples: values.samples,
    }),
  };
};

/** Adds one to the count kept under `key`. */
const countOne = (counts: Map<string, number>, key: string, by = 1) =>
  counts.set(key, (counts.get(key) ?? 0) + by);

/** The values a multiple-choice answer picks: a multi select stores a list, a single select one text. */
const getPickedValues = (answer: unknown, isMulti: boolean): string[] => {
  if (isMulti) return Array.isArray(answer) ? answer.filter((value) => typeof value === "string") : [];
  return typeof answer === "string" ? [answer] : [];
};

const createMultipleChoiceAccumulator = (
  survey: TSurvey,
  element: Extract<
    TSurveyElement,
    { type: TSurveyElementTypeEnum.MultipleChoiceSingle | TSurveyElementTypeEnum.MultipleChoiceMulti }
  >
): TElementSummaryAccumulator => {
  const otherOption = element.choices.find((choice) => choice.id === "other");
  const noneOption = element.choices.find((choice) => choice.id === "none");
  const regularChoices = element.choices.filter((choice) => choice.id !== "other" && choice.id !== "none");
  const isMulti = element.type === TSurveyElementTypeEnum.MultipleChoiceMulti;

  const countById = new Map<string, number>();
  const otherValues =
    createSampleList<NonNullable<TSurveyElementSummaryMultipleChoice["choices"][number]["others"]>[number]>();
  let totalSelectionCount = 0;
  let totalResponseCount = 0;
  let unmappedCount = 0;
  const notShownCounts: Record<string, number> = {};
  const choiceIds = new Set(element.choices.map((choice) => choice.id));

  return {
    add: (response) => {
      const languageCode = getLanguageCode(survey.languages, response.language);
      let hasValidAnswer = false;

      for (const value of getPickedValues(response.data[element.id], isMulti)) {
        if (!value) continue;
        // The option a pick names, else the "other" text (P51); an Other option's own text is Other too.
        const option = findByLocalizedLabel(element.choices, value, languageCode);
        const optionId = option && option.id !== "other" ? option.id : "other";
        if (wasOptionNotShown(response, "options", element.id, optionId)) continue;

        totalSelectionCount++;
        hasValidAnswer = true;
        if (optionId !== "other") countOne(countById, optionId);
        else if (otherOption) {
          otherValues.add(() => ({
            value,
            contact: response.contact,
            contactAttributes: response.contactAttributes,
          }));
        } else unmappedCount++;
      }

      if (hasValidAnswer) {
        totalResponseCount++;
        // ENG-6937: each option's base is who answered less who wasn't shown it.
        addOptionsNotShown(notShownCounts, choiceIds, response, "options", element.id);
      }
    },
    finish: () => {
      const values: TSurveyElementSummaryMultipleChoice["choices"] = [];

      regularChoices.forEach((choice) => {
        const count = countById.get(choice.id) ?? 0;
        values.push({
          value: getLocalizedValue(choice.label, "default"),
          count,
          ...getOptionBase(count, totalResponseCount, notShownCounts[choice.id], choice),
        });
      });

      if (otherOption) {
        values.push({
          value: getLocalizedValue(otherOption.label, "default") || "Other",
          count: otherValues.count,
          ...getOptionBase(otherValues.count, totalResponseCount, notShownCounts.other, otherOption),
          others: otherValues.samples,
        });
      }

      // Add "none" option at the end if it exists
      const noneLabel = noneOption ? getLocalizedValue(noneOption.label, "default") : null;
      if (noneOption && noneLabel) {
        const noneCount = countById.get("none") ?? 0;
        values.push({
          value: noneLabel,
          count: noneCount,
          ...getOptionBase(noneCount, totalResponseCount, notShownCounts.none, noneOption),
        });
      }

      return {
        type: element.type,
        element,
        responseCount: totalResponseCount,
        selectionCount: totalSelectionCount,
        ...(unmappedCount > 0 ? { unmappedCount } : {}),
        choices: values,
      };
    },
  };
};

const createPictureSelectionAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.PictureSelection }>
): TElementSummaryAccumulator => {
  const choiceCountMap: Record<string, number> = {};
  element.choices.forEach((choice) => {
    choiceCountMap[choice.id] = 0;
  });
  let totalResponseCount = 0;
  let totalSelectionCount = 0;
  const notShownCounts: Record<string, number> = {};
  const choiceIds = new Set(element.choices.map((choice) => choice.id));

  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (Array.isArray(answer)) {
        totalResponseCount++;
        addOptionsNotShown(notShownCounts, choiceIds, response, "options", element.id);
        answer.forEach((value) => {
          if (wasOptionNotShown(response, "options", element.id, value)) return;
          totalSelectionCount++;
          // A pick of a choice since deleted still counts as a selection, but gets no bucket.
          if (choiceIds.has(value)) choiceCountMap[value]++;
        });
      }
    },
    finish: () => ({
      type: element.type,
      element,
      responseCount: totalResponseCount,
      selectionCount: totalSelectionCount,
      choices: element.choices.map((choice) => ({
        id: choice.id,
        imageUrl: choice.imageUrl,
        count: choiceCountMap[choice.id],
        ...getOptionBase(choiceCountMap[choice.id], totalResponseCount, notShownCounts[choice.id], choice),
      })),
    }),
  };
};

/** A Rating or CES element: the average, the count of each scale value and the dismissals. */
const createNumericScaleAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Rating | TSurveyElementTypeEnum.CES }>
): TElementSummaryAccumulator => {
  const counter = createNumericScaleCounter(element.id, element.range);
  return {
    add: counter.add,
    finish: () => {
      const stats = counter.result();
      const metrics = {
        average: stats.average,
        responseCount: stats.totalResponseCount,
        choices: stats.choices,
        dismissed: { count: stats.dismissed },
      };

      // Narrowed per type, so the compiler checks each `type` and `element` pair against its own summary.
      if (element.type === TSurveyElementTypeEnum.CES) {
        return { type: element.type, element, ...metrics };
      }
      return { type: element.type, element, ...metrics };
    },
  };
};

const createNPSAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.NPS }>
): TElementSummaryAccumulator => {
  const data = {
    promoters: 0,
    passives: 0,
    detractors: 0,
    dismissed: 0,
    total: 0,
  };

  // Track individual score counts (0-10)
  const scoreCountMap: Record<number, number> = {};
  for (let i = 0; i <= 10; i++) {
    scoreCountMap[i] = 0;
  }

  const percentageOf = (count: number) =>
    data.total > 0 ? convertFloatTo2Decimal((count / data.total) * 100) : 0;

  return {
    add: (response) => {
      const value = response.data[element.id];
      if (typeof value === "number") {
        data.total++;
        // A score outside 0..10 still counts in the total and its group, as before, but gets no bucket.
        if (Object.hasOwn(scoreCountMap, value)) scoreCountMap[value]++;
        if (value >= 9) {
          data.promoters++;
        } else if (value >= 7) {
          data.passives++;
        } else {
          data.detractors++;
        }
      } else if (response.ttc && response.ttc[element.id] > 0) {
        data.total++;
        data.dismissed++;
      }
    },
    finish: () => ({
      type: element.type,
      element,
      responseCount: data.total,
      total: data.total,
      score:
        data.total > 0 ? convertFloatTo2Decimal(((data.promoters - data.detractors) / data.total) * 100) : 0,
      promoters: { count: data.promoters, percentage: percentageOf(data.promoters) },
      passives: { count: data.passives, percentage: percentageOf(data.passives) },
      detractors: { count: data.detractors, percentage: percentageOf(data.detractors) },
      dismissed: { count: data.dismissed, percentage: percentageOf(data.dismissed) },
      // Build choices array with individual score breakdown
      choices: Object.entries(scoreCountMap).map(([rating, count]) => ({
        rating: Number.parseInt(rating),
        count,
        percentage: percentageOf(count),
      })),
    }),
  };
};

const createCSATAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.CSAT }>
): TElementSummaryAccumulator => {
  const counter = createNumericScaleCounter(element.id, element.range);
  return {
    add: counter.add,
    finish: () => {
      const stats = counter.result();

      // CSAT: top 2 ratings out of 5 are "satisfied"
      const satisfiedCount = (stats.choiceCountMap[4] || 0) + (stats.choiceCountMap[5] || 0);
      const satisfiedPercentage =
        stats.totalResponseCount > 0
          ? convertFloatTo2Decimal((satisfiedCount / stats.totalResponseCount) * 100)
          : 0;

      return {
        type: element.type,
        element,
        average: stats.average,
        responseCount: stats.totalResponseCount,
        choices: stats.choices,
        dismissed: { count: stats.dismissed },
        csat: { satisfiedCount, satisfiedPercentage },
      };
    },
  };
};

const createCTAAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.CTA }>,
  elements: TSurveyElement[]
): TElementSummaryAccumulator => {
  const data = {
    clicked: 0,
    dismissed: 0,
  };

  return {
    add: (response) => {
      const value = response.data[element.id];
      if (value === "clicked") {
        data.clicked++;
      } else if (value === "dismissed") {
        data.dismissed++;
      }
    },
    finish: (dropOff) => {
      // Only calculate summary for CTA elements with external buttons (CTR tracking is only meaningful for external links)
      if (!element.buttonExternal) {
        return undefined;
      }

      const totalResponses = data.clicked + data.dismissed;
      const idx = elements.findIndex((q) => q.id === element.id);
      const impressions = dropOff[idx].impressions;

      return {
        type: element.type,
        element,
        impressionCount: impressions,
        clickCount: data.clicked,
        skipCount: data.dismissed,
        responseCount: totalResponses,
        ctr: {
          count: data.clicked,
          percentage: impressions > 0 ? convertFloatTo2Decimal((data.clicked / impressions) * 100) : 0,
        },
      };
    },
  };
};

const createConsentAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Consent }>
): TElementSummaryAccumulator => {
  const data = {
    accepted: 0,
    dismissed: 0,
  };

  return {
    add: (response) => {
      const value = response.data[element.id];
      if (value === "accepted") {
        data.accepted++;
      } else if (response.ttc && response.ttc[element.id] > 0) {
        data.dismissed++;
      }
    },
    finish: () => {
      const totalResponses = data.accepted + data.dismissed;

      return {
        type: element.type,
        element,
        responseCount: totalResponses,
        accepted: {
          count: data.accepted,
          percentage: totalResponses > 0 ? convertFloatTo2Decimal((data.accepted / totalResponses) * 100) : 0,
        },
        dismissed: {
          count: data.dismissed,
          percentage:
            totalResponses > 0 ? convertFloatTo2Decimal((data.dismissed / totalResponses) * 100) : 0,
        },
      };
    },
  };
};

const createDateAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Date }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryDate["samples"][number]>();
  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (answer && typeof answer === "string") {
        values.add(() => ({
          id: response.id,
          updatedAt: response.updatedAt,
          value: answer,
          contact: response.contact,
          contactAttributes: response.contactAttributes,
        }));
      }
    },
    finish: () => ({
      type: element.type,
      element,
      responseCount: values.count,
      samples: values.samples,
    }),
  };
};

const createFileUploadAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.FileUpload }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryFileUpload["files"][number]>();
  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (Array.isArray(answer)) {
        values.add(() => ({
          id: response.id,
          updatedAt: response.updatedAt,
          value: answer,
          contact: response.contact,
          contactAttributes: response.contactAttributes,
        }));
      }
    },
    finish: () => ({
      type: element.type,
      element,
      responseCount: values.count,
      files: values.samples,
    }),
  };
};

const createSignatureAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Signature }>
): TElementSummaryAccumulator => {
  const signatures = createSignatureSummaryAccumulator(element.id);
  return {
    add: signatures.add,
    finish: () => ({
      type: element.type,
      element,
      ...signatures.finish(),
    }),
  };
};

const createCalAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Cal }>
): TElementSummaryAccumulator => {
  const data = {
    booked: 0,
    skipped: 0,
  };

  return {
    add: (response) => {
      const value = response.data[element.id];
      if (value === "booked") {
        data.booked++;
      } else if (response.ttc && response.ttc[element.id] > 0) {
        data.skipped++;
      }
    },
    finish: () => {
      const totalResponses = data.booked + data.skipped;

      return {
        type: element.type,
        element,
        responseCount: totalResponses,
        booked: {
          count: data.booked,
          percentage: totalResponses > 0 ? convertFloatTo2Decimal((data.booked / totalResponses) * 100) : 0,
        },
        skipped: {
          count: data.skipped,
          percentage: totalResponses > 0 ? convertFloatTo2Decimal((data.skipped / totalResponses) * 100) : 0,
        },
      };
    },
  };
};

/** Whether a stored matrix cell holds a pick. */
const isFilledCell = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

/** A cell by row and column position: the schema lets two rows, or two columns, share an id. */
const matrixCellKey = (rowIndex: number, columnIndex: number): string => `${rowIndex}:${columnIndex}`;

/**
 * Counts one matrix answer's cells into `counts` by row and column position, reading rows and columns by
 * their texts in any language and their earlier texts (ADR 0069). Returns how many filled cells match
 * no row or no column.
 */
const countMatrixCells = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Matrix }>,
  response: TSurveySummaryResponse,
  cells: Record<string, unknown>,
  languageCode: string,
  counts: Map<string, number>
): number => {
  let unmapped = 0;
  const rowKeys = matrixRowKeysOf(element.rows, cells, languageCode);
  const claimed = new Set(rowKeys.values());
  for (const [rowIndex, row] of element.rows.entries()) {
    const key = rowKeys.get(row);
    if (key === undefined) continue;
    const value = cells[key];
    const column =
      typeof value === "string" ? findByLocalizedLabel(element.columns, value, languageCode) : undefined;
    if (
      wasOptionNotShown(response, "rows", element.id, row.id) ||
      wasOptionNotShown(response, "columns", element.id, column?.id)
    ) {
      continue;
    }
    if (column) countOne(counts, matrixCellKey(rowIndex, element.columns.indexOf(column)));
    else if (isFilledCell(value)) unmapped++;
  }
  for (const [key, value] of Object.entries(cells)) {
    if (!claimed.has(key) && isFilledCell(value)) unmapped++;
  }
  return unmapped;
};

const createMatrixAccumulator = (
  survey: TSurvey,
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Matrix }>
): TElementSummaryAccumulator => {
  const counts = new Map<string, number>();
  let totalResponseCount = 0;
  let unmappedCount = 0;
  const rowsNotShown: Record<string, number> = {};
  const rowIds = new Set(element.rows.map((row) => row.id));

  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (!answer) return;
      totalResponseCount++;
      // ENG-6937: a row shown to fewer than everyone who answered says so.
      addOptionsNotShown(rowsNotShown, rowIds, response, "rows", element.id);
      if (typeof answer !== "object" || Array.isArray(answer)) return;
      const languageCode = getLanguageCode(survey.languages, response.language);
      unmappedCount += countMatrixCells(element, response, answer, languageCode, counts);
    },
    finish: () => {
      const matrixSummary = element.rows.map((row, rowIndex) => {
        const rowCounts = element.columns.map(
          (_column, columnIndex) => counts.get(matrixCellKey(rowIndex, columnIndex)) ?? 0
        );
        const totalResponsesForRow = rowCounts.reduce((sum, count) => sum + count, 0);

        const columnPercentages = element.columns.map((column, columnIdx) => ({
          column: getLocalizedValue(column.label, "default"),
          percentage:
            totalResponsesForRow > 0
              ? Number(((rowCounts[columnIdx] / totalResponsesForRow) * 100).toFixed(2))
              : 0,
        }));

        const notShownCount = rowsNotShown[row.id];
        return {
          rowLabel: getLocalizedValue(row.label, "default"),
          columnPercentages,
          totalResponsesForRow,
          ...(notShownCount ? { shownCount: totalResponseCount - notShownCount } : {}),
          ...(row.hidden ? { hidden: true as const } : {}),
        };
      });

      return {
        type: element.type,
        element,
        responseCount: totalResponseCount,
        ...(unmappedCount > 0 ? { unmappedCount } : {}),
        data: matrixSummary,
      };
    },
  };
};

const createAddressAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Address }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryAddress["samples"][number]>();
  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (Array.isArray(answer) && answer.length > 0) {
        values.add(() => ({
          id: response.id,
          updatedAt: response.updatedAt,
          value: answer,
          contact: response.contact,
          contactAttributes: response.contactAttributes,
        }));
      }
    },
    finish: () => ({
      type: TSurveyElementTypeEnum.Address,
      element,
      responseCount: values.count,
      samples: values.samples,
    }),
  };
};

const createContactInfoAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.ContactInfo }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryContactInfo["samples"][number]>();
  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (Array.isArray(answer) && answer.length > 0) {
        values.add(() => ({
          id: response.id,
          updatedAt: response.updatedAt,
          value: answer,
          contact: response.contact,
          contactAttributes: response.contactAttributes,
        }));
      }
    },
    finish: () => ({
      type: TSurveyElementTypeEnum.ContactInfo,
      element,
      responseCount: values.count,
      samples: values.samples,
    }),
  };
};

const createFormFieldsAccumulator = (
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.FormFields }>
): TElementSummaryAccumulator => {
  const values = createSampleList<TSurveyElementSummaryFormFields["samples"][number]>();
  return {
    add: (response) => {
      const filled = listFormFieldAnswers(element, response.data[element.id]).flatMap(({ field, value }) =>
        value === undefined ? [] : [[field.id, value] as const]
      );
      if (filled.length === 0) return;
      values.add(() => ({
        id: response.id,
        updatedAt: response.updatedAt,
        value: Object.fromEntries(filled),
        contact: response.contact,
        contactAttributes: response.contactAttributes,
      }));
    },
    finish: () => ({
      type: TSurveyElementTypeEnum.FormFields,
      element,
      responseCount: values.count,
      samples: values.samples,
    }),
  };
};

const createRankingAccumulator = (
  survey: TSurvey,
  element: Extract<TSurveyElement, { type: TSurveyElementTypeEnum.Ranking }>
): TElementSummaryAccumulator => {
  const otherOption = element.choices.find((choice) => choice.id === "other");
  const rankingChoices = element.choices.filter((choice) => choice.id !== "other");
  let totalResponseCount = 0;
  const rankSums = new Map<string, number>();
  const countById = new Map<string, number>();
  // A ranked "Other" stores the respondent's text in its slot, so any unmatched entry is it.
  let otherRankSum = 0;
  let otherCount = 0;
  let unmappedCount = 0;
  const otherValues =
    createSampleList<NonNullable<TSurveyElementSummaryRanking["choices"][number]["others"]>[number]>();
  const notShownCounts: Record<string, number> = {};
  const choiceIds = new Set(element.choices.map((choice) => choice.id));

  return {
    add: (response) => {
      const answer = response.data[element.id];
      if (!Array.isArray(answer)) return;
      const languageCode = getLanguageCode(survey.languages, response.language);
      totalResponseCount++;
      // ENG-6937: an option shown to fewer than everyone who ranked says so.
      addOptionsNotShown(notShownCounts, choiceIds, response, "options", element.id);
      answer.forEach((value: unknown, index) => {
        if (typeof value !== "string") return;
        const ranking = index + 1; // Calculate ranking based on index
        const option = findByLocalizedLabel(rankingChoices, value, languageCode);
        if (wasOptionNotShown(response, "options", element.id, option?.id ?? "other")) return;
        if (option) {
          countOne(rankSums, option.id, ranking);
          countOne(countById, option.id);
        } else if (otherOption) {
          otherRankSum += ranking;
          otherCount++;
          if (value.trim() !== "") {
            otherValues.add(() => ({
              value,
              contact: response.contact,
              contactAttributes: response.contactAttributes,
            }));
          }
        } else if (value.trim() !== "") unmappedCount++;
      });
    },
    finish: () => {
      const values: TSurveyElementSummaryRanking["choices"] = [];
      const rankingBase = (choice: (typeof element.choices)[number]) => {
        const notShownCount = notShownCounts[choice.id];
        return {
          ...(notShownCount ? { shownCount: totalResponseCount - notShownCount } : {}),
          ...(choice.hidden ? { hidden: true as const } : {}),
        };
      };

      rankingChoices.forEach((choice) => {
        const count = countById.get(choice.id) ?? 0;
        const avgRanking = count > 0 ? (rankSums.get(choice.id) ?? 0) / count : 0;
        values.push({
          value: getLocalizedValue(choice.label, "default"),
          count,
          avgRanking: convertFloatTo2Decimal(avgRanking),
          ...rankingBase(choice),
        });
      });

      if (otherOption) {
        values.push({
          value: getLocalizedValue(otherOption.label, "default") || "Other",
          count: otherCount,
          avgRanking: convertFloatTo2Decimal(otherCount > 0 ? otherRankSum / otherCount : 0),
          others: otherValues.samples,
          ...rankingBase(otherOption),
        });
      }

      return {
        type: element.type,
        element,
        responseCount: totalResponseCount,
        ...(unmappedCount > 0 ? { unmappedCount } : {}),
        choices: values,
      };
    },
  };
};

/** The accumulator for one element, or undefined for an element type the summary leaves out. */
const createElementAccumulator = (
  survey: TSurvey,
  element: TSurveyElement,
  elements: TSurveyElement[]
): TElementSummaryAccumulator | undefined => {
  switch (element.type) {
    case TSurveyElementTypeEnum.OpenText:
      return createOpenTextAccumulator(element);
    case TSurveyElementTypeEnum.MultipleChoiceSingle:
    case TSurveyElementTypeEnum.MultipleChoiceMulti:
      return createMultipleChoiceAccumulator(survey, element);
    case TSurveyElementTypeEnum.PictureSelection:
      return createPictureSelectionAccumulator(element);
    case TSurveyElementTypeEnum.Rating:
    case TSurveyElementTypeEnum.CES:
      return createNumericScaleAccumulator(element);
    case TSurveyElementTypeEnum.NPS:
      return createNPSAccumulator(element);
    case TSurveyElementTypeEnum.CSAT:
      return createCSATAccumulator(element);
    case TSurveyElementTypeEnum.CTA:
      return createCTAAccumulator(element, elements);
    case TSurveyElementTypeEnum.Consent:
      return createConsentAccumulator(element);
    case TSurveyElementTypeEnum.Date:
      return createDateAccumulator(element);
    case TSurveyElementTypeEnum.FileUpload:
      return createFileUploadAccumulator(element);
    case TSurveyElementTypeEnum.Signature:
      return createSignatureAccumulator(element);
    case TSurveyElementTypeEnum.Cal:
      return createCalAccumulator(element);
    case TSurveyElementTypeEnum.Matrix:
      return createMatrixAccumulator(survey, element);
    case TSurveyElementTypeEnum.Address:
      return createAddressAccumulator(element);
    case TSurveyElementTypeEnum.ContactInfo:
      return createContactInfoAccumulator(element);
    case TSurveyElementTypeEnum.FormFields:
      return createFormFieldsAccumulator(element);
    case TSurveyElementTypeEnum.Ranking:
      return createRankingAccumulator(survey, element);
    default:
      return undefined;
  }
};

/** Every element's summary and each embedded field's samples, folded one response at a time. */
const createElementSummariesAccumulator = (
  survey: TSurvey,
  elements: TSurveyElement[],
  isNotShown: TNotShownLookup = createNotShownLookup(survey)
) => {
  const elementAccumulators = elements.flatMap((element) => {
    const accumulator = createElementAccumulator(survey, element, elements);
    return accumulator ? [{ elementId: element.id, accumulator }] : [];
  });

  // ENG-3233: the card is titled by the field's name and the samples are read by its storage key,
  // which stays on `id` — the two are the same string only for a field nobody renamed.
  const embeddedFields = labelEmbeddedFields(getIngestedEmbeddedFields(survey)).map(({ link, label }) => ({
    link,
    label,
    values: createSampleList<TSurveyElementSummaryHiddenFields["samples"][number]>(),
  }));

  return {
    add: (response: TSurveySummaryResponse) => {
      for (const { elementId, accumulator } of elementAccumulators) {
        // A respondent who was not shown the element is outside its base (ENG-6936): never counted as
        // skipped or dismissed, and never in its percentages.
        if (!isNotShown(response, elementId)) accumulator.add(response);
      }

      for (const { link, values } of embeddedFields) {
        const answer = displayEmbeddedValue(response.data[link.storageKey]);
        if (answer) {
          values.add(() => ({
            updatedAt: response.updatedAt,
            value: answer,
            contact: response.contact,
            contactAttributes: response.contactAttributes,
          }));
        }
      }
    },
    finish: (dropOff: TSurveySummary["dropOff"]): TSurveySummary["summary"] => {
      const summary: TSurveySummary["summary"] = [];
      for (const { accumulator } of elementAccumulators) {
        const elementSummary = accumulator.finish(dropOff);
        if (elementSummary) summary.push(elementSummary);
      }
      for (const { link, label, values } of embeddedFields) {
        summary.push({
          type: "hiddenField",
          id: link.storageKey,
          label,
          responseCount: values.count,
          samples: values.samples,
        });
      }
      return summary;
    },
  };
};

export const getElementSummary = async (
  survey: TSurvey,
  elements: TSurveyElement[],
  allResponses: TSurveySummaryResponse[],
  dropOff: TSurveySummary["dropOff"]
): Promise<TSurveySummary["summary"]> => {
  const summaries = createElementSummariesAccumulator(survey, elements);
  allResponses.forEach((response) => summaries.add(response));
  return summaries.finish(dropOff);
};

export const getSurveySummary = reactCache(
  async (surveyId: string, filterCriteria?: TResponseFilterCriteria): Promise<TSurveySummary> => {
    validateInputs([surveyId, ZId], [filterCriteria, ZResponseFilterCriteria.optional()]);

    try {
      const survey = await getSurvey(surveyId);
      if (!survey) {
        throw new ResourceNotFoundError("Survey", surveyId);
      }

      const elements = getElementsFromBlocks(survey.blocks);

      const batchSize = 5000;
      const hasFilter = Object.keys(filterCriteria ?? {}).some((filterKey) => filterKey !== "createdAt");

      // ENG-3754: each batch is folded into the summary and let go, so memory holds one batch, the
      // counts and the samples, never every response. A filtered summary counts each batch's displays
      // right after reading that batch, before the next fetch: the count is one row per matching
      // response, so the batch counts add up to one query over every id. The fetch and its count are
      // separate reads: a response deleted between them stays in the numerators but loses its
      // display. The old single count after every page had the same gap over a longer window.
      const isNotShown = createNotShownLookup(survey);
      const meta = createMetaAccumulator(survey);
      const dropOff = createDropOffAccumulator(survey, elements, isNotShown);
      const elementSummaries = createElementSummariesAccumulator(survey, elements, isNotShown);
      let filteredDisplayCount = 0;

      // Use cursor-based pagination instead of count + offset to avoid expensive queries
      let cursor: TResponseCursor | undefined = undefined;
      let hasMore = true;

      while (hasMore) {
        const batch = await fetchResponsesForSummary(surveyId, batchSize, filterCriteria, cursor);
        for (const response of batch) {
          const blockTimes = getBlockTimesForResponse(response, survey);
          meta.add(response, blockTimes);
          dropOff.add(response, blockTimes);
          elementSummaries.add(response);
        }
        if (hasFilter && batch.length > 0) {
          filteredDisplayCount += await getDisplayCountBySurveyId(surveyId, {
            createdAt: filterCriteria?.createdAt,
            responseIds: batch.map((response) => response.id),
          });
        }

        const lastResponse = batch.at(-1);
        if (!lastResponse || batch.length < batchSize) {
          hasMore = false;
        } else {
          cursor = { id: lastResponse.id, createdAt: lastResponse.createdAt };
        }
      }

      const [displayCount, quotas] = await Promise.all([
        hasFilter
          ? filteredDisplayCount
          : getDisplayCountBySurveyId(surveyId, { createdAt: filterCriteria?.createdAt }),
        getQuotasSummary(surveyId),
      ]);

      const dropOffSummary = dropOff.finish(displayCount);
      const metaSummary = meta.finish(displayCount, quotas);
      const elementSummary = elementSummaries.finish(dropOffSummary);

      return {
        meta: metaSummary,
        dropOff: dropOffSummary,
        summary: elementSummary,
        quotas,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

// getSurveySummary calls this uncached: React's cache would keep the first batch (keyed by an
// undefined cursor) alive until the request ends.
const fetchResponsesForSummary = async (
  surveyId: string,
  limit: number,
  filterCriteria?: TResponseFilterCriteria,
  cursor?: TResponseCursor
): Promise<TSurveySummaryResponseRow[]> => {
  validateInputs(
    [surveyId, ZId],
    [limit, ZOptionalNumber],
    [filterCriteria, ZResponseFilterCriteria.optional()],
    [cursor, ZResponseCursor.optional()]
  );

  const queryLimit = limit ?? RESPONSES_PER_PAGE;
  const survey = await getSurvey(surveyId);
  if (!survey) return [];
  try {
    const whereClause: Prisma.ResponseWhereInput = {
      surveyId,
      ...buildWhereClause(survey, filterCriteria),
    };

    const [workspaceDirectoryId, responses] = await Promise.all([
      getWorkspaceContactDirectoryId(survey.workspaceId),
      prisma.response.findMany({
        where: whereAfterResponseCursor(whereClause, cursor),
        select: {
          id: true,
          createdAt: true,
          data: true,
          updatedAt: true,
          contact: { select: resultsContactSelection },
          contactAttributes: true,
          language: true,
          ttc: true,
          finished: true,
          notShown: true,
        },
        orderBy: [
          {
            createdAt: "desc",
          },
          {
            id: "desc", // Secondary sort by ID for consistent pagination
          },
        ],
        take: queryLimit,
      }),
    ]);

    const transformedResponses: TSurveySummaryResponseRow[] = responses.map((responsePrisma) => ({
      id: responsePrisma.id,
      createdAt: responsePrisma.createdAt,
      data: (responsePrisma.data ?? {}) as TResponseData,
      updatedAt: responsePrisma.updatedAt,
      contact: toResultsResponseContact(responsePrisma.contact, workspaceDirectoryId),
      contactAttributes: (responsePrisma.contactAttributes ?? {}) as TResponseContactAttributes,
      language: responsePrisma.language,
      ttc: (responsePrisma.ttc ?? {}) as TResponseTtc,
      finished: responsePrisma.finished,
      notShown: responsePrisma.notShown,
    }));

    return transformedResponses;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const getResponsesForSummary = reactCache(fetchResponsesForSummary);

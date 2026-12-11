"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import {
  type TRawWorkflowSurvey,
  type TRecallLabels,
  collectElementLabels,
  getRawSurveyDefaultLanguage,
  rawElementsFromBlocks,
  workflowSurveyQueryOptions,
} from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { type TV3InviteSurvey, isInviteSurveyGone } from "@/modules/ee/workflows/lib/create-invite-panel";

/** No labels: what the Create invite panel reads while its survey is loading or unreadable. Shared so
 * the card's prop identity stays put from render to render, and read-only so no caller writes to it. */
const EMPTY_RECALL_LABELS: ReadonlyMap<string, string> = new Map();

/** What the Create invite panel reads of a fetched survey. */
export const selectInviteSurvey = (
  data: TRawWorkflowSurvey
): { survey: TV3InviteSurvey; questionLabels: TRecallLabels } => ({
  survey: {
    id: typeof data.id === "string" ? data.id : "",
    type: data.type ?? "",
    archivedAt: data.archivedAt ?? null,
    visibility: data.visibility === "restricted" || data.visibility === "workspace" ? data.visibility : null,
    embeddedFields: data.embeddedFields ?? [],
    questionIds: rawElementsFromBlocks(data.blocks).flatMap((element) => {
      const id = (element as { id?: unknown } | null)?.id;
      return typeof id === "string" && id ? [id] : [];
    }),
  },
  // Kept a `Map` so the card's lookup by question id cannot read an Object prototype member.
  questionLabels: collectElementLabels(data.blocks, getRawSurveyDefaultLanguage(data)),
});

/**
 * The survey a Create invite step makes its invite for (`GET /api/v3/surveys/{id}`, the cache entry the
 * trigger's hooks share): its type, whether it is archived, its Embedded Data fields and its questions
 * with their headlines. `survey` is null while loading or when it can't be read.
 */
export const useCreateInviteSurvey = (surveyId: string) => {
  const query = useQuery({
    ...workflowSurveyQueryOptions(surveyId),
    enabled: surveyId !== "",
    select: selectInviteSurvey,
  });
  return {
    survey: query.data?.survey ?? null,
    // One shared empty Map: a fresh one per render would give the card a new prop identity each time.
    questionLabels: query.data?.questionLabels ?? EMPTY_RECALL_LABELS,
    isLoading: query.isLoading,
    /** The survey was deleted or can't be seen ({@link isInviteSurveyGone}), so the step can't run. */
    isGone: isInviteSurveyGone(query.error),
  };
};

/**
 * The surveys of every Create invite step of a definition, from the same cache entries the panel reads,
 * keyed by survey ID. A survey that is gone ({@link isInviteSurveyGone}) maps to `null`; one that is
 * loading or failed for another reason is missing from the map.
 */
export const useCreateInviteSurveys = (
  surveyIds: readonly string[]
): ReadonlyMap<string, TV3InviteSurvey | null> => {
  const ids = [...new Set(surveyIds)].filter((surveyId) => surveyId !== "");
  return useQueries({
    queries: ids.map((surveyId) => ({ ...workflowSurveyQueryOptions(surveyId), select: selectInviteSurvey })),
    combine: (results) =>
      new Map(
        results.flatMap((result, index): [string, TV3InviteSurvey | null][] => {
          if (result.data) return [[ids[index], result.data.survey]];
          return isInviteSurveyGone(result.error) ? [[ids[index], null]] : [];
        })
      ),
  });
};

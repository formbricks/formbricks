"use client";

import { useQuery } from "@tanstack/react-query";
import {
  type TRawWorkflowSurvey,
  collectElementLabels,
  getRawSurveyDefaultLanguage,
  rawElementsFromBlocks,
  workflowSurveyQueryOptions,
} from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import type { TV3InviteSurvey } from "@/modules/ee/workflows/lib/create-invite-panel";

/** What the Create invite panel reads of a fetched survey. */
const selectInviteSurvey = (
  data: TRawWorkflowSurvey
): { survey: TV3InviteSurvey; questionLabels: Record<string, string> } => ({
  survey: {
    id: typeof data.id === "string" ? data.id : "",
    type: data.type ?? "",
    archivedAt: data.archivedAt ?? null,
    embeddedFields: data.embeddedFields ?? [],
    questionIds: rawElementsFromBlocks(data.blocks).flatMap((element) => {
      const id = (element as { id?: unknown } | null)?.id;
      return typeof id === "string" && id ? [id] : [];
    }),
  },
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
    questionLabels: query.data?.questionLabels ?? {},
    isLoading: query.isLoading,
  };
};

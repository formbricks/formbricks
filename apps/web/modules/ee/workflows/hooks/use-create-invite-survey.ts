"use client";

import { useQuery } from "@tanstack/react-query";
import { parseV3ApiError } from "@/modules/api/lib/v3-client";
import {
  collectElementLabels,
  rawElementsFromBlocks,
} from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import type { TV3InviteSurvey } from "@/modules/ee/workflows/lib/create-invite-panel";

interface RawSurveyBody {
  id: string;
  type: string;
  archivedAt?: string | null;
  defaultLanguage?: unknown;
  embeddedFields?: TV3InviteSurvey["embeddedFields"];
  blocks?: unknown;
}

/**
 * The survey a Create invite step makes its invite for (`GET /api/v3/surveys/{id}`): its type, whether
 * it is archived, its Embedded Data fields and its questions with their headlines. `survey` is null while
 * loading or when it can't be read.
 */
export const useCreateInviteSurvey = (surveyId: string) => {
  const query = useQuery({
    queryKey: ["workflow-create-invite", "survey", surveyId],
    enabled: surveyId !== "",
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/v3/surveys/${surveyId}`, { signal, cache: "no-store" });
      if (!response.ok) throw await parseV3ApiError(response);
      const { data } = (await response.json()) as { data: RawSurveyBody };
      const defaultLanguage =
        typeof data.defaultLanguage === "string" && data.defaultLanguage ? data.defaultLanguage : "default";
      const questionLabels = collectElementLabels(data.blocks, defaultLanguage);
      const survey: TV3InviteSurvey = {
        id: data.id,
        type: data.type,
        archivedAt: data.archivedAt ?? null,
        embeddedFields: data.embeddedFields ?? [],
        questionIds: rawElementsFromBlocks(data.blocks).flatMap((element) => {
          const id = (element as { id?: unknown } | null)?.id;
          return typeof id === "string" && id ? [id] : [];
        }),
      };
      return { survey, questionLabels };
    },
  });
  return {
    survey: query.data?.survey ?? null,
    questionLabels: query.data?.questionLabels ?? {},
    isLoading: query.isLoading,
  };
};

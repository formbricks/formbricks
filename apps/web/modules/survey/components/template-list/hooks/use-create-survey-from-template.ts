"use client";

import { useMutation } from "@tanstack/react-query";
import { createSurveyFromTemplate } from "@/modules/survey/components/template-list/lib/v3-template-client";

/** Creates a survey from a template, for callers that open its editor next. */
export const useCreateSurveyFromTemplate = () => {
  const { mutateAsync, isPending, isSuccess } = useMutation({
    mutationFn: createSurveyFromTemplate,
  });
  // Still busy after the create: the editor takes a moment to load as a new page.
  return { createSurvey: mutateAsync, isCreating: isPending || isSuccess };
};

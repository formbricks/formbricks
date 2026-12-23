"use client";

import { useIsMutating, useMutation } from "@tanstack/react-query";
import { createSurveyFromTemplate } from "@/modules/survey/components/template-list/lib/v3-template-client";

const mutationKey = ["surveys", "create-from-template"] as const;

/** Creates a survey from a template, for callers that open its editor next. */
export const useCreateSurveyFromTemplate = () => {
  const { mutateAsync, isPending, isSuccess } = useMutation({
    mutationKey,
    mutationFn: createSurveyFromTemplate,
  });
  // Still busy after the create: the editor takes a moment to load as a new page.
  return { createSurvey: mutateAsync, isCreating: isPending || isSuccess };
};

/**
 * Whether any part of the page is creating a survey from a template. What opens Create with AI or Import
 * survey is disabled meanwhile: an unsaved draft there would ask before the editor's page load, and staying
 * would leave the control that started the create busy for good.
 */
export const useIsCreatingSurveyFromTemplate = (): boolean => useIsMutating({ mutationKey }) > 0;

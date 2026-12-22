"use client";

import { TSurvey, TSurveyElementSummaryFormFields } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { listFormAnswerLines } from "@/lib/response/form-fields";
import { ArrayResponse } from "@/modules/ui/components/array-response";
import { MultiFieldSummary } from "./MultiFieldSummary";

interface FormFieldsSummaryProps {
  readonly elementSummary: TSurveyElementSummaryFormFields;
  readonly survey: TSurvey;
  readonly locale: TUserLocale;
}

/** Contact Info's list, with each value behind its field label. */
export const FormFieldsSummary = (props: FormFieldsSummaryProps) => (
  <MultiFieldSummary
    {...props}
    renderAnswer={(value) => (
      <ArrayResponse value={listFormAnswerLines(props.elementSummary.element, value)} />
    )}
  />
);

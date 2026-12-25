"use client";

import { listFormFieldAnswers } from "@formbricks/types/surveys/form-fields";
import { TSurvey, TSurveyElementSummaryFormFields } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { getFormFieldLabel } from "@/lib/response/form-fields";
import { MultiFieldSummary } from "./MultiFieldSummary";

interface FormFieldsSummaryProps {
  readonly elementSummary: TSurveyElementSummaryFormFields;
  readonly survey: TSurvey;
  readonly locale: TUserLocale;
}

/** Contact Info's list, with the field labels in one column and the values lined up in the next. */
export const FormFieldsSummary = (props: FormFieldsSummaryProps) => (
  <MultiFieldSummary
    {...props}
    renderAnswer={(answer) => (
      // Fixed shares rather than the label's own width, so the values line up from one response to the next.
      <dl className="my-1 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-baseline gap-x-4 gap-y-1 font-normal">
        {listFormFieldAnswers(props.elementSummary.element, answer).map(({ field, value }) =>
          value === undefined ? null : (
            <div key={field.id} className="contents">
              <dt className="text-sm wrap-break-word text-slate-500" dir="auto">
                {getFormFieldLabel(field)}
              </dt>
              <dd className="wrap-break-word whitespace-pre-line text-slate-700" dir="auto">
                {value}
              </dd>
            </div>
          )
        )}
      </dl>
    )}
  />
);

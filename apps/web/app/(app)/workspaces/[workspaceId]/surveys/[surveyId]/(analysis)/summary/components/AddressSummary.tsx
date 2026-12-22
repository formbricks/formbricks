"use client";

import { TSurvey, TSurveyElementSummaryAddress } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { ArrayResponse } from "@/modules/ui/components/array-response";
import { MultiFieldSummary } from "./MultiFieldSummary";

interface AddressSummaryProps {
  readonly elementSummary: TSurveyElementSummaryAddress;
  readonly survey: TSurvey;
  readonly locale: TUserLocale;
}

export const AddressSummary = (props: AddressSummaryProps) => (
  <MultiFieldSummary {...props} renderAnswer={(value) => <ArrayResponse value={value} />} />
);

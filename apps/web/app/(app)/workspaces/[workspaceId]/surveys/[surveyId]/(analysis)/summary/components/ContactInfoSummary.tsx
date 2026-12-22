"use client";

import { TSurvey, TSurveyElementSummaryContactInfo } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { ArrayResponse } from "@/modules/ui/components/array-response";
import { MultiFieldSummary } from "./MultiFieldSummary";

interface ContactInfoSummaryProps {
  readonly elementSummary: TSurveyElementSummaryContactInfo;
  readonly survey: TSurvey;
  readonly locale: TUserLocale;
}

export const ContactInfoSummary = (props: ContactInfoSummaryProps) => (
  <MultiFieldSummary {...props} renderAnswer={(value) => <ArrayResponse value={value} />} />
);

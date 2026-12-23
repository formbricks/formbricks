import type { TSurveyType } from "@formbricks/types/surveys/types";
import { sendV3Write } from "@/modules/api/lib/v3-client";

type TV3SurveyCreateResponse = {
  data: {
    id: string;
  };
};

export type TV3TemplateSource = "catalog" | "custom" | "xm";

export type TCreateSurveyFromTemplateInput = {
  workspaceId: string;
  templateId: string;
  source: TV3TemplateSource;
  surveyType: TSurveyType;
  /** The survey's default language — see `resolveDefaultSurveyLanguage`. Not the creator's UI locale. */
  defaultLanguage: string;
};

export async function createSurveyFromTemplate({
  workspaceId,
  templateId,
  source,
  surveyType,
  defaultLanguage,
}: TCreateSurveyFromTemplateInput): Promise<TV3SurveyCreateResponse["data"]> {
  const body = await sendV3Write<TV3SurveyCreateResponse>("/api/v3/surveys/templates", "POST", {
    workspaceId,
    templateId,
    source,
    surveyType,
    defaultLanguage,
  });
  return body.data;
}

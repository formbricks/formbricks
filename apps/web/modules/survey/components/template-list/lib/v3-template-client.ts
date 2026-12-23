import type { TSurveyType } from "@formbricks/types/surveys/types";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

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
  return sendApiRequest<TV3SurveyCreateResponse["data"]>("/api/v3/surveys/templates", {
    method: "POST",
    body: { workspaceId, templateId, source, surveyType, defaultLanguage },
    timeoutMs: null,
  });
}

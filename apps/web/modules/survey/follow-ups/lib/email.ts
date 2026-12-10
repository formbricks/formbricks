import { TResponse } from "@formbricks/types/responses";
import { TSurveyFollowUp } from "@formbricks/types/surveys/follow-up";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import type { TSurveyEmailLook } from "@/modules/brand-kits/lib/survey-email-style";
import { sendEmail } from "@/modules/email";
import type { TEmailRateLimitContext } from "@/modules/email/lib/email-rate-limits";
import { buildSurveyResponseEmailHtml } from "@/modules/email/lib/survey-response-email";

export const sendFollowUpEmail = async ({
  followUp,
  to,
  replyTo,
  survey,
  response,
  attachResponseData = false,
  includeVariables = false,
  includeHiddenFields = false,
  look,
  locale,
  rateLimit,
}: {
  followUp: TSurveyFollowUp;
  to: string;
  replyTo: string[];
  attachResponseData: boolean;
  includeVariables?: boolean;
  includeHiddenFields?: boolean;
  survey: TSurvey;
  response: TResponse;
  /** How the survey's respondent emails look (`getSurveyEmailStyle`): its kit's style, or Formbricks' look. */
  look: TSurveyEmailLook;
  locale?: TUserLocale;
  rateLimit: TEmailRateLimitContext;
}): Promise<void> => {
  const {
    action: {
      properties: { subject, body },
    },
  } = followUp;

  const emailHtmlBody = await buildSurveyResponseEmailHtml({
    body,
    survey,
    response,
    attachResponseData,
    includeVariables,
    includeHiddenFields,
    ...look,
    locale,
  });

  await sendEmail({
    emailType: "survey_follow_up",
    auditContext: {
      trigger: "response",
      surveyId: survey.id,
      responseId: response.id,
      followUpId: followUp.id,
      organizationId: rateLimit.organizationId,
    },
    to,
    replyTo: replyTo.join(", "),
    subject,
    html: emailHtmlBody,
    rateLimit,
  });
};

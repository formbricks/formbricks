import { z } from "zod";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { logger } from "@formbricks/logger";
import { Result, err } from "@formbricks/types/error-handlers";
import { TResponse } from "@formbricks/types/responses";
import { TSurveyFollowUp } from "@formbricks/types/surveys/follow-up";
import { getAnswerByFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { normalizeEmailForComparison } from "@/lib/utils/email";
import { loggableError } from "@/lib/utils/loggable-error";
import { getSurveyEmailStyle } from "@/modules/brand-kits/lib/survey-email-style";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getOrganizationMemberEmails, resolveEmailActorUserId } from "@/modules/email/lib/email-actor";
import type { TSurveyResponseEmailSurvey } from "@/modules/email/lib/survey-response-email";
import { sendFollowUpEmail } from "@/modules/survey/follow-ups/lib/email";
import { getSurveyFollowUpsPermission } from "@/modules/survey/follow-ups/lib/utils";
import { FollowUpResult, FollowUpSendError } from "@/modules/survey/follow-ups/types/follow-up";

const evaluateFollowUp = async (
  followUp: TSurveyFollowUp,
  survey: TFollowUpSurvey,
  response: TResponse,
  emailStyle: TResolvedEmailStyle,
  rateLimit: { organizationId: string; actorUserId: string | null },
  organizationMemberEmails: ReadonlySet<string>,
  locale?: TUserLocale
): Promise<FollowUpResult> => {
  try {
    const { properties } = followUp.action;
    const { to, replyTo } = properties;
    const toValueFromResponse = response.data[to] ?? getAnswerByFormFieldPath(response.data, to);

    // Check if 'to' is a direct email address (team member or user email)
    const parsedEmailTo = z.email().safeParse(to);
    if (parsedEmailTo.success) {
      // 'to' is a valid email address, send email directly
      await sendFollowUpEmail({
        followUp,
        to: parsedEmailTo.data,
        replyTo,
        survey,
        response,
        attachResponseData: properties.attachResponseData,
        includeVariables: properties.includeVariables,
        includeHiddenFields: properties.includeHiddenFields,
        emailStyle,
        locale,
        // The author can type any address, so only a member's counts as the organization's own mail.
        rateLimit: {
          ...rateLimit,
          externalRecipient: !organizationMemberEmails.has(normalizeEmailForComparison(parsedEmailTo.data)),
        },
      });

      return {
        followUpId: followUp.id,
        status: "success" as const,
      };
    }

    // If not a direct email, check if it's a question ID, a form field path or a hidden field ID
    if (!toValueFromResponse) {
      return {
        followUpId: followUp.id,
        status: "error",
        error: `To value not found in response data for followup: ${followUp.id}`,
      };
    }

    if (typeof toValueFromResponse === "string") {
      // parse this string to check for an email:
      const parsedResult = z.email().safeParse(toValueFromResponse);
      if (parsedResult.success) {
        // send email to this email address
        await sendFollowUpEmail({
          followUp,
          to: parsedResult.data,
          replyTo,
          emailStyle,
          survey,
          response,
          attachResponseData: properties.attachResponseData,
          includeVariables: properties.includeVariables,
          includeHiddenFields: properties.includeHiddenFields,
          locale,
          rateLimit: { ...rateLimit, externalRecipient: true },
        });

        return {
          followUpId: followUp.id,
          status: "success" as const,
        };
      }

      return {
        followUpId: followUp.id,
        status: "error",
        error: `Email address is not valid for followup: ${followUp.id}`,
      };
    } else if (Array.isArray(toValueFromResponse)) {
      const emailAddress = toValueFromResponse[2];
      if (!emailAddress) {
        return {
          followUpId: followUp.id,
          status: "error",
          error: `Email address not found in response data for followup: ${followUp.id}`,
        };
      }

      const parsedResult = z.email().safeParse(emailAddress);
      if (parsedResult.data) {
        await sendFollowUpEmail({
          followUp,
          to: parsedResult.data,
          replyTo,
          emailStyle,
          survey,
          response,
          attachResponseData: properties.attachResponseData,
          includeVariables: properties.includeVariables,
          includeHiddenFields: properties.includeHiddenFields,
          locale,
          rateLimit: { ...rateLimit, externalRecipient: true },
        });

        return {
          followUpId: followUp.id,
          status: "success" as const,
        };
      }

      return {
        followUpId: followUp.id,
        status: "error",
        error: `Email address is not valid for followup: ${followUp.id}`,
      };
    }

    return {
      followUpId: followUp.id,
      status: "error",
      error: "Something went wrong",
    };
  } catch (error) {
    return {
      followUpId: followUp.id,
      status: "error",
      error: error instanceof Error ? error.message : "Something went wrong",
    };
  }
};

/**
 * What follow-ups read from a survey: its id, owner and follow-ups, plus what the email body resolves
 * through. The response pipeline's narrow survey select satisfies it, so the job's survey is reused.
 */
export type TFollowUpSurvey = TSurveyResponseEmailSurvey & Pick<TSurvey, "id" | "ownerId" | "followUps">;

/**
 * Sends follow-up emails for a survey response. The response pipeline is the only caller and has already
 * loaded the response, the survey and the organization, so they are passed in rather than read again
 * (ENG-7960).
 */
export const sendFollowUpsForResponse = async ({
  response,
  survey,
  organizationId,
  locale,
}: {
  response: TResponse;
  survey: TFollowUpSurvey;
  organizationId: string;
  locale?: TUserLocale;
}): Promise<
  Result<FollowUpResult[], { code: FollowUpSendError; message: string; meta?: Record<string, string> }>
> => {
  const responseId = response.id;
  const surveyId = survey.id;
  try {
    // The job's response and survey are loaded separately; a mismatch would mail one survey's answers
    // through another survey's follow-ups.
    if (response.surveyId !== surveyId) {
      return err({
        code: FollowUpSendError.RESPONSE_SURVEY_MISMATCH,
        message: "Response does not belong to the survey",
        meta: { responseId, surveyId },
      });
    }

    // Check if follow-ups are allowed for this organization
    const surveyFollowUpsPermission = await getSurveyFollowUpsPermission(organizationId);
    if (!surveyFollowUpsPermission) {
      return err({
        code: FollowUpSendError.FOLLOW_UP_NOT_ALLOWED,
        message: "Survey follow-ups are not allowed for this organization",
        meta: { responseId, surveyId, organizationId },
      });
    }

    // Check rate limit
    try {
      await applyRateLimit(rateLimitConfigs.actions.surveyFollowUp, organizationId);
    } catch {
      return err({
        code: FollowUpSendError.RATE_LIMIT_EXCEEDED,
        message: "Too many follow‐up requests; please wait a bit and try again.",
      });
    }

    // If no follow-ups configured, return empty array
    if (!survey.followUps?.length) {
      return {
        ok: true,
        data: [],
      };
    }

    // The only addresses this run classifies are the literal ones each follow-up names, and the actor is only
    // looked up for a survey without an owner; the two reads are independent, so they run together.
    const [organizationMemberEmails, actorUserId, emailStyle] = await Promise.all([
      getOrganizationMemberEmails(
        organizationId,
        survey.followUps.flatMap((followUp) => {
          const parsedTo = z.email().safeParse(followUp.action.properties.to);
          return parsedTo.success ? [parsedTo.data] : [];
        })
      ),
      // The respondent is anonymous, so the survey's organization and owner carry the email limits. The owner,
      // not `createdBy`, which an API caller can set to anyone.
      resolveEmailActorUserId(survey.ownerId, organizationId),
      // Follow-ups are respondent emails: they wear the survey's kit email style, read once per response.
      getSurveyEmailStyle(survey.id, organizationId),
    ]);

    const rateLimit = {
      organizationId,
      actorUserId,
    };

    // Process each follow-up
    const followUpPromises = survey.followUps.map(async (followUp): Promise<FollowUpResult> => {
      const { trigger } = followUp;

      // Check if we should skip this follow-up based on ending IDs
      if (trigger.properties) {
        const { endingIds } = trigger.properties;
        const { endingId } = response;

        if (!endingId || !endingIds.includes(endingId)) {
          return {
            followUpId: followUp.id,
            status: "skipped",
          };
        }
      }

      return evaluateFollowUp(
        followUp,
        survey,
        response,
        emailStyle,
        rateLimit,
        organizationMemberEmails,
        locale
      );
    });

    const followUpResults = await Promise.all(followUpPromises);

    // The returned error can contain a mail provider message, including the recipient.
    const errors = followUpResults
      .filter((result): result is FollowUpResult & { status: "error" } => result.status === "error")
      .map((result) => `FollowUp ${result.followUpId} failed`);

    if (errors.length > 0) {
      logger.error(
        {
          errors,
          meta: {
            responseId,
            surveyId,
            organizationId,
          },
        },
        "Follow-up processing errors"
      );
    }

    return {
      ok: true,
      data: followUpResults,
    };
  } catch (error) {
    logger.error(
      {
        err: loggableError(error),
        meta: { responseId },
      },
      "Unexpected error while sending follow-ups"
    );

    return err({
      code: FollowUpSendError.UNEXPECTED_ERROR,
      message: "An unexpected error occurred while sending follow-ups",
      meta: { responseId },
    });
  }
};

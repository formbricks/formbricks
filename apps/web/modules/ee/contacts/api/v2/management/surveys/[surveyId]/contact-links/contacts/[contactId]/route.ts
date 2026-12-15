import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { SURVEY_ACTION_FOR_METHOD, canApiKeyReachSurveyResource } from "@/lib/survey/visibility/api-key";
import { getOrganizationIdFromSurveyId } from "@/lib/utils/helper";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { responses } from "@/modules/api/v2/lib/response";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { getWorkspaceId } from "@/modules/api/v2/management/lib/helper";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { getContact } from "@/modules/ee/contacts/api/v2/management/surveys/[surveyId]/contact-links/contacts/[contactId]/lib/contacts";
import { getResponse } from "@/modules/ee/contacts/api/v2/management/surveys/[surveyId]/contact-links/contacts/[contactId]/lib/response";
import { getSurvey } from "@/modules/ee/contacts/api/v2/management/surveys/[surveyId]/contact-links/contacts/[contactId]/lib/surveys";
import {
  TContactLinkParams,
  ZContactLinkParams,
  ZContactLinkQuery,
} from "@/modules/ee/contacts/api/v2/management/surveys/[surveyId]/contact-links/contacts/[contactId]/types/survey";
import { calculateExpirationDate } from "@/modules/ee/contacts/api/v2/management/surveys/[surveyId]/contact-links/lib/utils";
import { getContactSurveyLink } from "@/modules/ee/contacts/lib/contact-survey-link";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";

export const GET = async (request: Request, props: { params: Promise<TContactLinkParams> }) =>
  authenticatedApiClient({
    request,
    externalParams: props.params,
    schemas: {
      params: ZContactLinkParams,
      query: ZContactLinkQuery,
    },
    handler: async ({ authentication, parsedInput }) => {
      const { params, query } = parsedInput;

      if (!params) {
        return handleApiError(request, {
          type: "bad_request",
          details: [{ field: "params", issue: "missing" }],
        });
      }

      const workspaceIdResult = await getWorkspaceId(params.surveyId, false);

      if (!workspaceIdResult.ok) {
        return handleApiError(request, workspaceIdResult.error);
      }

      const { workspaceId } = workspaceIdResult.data;

      // Checked at write level despite being a GET: this endpoint *mints* credentials rather than reading
      // anything. Each returned link carries a signed contact token that opens the survey as that contact and
      // submits a response for them, so a reporting-only (read) key must not be able to create them.
      if (
        !(await can(
          { type: "apiKey", id: authentication.apiKeyId },
          getWorkspaceAuthorizationActionForMethod("POST"),
          { type: "workspace", id: workspaceId }
        )) ||
        // ENG-3282: a personal link to a restricted survey is out of an API key's reach, at the same level
        // as a response write.
        !(await canApiKeyReachSurveyResource(authentication.apiKeyId, SURVEY_ACTION_FOR_METHOD.POST, {
          type: "survey",
          id: params.surveyId,
        }))
      ) {
        return handleApiError(request, {
          type: "unauthorized",
        });
      }

      const organizationId = await getOrganizationIdFromSurveyId(params.surveyId);
      const isContactsEnabled = await getIsContactsEnabled(organizationId);
      if (!isContactsEnabled) {
        return handleApiError(request, {
          type: "forbidden",
          details: [
            { field: "contacts", issue: "Contacts are only enabled for Enterprise Edition, please upgrade." },
          ],
        });
      }

      const surveyResult = await getSurvey(params.surveyId);

      if (!surveyResult.ok) {
        return handleApiError(request, surveyResult.error as ApiErrorResponseV2);
      }

      const survey = surveyResult.data;

      if (!survey) {
        return handleApiError(request, {
          type: "not_found",
          details: [{ field: "surveyId", issue: "Not found" }],
        });
      }

      if (survey.type !== "link") {
        return handleApiError(request, {
          type: "bad_request",
          details: [{ field: "surveyId", issue: "Not a link survey" }],
        });
      }

      // Check if contact exists and belongs to the environment
      const contactResult = await getContact(params.contactId, workspaceId);

      if (!contactResult.ok) {
        return handleApiError(request, contactResult.error as ApiErrorResponseV2);
      }

      const contact = contactResult.data;

      if (!contact) {
        return handleApiError(request, {
          type: "not_found",
          details: [{ field: "contactId", issue: "Not found" }],
        });
      }

      // Check if contact has already responded to this survey
      const existingResponseResult = await getResponse(params.contactId, params.surveyId);

      if (existingResponseResult.ok) {
        return handleApiError(request, {
          type: "bad_request",
          details: [{ field: "contactId", issue: "Already responded" }],
        });
      }

      // Calculate expiration date based on expirationDays
      let expiresAt: string | null = null;
      if (query?.expirationDays) {
        expiresAt = calculateExpirationDate(query.expirationDays);
      }

      const surveyUrlResult = await getContactSurveyLink(
        params.contactId,
        params.surveyId,
        query?.expirationDays || undefined
      );

      if (!surveyUrlResult.ok) {
        return handleApiError(request, surveyUrlResult.error);
      }

      return responses.successResponse({
        data: {
          surveyUrl: surveyUrlResult.data,
          expiresAt,
        },
      });
    },
  });

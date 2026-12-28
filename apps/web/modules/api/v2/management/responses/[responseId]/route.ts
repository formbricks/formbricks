import { z } from "zod";
import type { TResponseData } from "@formbricks/types/responses";
import { sendToPipeline } from "@/app/lib/pipelines";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { keepCountryCode } from "@/lib/response/country";
import { RESPONSE_ACTION_FOR_METHOD, canApiKeyReachSurveyResource } from "@/lib/survey/visibility/api-key";
import { getWorkspaceLegacyStoragePrefixes } from "@/lib/workspace/service";
import { formatValidationErrorsForV2Api, validateResponseData } from "@/modules/api/lib/validation";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { validateOtherOptionLengthForMultipleChoice } from "@/modules/api/v2/lib/element";
import { responses } from "@/modules/api/v2/lib/response";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { getWorkspaceId } from "@/modules/api/v2/management/lib/helper";
import {
  deleteResponse,
  getResponse,
  getResponseForPipeline,
  updateResponseWithQuotaEvaluation,
} from "@/modules/api/v2/management/responses/[responseId]/lib/response";
import { getSurveyQuestions } from "@/modules/api/v2/management/responses/[responseId]/lib/survey";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { resolveStorageUrlsInObject, validateClientFileUploads } from "@/modules/storage/utils";
import { ZResponseIdSchema, ZResponseUpdateSchema } from "./types/responses";

export const GET = async (request: Request, props: { params: Promise<{ responseId: string }> }) =>
  authenticatedApiClient({
    request,
    schemas: {
      params: z.object({ responseId: ZResponseIdSchema }),
    },
    externalParams: props.params,
    handler: async ({ authentication, parsedInput }) => {
      const { params } = parsedInput;

      if (!params) {
        return handleApiError(request, {
          type: "bad_request",
          details: [{ field: "params", issue: "missing" }],
        });
      }

      const workspaceIdResult = await getWorkspaceId(params.responseId, true);
      if (!workspaceIdResult.ok) {
        return handleApiError(request, workspaceIdResult.error);
      }

      if (
        !(await can(
          { type: "apiKey", id: authentication.apiKeyId },
          getWorkspaceAuthorizationActionForMethod("GET"),
          { type: "workspace", id: workspaceIdResult.data.workspaceId }
        )) ||
        !(await canApiKeyReachSurveyResource(authentication.apiKeyId, RESPONSE_ACTION_FOR_METHOD.GET, {
          type: "response",
          id: params.responseId,
        }))
      ) {
        return handleApiError(request, {
          type: "unauthorized",
        });
      }

      const response = await getResponse(params.responseId);
      if (!response.ok) {
        return handleApiError(request, response.error as ApiErrorResponseV2);
      }

      return responses.successResponse({
        ...response,
        data: { ...response.data, data: resolveStorageUrlsInObject(response.data.data as TResponseData) },
      });
    },
  });

export const DELETE = async (request: Request, props: { params: Promise<{ responseId: string }> }) =>
  authenticatedApiClient({
    request,
    schemas: {
      params: z.object({ responseId: ZResponseIdSchema }),
    },
    externalParams: props.params,
    handler: async ({ authentication, parsedInput, auditLog }) => {
      const { params } = parsedInput;

      if (auditLog) {
        auditLog.targetId = params.responseId;
      }

      if (!params) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: [{ field: "params", issue: "missing" }],
          },
          auditLog
        );
      }

      const workspaceIdResult = await getWorkspaceId(params.responseId, true);
      if (!workspaceIdResult.ok) {
        return handleApiError(request, workspaceIdResult.error, auditLog);
      }

      if (
        !(await can(
          { type: "apiKey", id: authentication.apiKeyId },
          getWorkspaceAuthorizationActionForMethod("DELETE"),
          { type: "workspace", id: workspaceIdResult.data.workspaceId }
        )) ||
        !(await canApiKeyReachSurveyResource(authentication.apiKeyId, RESPONSE_ACTION_FOR_METHOD.DELETE, {
          type: "response",
          id: params.responseId,
        }))
      ) {
        return handleApiError(
          request,
          {
            type: "unauthorized",
          },
          auditLog
        );
      }

      const response = await deleteResponse(params.responseId);

      if (!response.ok) {
        return handleApiError(request, response.error, auditLog);
      }

      if (auditLog) {
        auditLog.oldObject = response.data;
      }

      return responses.successResponse(response);
    },
    action: "deleted",
    targetType: "response",
  });

export const PUT = (request: Request, props: { params: Promise<{ responseId: string }> }) =>
  authenticatedApiClient({
    request,
    externalParams: props.params,
    schemas: {
      params: z.object({ responseId: ZResponseIdSchema }),
      body: ZResponseUpdateSchema,
    },
    handler: async ({ authentication, parsedInput, auditLog }) => {
      const { body, params } = parsedInput;

      if (!body || !params) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: [{ field: body ? "params" : "body", issue: "missing" }],
          },
          auditLog
        );
      }

      const workspaceIdResult = await getWorkspaceId(params.responseId, true);
      if (!workspaceIdResult.ok) {
        return handleApiError(request, workspaceIdResult.error, auditLog);
      }

      if (
        !(await can(
          { type: "apiKey", id: authentication.apiKeyId },
          getWorkspaceAuthorizationActionForMethod("PUT"),
          { type: "workspace", id: workspaceIdResult.data.workspaceId }
        )) ||
        !(await canApiKeyReachSurveyResource(authentication.apiKeyId, RESPONSE_ACTION_FOR_METHOD.PUT, {
          type: "response",
          id: params.responseId,
        }))
      ) {
        return handleApiError(
          request,
          {
            type: "unauthorized",
          },
          auditLog
        );
      }

      const existingResponse = await getResponse(params.responseId);

      if (!existingResponse.ok) {
        return handleApiError(request, existingResponse.error as ApiErrorResponseV2, auditLog);
      }

      const questionsResponse = await getSurveyQuestions(existingResponse.data.surveyId);

      if (!questionsResponse.ok) {
        return handleApiError(request, questionsResponse.error as ApiErrorResponseV2, auditLog);
      }

      if (
        !validateClientFileUploads({
          data: body.data,
          workspaceId: workspaceIdResult.data.workspaceId,
          surveyId: existingResponse.data.surveyId,
          blocks: questionsResponse.data.blocks,
          questions: questionsResponse.data.questions,
          // Management callers replay stored responses whose file URLs may predate the scoped shape;
          // accept those against a prefix this workspace owns (ENG-1981 review).
          legacyOwnedStoragePrefixes: await getWorkspaceLegacyStoragePrefixes(
            workspaceIdResult.data.workspaceId
          ),
        })
      ) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: [
              {
                field: "response",
                issue:
                  "Invalid file upload response: each file URL must reference a file uploaded to this survey's file-upload element",
              },
            ],
          },
          auditLog
        );
      }

      // Validate response data for "other" options exceeding character limit
      const otherResponseInvalidQuestionId = validateOtherOptionLengthForMultipleChoice({
        responseData: body.data,
        surveyQuestions: questionsResponse.data.questions,
        responseLanguage: body.language ?? undefined,
      });

      if (otherResponseInvalidQuestionId) {
        return handleApiError(request, {
          type: "bad_request",
          details: [
            {
              field: "response",
              issue: `Response for question ${otherResponseInvalidQuestionId} exceeds character limit`,
              meta: {
                questionId: otherResponseInvalidQuestionId,
              },
            },
          ],
        });
      }

      // Validate response data against validation rules
      const validationErrors = validateResponseData(
        questionsResponse.data.blocks,
        body.data,
        body.language ?? "en",
        questionsResponse.data.questions
      );

      if (validationErrors) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: formatValidationErrorsForV2Api(validationErrors),
          },
          auditLog
        );
      }

      const response = await updateResponseWithQuotaEvaluation(
        params.responseId,
        { workspaceId: workspaceIdResult.data.workspaceId, surveyId: existingResponse.data.surveyId },
        // A caller-set country is kept only as a two-letter code, as the create call keeps it.
        { ...body, meta: keepCountryCode(body.meta) ?? body.meta }
      );

      if (!response.ok) {
        return handleApiError(request, response.error, auditLog); // NOSONAR // We need to assert or we get a type error
      }

      // Fetch updated response with relations for pipeline
      const updatedResponseForPipeline = await getResponseForPipeline(params.responseId);
      if (updatedResponseForPipeline.ok) {
        await sendToPipeline({
          event: "responseUpdated",
          workspaceId: workspaceIdResult.data.workspaceId,
          surveyId: existingResponse.data.surveyId,
          response: updatedResponseForPipeline.data,
        });

        if (response.data.finished) {
          await sendToPipeline({
            event: "responseFinished",
            workspaceId: workspaceIdResult.data.workspaceId,
            surveyId: existingResponse.data.surveyId,
            response: updatedResponseForPipeline.data,
          });
        }
      }

      if (auditLog) {
        auditLog.oldObject = existingResponse.data;
        auditLog.newObject = response.data;
      }

      return responses.successResponse({
        ...response,
        data: { ...response.data, data: resolveStorageUrlsInObject(response.data.data as TResponseData) },
      });
    },
    action: "updated",
    targetType: "response",
  });

import { NextRequest } from "next/server";
import { findNotWorkspaceVisibleSurveyIds } from "@/lib/survey/visibility/outbound";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { responses } from "@/modules/api/v2/lib/response";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { getAuthorizedApiKeyWorkspaceIds } from "@/modules/api/v2/management/lib/authorized-workspace-ids";
import { getWorkspaceIdFromSurveyIds } from "@/modules/api/v2/management/lib/helper";
import { surveyNotWorkspaceVisibleError } from "@/modules/api/v2/management/lib/survey-visibility";
import { resolveBodyIdsV2 } from "@/modules/api/v2/management/lib/workspace-resolver";
import { createWebhook, getWebhooks } from "@/modules/api/v2/management/webhooks/lib/webhook";
import { ZGetWebhooksFilter, ZWebhookCreateInput } from "@/modules/api/v2/management/webhooks/types/webhooks";

export const GET = async (request: NextRequest) =>
  authenticatedApiClient({
    request,
    schemas: {
      query: ZGetWebhooksFilter,
    },
    handler: async ({ authentication, parsedInput }) => {
      const { query } = parsedInput;

      if (!query) {
        return handleApiError(request, {
          type: "bad_request",
          details: [{ field: "query", issue: "missing" }],
        });
      }

      const workspaceIds = await getAuthorizedApiKeyWorkspaceIds(authentication);

      const res = await getWebhooks(workspaceIds, query);

      if (res.ok) {
        return responses.successResponse(res.data);
      }

      return handleApiError(request, res.error);
    },
  });

export const POST = async (request: NextRequest) =>
  authenticatedApiClient({
    request,
    schemas: {
      body: ZWebhookCreateInput,
    },
    bodyTransform: async (body, auth) => {
      const resolved = await resolveBodyIdsV2(body, auth, "POST");
      // eslint-disable-next-line typescript/only-throw-error -- the API wrapper turns a thrown error response into its reply
      if (!resolved.ok) throw resolved.error;
      return { ...body, ...resolved.data };
    },
    handler: async ({ parsedInput, auditLog }) => {
      const { body } = parsedInput;

      if (!body) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: [{ field: "body", issue: "missing" }],
          },
          auditLog
        );
      }

      const { workspaceId } = body;

      // Narrows the type: `bodyTransform` has already resolved workspaceId, so this never fires.
      if (!workspaceId) {
        return handleApiError(
          request,
          {
            type: "bad_request",
            details: [{ field: "workspaceId", issue: "workspaceId must be provided" }],
          },
          auditLog
        );
      }

      if (body.surveyIds && body.surveyIds.length > 0) {
        const workspaceIdResult = await getWorkspaceIdFromSurveyIds(body.surveyIds);

        if (!workspaceIdResult.ok) {
          return handleApiError(request, workspaceIdResult.error, auditLog);
        }

        // The body's workspace is the one the key was authorized for; its surveys must be that
        // workspace's too, as the PUT already checks.
        if (workspaceIdResult.data !== workspaceId) {
          return handleApiError(
            request,
            {
              type: "bad_request",
              details: [
                { field: "surveyIds", issue: "webhook workspace does not match the surveys workspace" },
              ],
            },
            auditLog
          );
        }

        const blockedSurveyIds = await findNotWorkspaceVisibleSurveyIds(body.surveyIds);
        if (blockedSurveyIds.length > 0) {
          return handleApiError(request, surveyNotWorkspaceVisibleError(blockedSurveyIds), auditLog);
        }
      }

      const createWebhookResult = await createWebhook({
        name: body.name,
        url: body.url,
        source: body.source,
        workspaceId,
        triggers: body.triggers,
        surveyIds: body.surveyIds,
      });

      if (!createWebhookResult.ok) {
        return handleApiError(request, createWebhookResult.error, auditLog);
      }

      if (auditLog) {
        auditLog.targetId = createWebhookResult.data.id;
        auditLog.newObject = createWebhookResult.data;
      }

      return responses.createdResponse(createWebhookResult);
    },
    action: "created",
    targetType: "webhook",
  });

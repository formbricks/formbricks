import { parseV1Pagination } from "@/app/api/v1/management/lib/pagination";
import { resolveBodyIds } from "@/app/api/v1/management/lib/workspace-resolver";
import { createWebhook, getWebhooks } from "@/app/api/v1/webhooks/lib/webhook";
import { ZWebhookInput } from "@/app/api/v1/webhooks/types/webhooks";
import { handleApiError } from "@/app/lib/api/handle-api-error";
import {
  addLegacyEnvironmentIdBestEffort,
  addLegacyEnvironmentIdToList,
} from "@/app/lib/api/legacy-environment-id";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { responses } from "@/app/lib/api/response";
import { transformErrorToDetails } from "@/app/lib/api/validator";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import {
  SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE,
  findNotWorkspaceVisibleSurveyIds,
  findSurveyIdsOutsideWorkspace,
} from "@/lib/survey/visibility/outbound";

/** The answer for survey ids that aren't the workspace's, the same whether they are another's or missing. */
const SURVEYS_NOT_FOUND_IN_WORKSPACE_MESSAGE = "Surveys not found in this workspace";

export const GET = withV1ApiWrapper({
  handler: async ({ req, authentication }: THandlerParams) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const { limit, offset } = parseV1Pagination(req.nextUrl.searchParams);
      const workspaceIds = [
        ...new Set(authentication.workspacePermissions.map((permission) => permission.workspaceId)),
      ];
      const webhooks = await getWebhooks(workspaceIds, limit, offset);
      return {
        response: responses.successResponse(await addLegacyEnvironmentIdToList(webhooks)),
      };
    } catch (error) {
      return handleApiError(error);
    }
  },
});

export const POST = withV1ApiWrapper({
  handler: async ({ req, auditLog, authentication }: THandlerParams) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    let webhookInput;
    try {
      webhookInput = await parseJsonBodyWithLimit<Record<string, unknown>>(req);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return {
          response: responses.payloadTooLargeResponse("Payload Too Large", { error: error.message }),
        };
      }

      return {
        response: responses.badRequestResponse("Malformed JSON input, please check your request body"),
      };
    }

    // Accept workspaceId as alternative to environmentId
    const resolved = await resolveBodyIds(webhookInput, authentication, "POST");
    if (!resolved.ok) return { response: resolved.response };
    webhookInput = resolved.body;

    const inputValidation = ZWebhookInput.safeParse(webhookInput);

    if (!inputValidation.success) {
      return {
        response: responses.badRequestResponse(
          "Fields are missing or incorrectly formatted",
          transformErrorToDetails(inputValidation.error),
          true
        ),
      };
    }

    const { workspaceId } = inputValidation.data;

    if (
      !resolved.alreadyAuthorized &&
      !(await can(
        { type: "apiKey", id: authentication.apiKeyId },
        getWorkspaceAuthorizationActionForMethod("POST"),
        { type: "workspace", id: workspaceId }
      ))
    ) {
      return {
        response: responses.unauthorizedResponse(),
      };
    }

    // ENG-7147: only the workspace's own surveys, checked before visibility so the visibility answer never
    // tells the caller whether another workspace's survey is restricted.
    const surveyIds = inputValidation.data.surveyIds ?? [];
    const foreignSurveyIds = await findSurveyIdsOutsideWorkspace(surveyIds, workspaceId);
    if (foreignSurveyIds.length > 0) {
      return {
        response: responses.badRequestResponse(SURVEYS_NOT_FOUND_IN_WORKSPACE_MESSAGE, {
          surveyIds: foreignSurveyIds.join(","),
        }),
      };
    }

    // ENG-3283: a webhook would forward a restricted survey's responses past its access list.
    const blockedSurveyIds = await findNotWorkspaceVisibleSurveyIds(surveyIds);
    if (blockedSurveyIds.length > 0) {
      return {
        response: responses.badRequestResponse(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE, {
          surveyIds: blockedSurveyIds.join(","),
        }),
      };
    }

    try {
      const webhook = await createWebhook(inputValidation.data);
      if (auditLog) {
        auditLog.targetId = webhook.id;
        auditLog.newObject = webhook;
      }

      // Best-effort, not strict: the insert has committed by now, and a failed workspace lookup here
      // (e.g. a P2024 pool timeout on the helper's own connection checkout) would surface as a 500 for
      // a webhook that exists. Zapier retries on that, and `Webhook` has no uniqueness on
      // `(url, workspaceId)`, so the retry would silently create a second subscription and duplicate
      // every delivery.
      return {
        response: responses.successResponse(await addLegacyEnvironmentIdBestEffort(webhook)),
      };
    } catch (error) {
      return handleApiError(error);
    }
  },
  action: "created",
  targetType: "webhook",
});

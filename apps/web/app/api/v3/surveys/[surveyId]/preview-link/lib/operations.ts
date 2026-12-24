import "server-only";
import type { SurveyPreviewLinkZodType } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { refuseUnlessV3SurveyVisible } from "@/app/api/v3/responses/lib/visibility";
import {
  type TSurveyPreviewLink,
  getSurveyPreviewLink,
  resetSurveyPreviewLink,
  setSurveyPreviewLinkEnabled,
} from "@/modules/survey-preview-link/lib/service";
import type { TV3UpdateSurveyPreviewLinkBody } from "./schemas";

/**
 * The operations of `/api/v3/surveys/{surveyId}/preview-link` (ADR 0116). Each returns a `Response` for
 * every outcome and never throws, so a caller without the route wrapper can use them too.
 *
 * Reading needs read on the survey and returns the address to every such caller while the link is on;
 * changing needs write on the workspace and on the survey. An unknown survey and one the caller can't see
 * answer the same 403. Nothing here looks at the survey's type or status: the link works in all of them.
 */

type TOperationParams = {
  surveyId: string;
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

/** Authorize the caller on the survey: a refusal, or the organization it belongs to. */
const authorizeSurvey = async (
  { surveyId, authentication, requestId, instance }: TOperationParams,
  level: "read" | "write"
): Promise<Response | { organizationId: string }> => {
  // Unscoped on purpose: the workspace comes from the survey and is authorized before anything else.
  const survey = await prisma.survey.findUnique({ where: { id: surveyId }, select: { workspaceId: true } });
  if (!survey) return problemForbidden(requestId, undefined, instance);

  const access = await requireV3WorkspaceAccess(
    authentication,
    survey.workspaceId,
    level === "read" ? "read" : "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  const refused = await refuseUnlessV3SurveyVisible(
    authentication,
    level === "read" ? "survey.read" : "survey.write",
    { type: "survey", id: surveyId },
    requestId,
    instance
  );
  return refused ?? { organizationId: access.organizationId };
};

const previewLinkResponse = (
  { surveyId, requestId }: TOperationParams,
  { enabled, link }: TSurveyPreviewLink
): Response =>
  successResponse({ surveyId, enabled, link } satisfies SurveyPreviewLinkZodType, {
    requestId,
    cache: "private, no-store",
  });

const failed = (error: unknown, operation: string, { surveyId, requestId, instance }: TOperationParams) =>
  mapV3ThrownError(error, {
    log: logger.withContext({ requestId, surveyId }),
    requestId,
    instance,
    operation,
  });

/** `GET /api/v3/surveys/{surveyId}/preview-link` → 200 `{ data }`. */
export async function getV3SurveyPreviewLink(params: TOperationParams): Promise<Response> {
  try {
    const access = await authorizeSurvey(params, "read");
    if (access instanceof Response) return access;

    return previewLinkResponse(params, await getSurveyPreviewLink(params.surveyId));
  } catch (error) {
    return failed(error, "surveyPreviewLink.get", params);
  }
}

/** `PATCH /api/v3/surveys/{surveyId}/preview-link` → 200 `{ data }`, also when it changes nothing. */
export async function updateV3SurveyPreviewLink({
  body,
  ...params
}: TOperationParams & { body: TV3UpdateSurveyPreviewLinkBody }): Promise<Response> {
  try {
    const access = await authorizeSurvey(params, "write");
    if (access instanceof Response) return access;

    const { previewLink, changed } = await setSurveyPreviewLinkEnabled(params.surveyId, body.enabled);
    if (!changed) {
      skipV3AuditLog(params.auditLog);
    } else if (params.auditLog) {
      params.auditLog.targetId = params.surveyId;
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.oldObject = { previewLinkEnabled: !body.enabled };
      params.auditLog.newObject = { previewLinkEnabled: body.enabled };
    }
    return previewLinkResponse(params, previewLink);
  } catch (error) {
    return failed(error, "surveyPreviewLink.update", params);
  }
}

/** `POST /api/v3/surveys/{surveyId}/preview-link/reset` → 200 `{ data }`, with the new address while on. */
export async function resetV3SurveyPreviewLink(params: TOperationParams): Promise<Response> {
  try {
    const access = await authorizeSurvey(params, "write");
    if (access instanceof Response) return access;

    const { previewLink, changed } = await resetSurveyPreviewLink(params.surveyId);
    if (!changed) {
      skipV3AuditLog(params.auditLog);
    } else if (params.auditLog) {
      params.auditLog.targetId = params.surveyId;
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.newObject = { previewLinkEnabled: previewLink.enabled };
    }
    return previewLinkResponse(params, previewLink);
  } catch (error) {
    return failed(error, "surveyPreviewLink.reset", params);
  }
}

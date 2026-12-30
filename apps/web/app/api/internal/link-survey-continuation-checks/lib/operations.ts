import "server-only";
import { successResponse } from "@/app/api/v3/lib/response";
import { findResponseByContinueKey } from "@/modules/finish-later/lib/continue-key";
import { readContinueCookie } from "@/modules/finish-later/lib/link-cookie";
import type { TLinkSurveyContinuationCheckBody } from "../schemas";
import type { TLinkSurveyContinuationCheckResource } from "../serializers";

/** A cookie of an earlier response, or none, is a plain no, which says nothing about the response. */
export async function checkLinkSurveyContinuationOperation({
  request,
  body: { distributionId, responseId },
  requestId,
}: {
  request: Request;
  body: TLinkSurveyContinuationCheckBody;
  requestId: string;
}): Promise<Response> {
  const key = readContinueCookie(request.headers, distributionId);
  const response = key?.startsWith(`${responseId}.`) ? await findResponseByContinueKey(key) : null;
  const canContinue = Boolean(
    response?.isKeyValid && !response.finished && response.distributionId === distributionId
  );
  return successResponse({ canContinue } satisfies TLinkSurveyContinuationCheckResource, { requestId });
}

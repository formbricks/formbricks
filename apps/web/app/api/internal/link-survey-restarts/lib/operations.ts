import "server-only";
import { noContentResponse } from "@/app/api/v3/lib/response";
import { endContinueKey } from "@/modules/finish-later/lib/continue-key";
import { clearContinueCookie, readContinueCookie } from "@/modules/finish-later/lib/link-cookie";
import type { TLinkSurveyRestartBody } from "../schemas";

/**
 * Ends the key on the server and in the browser. The response keeps its answers and stays a partial one
 * (ADR 0122). The answer is the same without a key or with a wrong one. When another tab started a newer response
 * since, the cookie holds that one's key, which stays: this page's own is gone from the browser already.
 */
export async function restartLinkSurveyOperation({
  request,
  body: { distributionId, responseId },
  requestId,
}: {
  request: Request;
  body: TLinkSurveyRestartBody;
  requestId: string;
}): Promise<Response> {
  const key = readContinueCookie(request.headers, distributionId);
  const answer = noContentResponse({ requestId });
  if (key && !key.startsWith(`${responseId}.`)) return answer;
  if (key) await endContinueKey(key, distributionId);
  clearContinueCookie(answer, request, distributionId);
  return answer;
}

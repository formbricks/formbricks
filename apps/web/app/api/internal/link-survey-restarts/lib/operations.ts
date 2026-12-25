import "server-only";
import { noContentResponse } from "@/app/api/v3/lib/response";
import { endContinueKey } from "@/modules/finish-later/lib/continue-key";
import { clearContinueCookie, readContinueCookie } from "@/modules/finish-later/lib/link-cookie";
import type { TLinkSurveyRestartBody } from "../schemas";

/**
 * `POST /api/internal/link-survey-restarts`: ends the key this browser holds for the link, on the server and in
 * the browser. The response keeps its answers and stays a partial one (ADR 0122). The answer is the same
 * without a key or with a wrong one.
 */
export async function restartLinkSurveyOperation({
  request,
  body: { distributionId },
  requestId,
}: {
  request: Request;
  body: TLinkSurveyRestartBody;
  requestId: string;
}): Promise<Response> {
  const key = readContinueCookie(request.headers.get("cookie"), distributionId);
  if (key) await endContinueKey(key, distributionId);
  const answer = noContentResponse({ requestId });
  clearContinueCookie(answer, request, distributionId);
  return answer;
}

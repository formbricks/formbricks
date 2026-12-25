import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { parseAndValidateJsonBody } from "@/app/lib/api/parse-and-validate-json-body";
import { responses } from "@/app/lib/api/response";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { loggableError } from "@/lib/utils/loggable-error";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { getSurveyContinuation } from "./lib/continuation";
import { SURVEY_CONTINUATION_BODY_LIMIT_BYTES, ZSurveyContinuationBody } from "./schemas";

export { OPTIONS } from "@/app/api/v1/client/[workspaceId]/environment/route";

/**
 * `POST /api/v2/client/{workspaceId}/survey-continuations`: the web script's one call for the earlier answers
 * of the response this browser has in progress (ADR 0119). A POST although it reads, so that the key is in
 * the body and never in a URL or an access log.
 */
export const POST = withV1ApiWrapper({
  handler: async ({ req, props }: THandlerParams<{ params: Promise<{ workspaceId: string }> }>) => {
    const params = await props.params;
    const idParam = ZId.safeParse(params.workspaceId?.trim());
    if (!idParam.success) {
      return { response: responses.badRequestResponse("Invalid ID format", undefined, true) };
    }

    const body = await parseAndValidateJsonBody({
      request: req,
      schema: ZSurveyContinuationBody,
      limitBytes: SURVEY_CONTINUATION_BODY_LIMIT_BYTES,
    });
    if ("response" in body) return { response: body.response };

    try {
      const resolved = await resolveClientApiIds(idParam.data);
      if (!resolved) {
        return { response: responses.notFoundResponse("Workspace", idParam.data, true) };
      }
      const continuation = await getSurveyContinuation(resolved.workspaceId, body.data);
      if (!continuation) {
        return { response: responses.notFoundResponse("Survey", body.data.surveyId, true) };
      }
      return { response: responses.successResponse(continuation, true) };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(
        { err: loggableError(error), workspaceId: idParam.data, surveyId: body.data.surveyId },
        "Error in POST /api/v2/client/[workspaceId]/survey-continuations"
      );
      return {
        response: responses.internalServerErrorResponse(
          "An error occurred while processing your request.",
          true
        ),
        error,
      };
    }
  },
});

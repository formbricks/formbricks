import "server-only";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { parseAndValidateJsonBody } from "@/app/lib/api/parse-and-validate-json-body";
import { responses } from "@/app/lib/api/response";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { loggableError } from "@/lib/utils/loggable-error";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { SURVEY_CONTINUATION_BODY_LIMIT_BYTES } from "@/modules/finish-later/lib/limits";
import { type TSurveyContinuationBody, ZSurveyContinuationBody } from "../schemas";

/**
 * A call the web script makes with the key a browser holds for a survey (ADR 0119). Always a POST with the key
 * in the body, never in a URL or an access log. `run` answers null when the survey itself can't be served.
 */
export const createContinueKeyRoute = (
  route: "survey-continuations" | "survey-restarts",
  run: (workspaceId: string, body: TSurveyContinuationBody) => Promise<object | null>
) =>
  withV1ApiWrapper({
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
        const result = await run(resolved.workspaceId, body.data);
        if (!result) {
          return { response: responses.notFoundResponse("Survey", body.data.surveyId, true) };
        }
        return { response: responses.successResponse(result, true) };
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        logger.error(
          { err: loggableError(error), workspaceId: idParam.data, surveyId: body.data.surveyId },
          `Error in POST /api/v2/client/[workspaceId]/${route}`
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

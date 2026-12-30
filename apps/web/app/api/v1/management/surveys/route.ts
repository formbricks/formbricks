import { logger } from "@formbricks/logger";
import { collectDeclaredFieldNames } from "@formbricks/types/surveys/declared-field-guard";
import { ZSurveyCreateInputWithWorkspaceId } from "@formbricks/types/surveys/types";
import { parseV1Pagination } from "@/app/api/v1/management/lib/pagination";
import { nonObjectBodyResponse, resolveBodyIds } from "@/app/api/v1/management/lib/workspace-resolver";
import { checkSurveyWritePermissions } from "@/app/api/v1/management/surveys/lib/utils";
import {
  addLegacyProjectOverwrites,
  addLegacyProjectOverwritesToList,
  normaliseProjectOverwritesToWorkspace,
} from "@/app/lib/api/api-backwards-compat";
import { handleApiError } from "@/app/lib/api/handle-api-error";
import {
  addLegacyEnvironmentIdBestEffort,
  addLegacyEnvironmentIdToList,
} from "@/app/lib/api/legacy-environment-id";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { responses } from "@/app/lib/api/response";
import {
  transformQuestionsToBlocks,
  validateSurveyInput,
  withDerivedQuestions,
  withoutInternalSurveyProjections,
} from "@/app/lib/api/survey-transformation";
import { transformErrorToDetails } from "@/app/lib/api/validator";
import { withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { createSurvey } from "@/lib/survey/service";
import { resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { getApiKeyVisibleSurveyWhere } from "@/lib/survey/visibility/api-key";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { WorkspaceSurveyLimitError, assertWorkspaceSurveyLimit } from "@/lib/survey/visibility/limit";
import { SurveyWriteAfterCommitError } from "@/lib/survey/write-transaction";
import { loggableError } from "@/lib/utils/loggable-error";
import { sanitizeUrlForLogging } from "@/lib/utils/logger-helpers";
import { isJsonObject } from "@/lib/utils/object";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { getSurveys } from "./lib/surveys";

export const GET = withV1ApiWrapper({
  allowOrganizationOnlyApiKey: true,
  handler: async ({ req, authentication }) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const searchParams = new URL(req.url).searchParams;
      const { limit, offset } = parseV1Pagination(searchParams, { offsetParam: "offset" });

      const workspaceIds = [
        ...new Set(authentication.workspacePermissions.map((permission) => permission.workspaceId)),
      ];

      const surveys = await getSurveys(workspaceIds, limit, offset, getApiKeyVisibleSurveyWhere());

      // Always expose `questions` (derived from blocks) alongside `blocks` so API v1
      // consumers get a consistent shape regardless of how the survey was built.
      const surveysWithQuestions = surveys.map((survey) =>
        withoutInternalSurveyProjections(withDerivedQuestions(survey))
      );

      return {
        response: responses.successResponse(
          await addLegacyEnvironmentIdToList(
            addLegacyProjectOverwritesToList(resolveStorageUrlsInObject(surveysWithQuestions))
          )
        ),
      };
    } catch (error) {
      return handleApiError(error);
    }
  },
});

/** The request body, or the 413/400 to answer with when it is too large or not JSON. */
const parseSurveyBody = async (
  req: Parameters<typeof parseJsonBodyWithLimit>[0]
): Promise<{ body: Record<string, unknown> } | { response: Response }> => {
  try {
    return { body: await parseJsonBodyWithLimit<Record<string, unknown>>(req) };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return { response: responses.payloadTooLargeResponse("Payload Too Large", { error: error.message }) };
    }

    logger.error({ error: loggableError(error), url: sanitizeUrlForLogging(req.url) }, "Error parsing JSON");
    return { response: responses.badRequestResponse("Malformed JSON input, please check your request body") };
  }
};

/**
 * Create the survey; a create whose work after the commit failed (response alerts, scheduling) is
 * still answered as created, with what it committed, and the failure logged: answered as an error, a
 * client's retry would make a second survey, which nothing here could tell apart from the first.
 */
const createSurveyAnsweringAfterCommit = async (
  ...args: Parameters<typeof createSurvey>
): Promise<Awaited<ReturnType<typeof createSurvey>>> => {
  try {
    return await createSurvey(...args);
  } catch (error) {
    if (!(error instanceof SurveyWriteAfterCommitError)) throw error;
    const survey = error.result as Awaited<ReturnType<typeof createSurvey>>;
    // As the v3 create logs it: the error's name and frames, never its message.
    logger.error(
      { ...loggableError(error.cause), surveyId: survey.id },
      "Survey created, but the work after its commit failed"
    );
    return survey;
  }
};

export const POST = withV1ApiWrapper({
  handler: async ({ req, auditLog, authentication }) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const parsedBody = await parseSurveyBody(req);
      if ("response" in parsedBody) return { response: parsedBody.response };
      let surveyInput = parsedBody.body;
      if (!isJsonObject(surveyInput)) return { response: nonObjectBodyResponse() };

      // Backwards compat: accept projectOverwrites as alias for workspaceOverwrites
      surveyInput = normaliseProjectOverwritesToWorkspace(surveyInput);

      // Accept workspaceId as alternative to environmentId — resolve to production environment
      const resolved = await resolveBodyIds(surveyInput, authentication, "POST");
      if (!resolved.ok) return { response: resolved.response };
      surveyInput = resolved.body;

      const inputValidation = ZSurveyCreateInputWithWorkspaceId.safeParse(surveyInput);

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
        return { response: responses.unauthorizedResponse() };
      }

      const organization = await getOrganizationByWorkspaceId(workspaceId);
      if (!organization) {
        return {
          response: responses.notFoundResponse("Organization", null),
        };
      }

      const surveyData = { ...inputValidation.data };

      const validateResult = validateSurveyInput(surveyData);
      if (!validateResult.ok) {
        return {
          response: responses.badRequestResponse(validateResult.error.message),
        };
      }

      const { hasQuestions } = validateResult.data;

      if (hasQuestions) {
        surveyData.blocks = transformQuestionsToBlocks(
          surveyData.questions,
          surveyData.endings || [],
          collectDeclaredFieldNames(surveyData)
        );
        surveyData.questions = [];
      }

      const featureCheckResult = await checkSurveyWritePermissions(surveyData, organization, {
        apiKeyId: authentication.apiKeyId,
        workspaceId,
      });
      if (featureCheckResult) {
        return {
          response: featureCheckResult,
        };
      }

      const { workspaceId: __, ...surveyCreateInput } = surveyData;
      await assertWorkspaceSurveyLimit(workspaceId);
      // ENG-3282: an API key always creates a workspace-visible, ownerless survey. A `createdBy` in the
      // body stays attribution only; it never makes that user the owner.
      const creationFacts = await resolveSurveyCreationFacts({
        actor: { type: "apiKey", id: authentication.apiKeyId },
        organizationId: organization.id,
      });
      const survey = await createSurveyAnsweringAfterCommit(workspaceId, surveyCreateInput, {
        creationFacts,
        targetingActor: await resolveSurveyActorContext(
          { type: "apiKey", id: authentication.apiKeyId },
          organization.id
        ),
      });
      if (auditLog) {
        auditLog.targetId = survey.id;
        auditLog.newObject = survey;
      }

      return {
        // Best-effort, not strict: the insert has committed by now, so a failed workspace lookup here
        // would return an error for a survey that exists. `Survey` has no unique constraint to dedup
        // on, so a client retrying that false error creates a second survey.
        response: responses.successResponse(
          await addLegacyEnvironmentIdBestEffort(
            addLegacyProjectOverwrites(
              resolveStorageUrlsInObject(withoutInternalSurveyProjections(withDerivedQuestions(survey)))
            )
          )
        ),
      };
    } catch (error) {
      if (error instanceof WorkspaceSurveyLimitError) {
        return { response: responses.workspaceSurveyLimitResponse(error.limit, error.count) };
      }
      // Invalid survey media (e.g. an unsupported/unparseable choice imageUrl) surfaces as an
      // InvalidInputError, which handleApiError returns as a 400 with its message instead of a 500
      // that would page Sentry. DatabaseError and unexpected errors become a generic, reported 500.
      return handleApiError(error);
    }
  },
  action: "created",
  targetType: "survey",
});

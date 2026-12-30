import { logger } from "@formbricks/logger";
import { ZUploadPrivateFileRequest } from "@formbricks/types/storage";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { validateSingleUseResponseInput } from "@/app/api/client/[workspaceId]/responses/lib/single-use";
import { rateLimitErrorResponse } from "@/app/lib/api/handle-api-error";
import { parseAndValidateJsonBody } from "@/app/lib/api/parse-and-validate-json-body";
import { responses } from "@/app/lib/api/response";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { MAX_FILE_UPLOAD_SIZES } from "@/lib/constants";
import { getOrganization } from "@/lib/organization/service";
import { getSurvey } from "@/lib/survey/service";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { sanitizeUrlForLogging } from "@/lib/utils/logger-helpers";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  type TWriteDistributionCheck,
  checkWriteDistribution,
  distributionRefusedResponse,
  getGateLink,
  inviteOnlyRefusedResponse,
  isInviteOnlyWithoutInvite,
  withDistributionGates,
} from "@/modules/distributions/lib/write-distribution";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { getSignedUrlForUpload } from "@/modules/storage/service";
import { getSurveyUploadElementMaxFileSize } from "@/modules/storage/survey-upload-elements";
import { getErrorResponseFromStorageError, validateSurveyAllowsUpload } from "@/modules/storage/utils";
import { checkSurveyInviteCreate } from "@/modules/survey-invites/lib/client-responses";
import { verifyLinkSurveyPinToken } from "@/modules/survey/link/lib/pin-token";

export const OPTIONS = (): Response => {
  return responses.successResponse(
    {},
    true,
    // HTTP caching of this OPTIONS response (1 h in the browser and at Cloudflare). Browsers cache
    // the preflight result itself through Access-Control-Max-Age, which the CORS headers set.
    "public, s-maxage=3600, max-age=3600"
  );
};

// api endpoint for getting a s3 signed url for uploading private files
// uploaded files will be private, only the user who has access to the environment can access the file
// uploading private files requires no authentication
// use this to let users upload files to a file upload element response for example

/** Why an upload is refused, by the reason `validateSurveyAllowsUpload` gives. */
const UPLOAD_REFUSAL_MESSAGES: Partial<Record<string, string>> = {
  no_file_upload_element: "Survey does not allow file uploads",
  file_upload_element_not_found: "Element does not allow file uploads",
  file_name_not_allowed: "File name is not allowed for this element",
};

/** The refusal message for a known reason; anything else (a prototype key included) has none. */
const getUploadRefusalMessage = (reason: string): string | undefined =>
  Object.hasOwn(UPLOAD_REFUSAL_MESSAGES, reason) ? UPLOAD_REFUSAL_MESSAGES[reason] : undefined;

/**
 * Why the survey hands out no upload URL: another workspace, not collecting responses, or a PIN or
 * single-use link the caller does not hold. Null when it does.
 */
const getUploadSurveyRefusal = (
  survey: TSurvey,
  workspaceId: string,
  {
    pinAuthToken,
    singleUseId,
    url,
    viaSurveyInvite,
    distributionCheck,
  }: {
    pinAuthToken?: string | null;
    singleUseId?: string | null;
    url?: string | null;
    /** The gate let the call's invite token through: the PIN and single-use link don't apply (ADR 0094). */
    viaSurveyInvite: boolean;
    /** The distribution the survey runs on (ADR 0113); its PIN applies. */
    distributionCheck: TWriteDistributionCheck;
  }
): { response: Response } | null => {
  if (survey.workspaceId !== workspaceId) {
    return {
      response: responses.badRequestResponse(
        "Survey does not belong to the workspace",
        { surveyId: survey.id, workspaceId },
        true
      ),
    };
  }

  // A survey that is not collecting responses gets no upload URL (ENG-4044): the response API refuses
  // its writes (ENG-872), so the file would be an orphan an anonymous caller could keep adding to the
  // bucket. Same answer as the response API. `archivedAt` is checked too, so the gate does not rely on
  // archiving having paused the survey. This runs before the workspace upload quota, so a refused
  // request does not spend it.
  if (survey.status !== "inProgress" || survey.archivedAt) {
    return {
      response: responses.forbiddenResponse("Survey is not accepting submissions", true, {
        surveyId: survey.id,
      }),
    };
  }

  if (viaSurveyInvite) return null;

  // Same gates the client response APIs apply: an upload URL is only useful to someone who could
  // go on to submit, so a caller without an open distribution, the PIN token or a valid single-use link
  // gets none.
  if (distributionCheck.refused) return { response: distributionRefusedResponse(survey.id) };
  const { distribution } = distributionCheck;
  if (isInviteOnlyWithoutInvite(distribution)) return { response: inviteOnlyRefusedResponse(survey.id) };

  const { pin } = withDistributionGates(survey, distribution);
  if (pin && !verifyLinkSurveyPinToken(pinAuthToken, survey.id, getGateLink(distribution))) {
    return {
      response: responses.forbiddenResponse("Survey is protected by a PIN", true, { surveyId: survey.id }),
    };
  }

  // Single-use links made before distributions belong to the survey's Survey link only.
  if (distribution && !distribution.isSurveyLink) return null;

  const singleUseValidation = validateSingleUseResponseInput(survey, workspaceId, {
    singleUseId: singleUseId ?? undefined,
    meta: { url: url ?? undefined },
  });

  if (singleUseValidation && "response" in singleUseValidation) {
    return { response: singleUseValidation.response };
  }

  return null;
};

/**
 * An invite link's upload (ADR 0094), checked as a save through the link would be: the gate's refusal, or
 * null when the call carries no token or the gate let it through.
 */
const getUploadSurveyInviteRefusal = async (
  inviteToken: string | null | undefined,
  survey: TSurvey,
  workspaceId: string,
  singleUseId: string | null | undefined
): Promise<{ response: Response } | null> => {
  if (inviteToken == null) return null;
  const checked = await checkSurveyInviteCreate({
    token: inviteToken,
    survey,
    workspaceId,
    carriesIdentity: Boolean(singleUseId),
    surface: "client_upload",
  });
  return "response" in checked ? { response: checked.response } : null;
};

/** An invite's upload is gated by its invite; its response's writes check the invite's distribution. */
const checkUploadDistribution = async (
  survey: TSurvey,
  viaSurveyInvite: boolean,
  distributionId: string | null | undefined
): Promise<TWriteDistributionCheck> =>
  viaSurveyInvite
    ? { refused: false, distribution: null }
    : checkWriteDistribution({ survey, distributionId });

/** The largest file this element takes: the plan's limit, or the element's own when lower. */
const getMaxFileUploadSize = async (organizationId: string, survey: TSurvey, elementId: string) => {
  const isBiggerFileUploadAllowed = await isFeatureOn(organizationId, "uploads-1gb");
  const generalMaxFileUploadSize = isBiggerFileUploadAllowed
    ? MAX_FILE_UPLOAD_SIZES.big
    : MAX_FILE_UPLOAD_SIZES.standard;
  // An element's kind may cap its file below the general limit (a Signature is a ~35 KB PNG). The
  // lower one goes into the presigned POST policy, so storage itself refuses a larger body.
  const elementMaxFileSize = getSurveyUploadElementMaxFileSize({
    elementId,
    blocks: survey.blocks,
    questions: survey.questions,
  });
  const maxFileUploadSize =
    elementMaxFileSize === undefined
      ? generalMaxFileUploadSize
      : Math.min(elementMaxFileSize, generalMaxFileUploadSize);
  return maxFileUploadSize;
};

export const POST = withV1ApiWrapper({
  handler: async ({ req, props }: THandlerParams<{ params: Promise<{ workspaceId: string }> }>) => {
    const params = await props.params;

    // Resolve: accepts either an environmentId (old SDK) or a workspaceId (new SDK)
    const resolved = await resolveClientApiIds(params.workspaceId);
    if (!resolved) {
      return {
        response: responses.notFoundResponse("Workspace", params.workspaceId),
      };
    }
    const { workspaceId } = resolved;

    const parsedInputResult = await parseAndValidateJsonBody({
      request: req,
      schema: ZUploadPrivateFileRequest,
      buildInput: (jsonInput) => ({
        ...(jsonInput !== null && typeof jsonInput === "object" ? jsonInput : {}),
        workspaceId,
      }),
    });

    if ("response" in parsedInputResult) {
      logger.error(
        {
          error: parsedInputResult.logError ?? parsedInputResult.details,
          url: sanitizeUrlForLogging(req.url),
        },
        parsedInputResult.issue === "invalid_json"
          ? "Error parsing JSON input"
          : "Fields are missing or incorrectly formatted"
      );

      return {
        response: parsedInputResult.response,
      };
    }

    const { fileName, surveyId, elementId, pinAuthToken, singleUseId, url, inviteToken, distributionId } =
      parsedInputResult.data;

    const [survey, organizationId] = await Promise.all([
      getSurvey(surveyId),
      getOrganizationIdFromWorkspaceId(workspaceId),
    ]);
    const organization = await getOrganization(organizationId);

    if (!survey) {
      return {
        response: responses.notFoundResponse("Survey", surveyId),
      };
    }

    if (!organization) {
      return {
        response: responses.notFoundResponse("OrganizationByWorkspaceId", workspaceId),
      };
    }

    const inviteRefusal = await getUploadSurveyInviteRefusal(inviteToken, survey, workspaceId, singleUseId);
    if (inviteRefusal) return inviteRefusal;

    const viaSurveyInvite = inviteToken != null;
    const surveyRefusal = getUploadSurveyRefusal(survey, workspaceId, {
      pinAuthToken,
      singleUseId,
      url,
      viaSurveyInvite,
      distributionCheck: await checkUploadDistribution(survey, viaSurveyInvite, distributionId),
    });
    if (surveyRefusal) return surveyRefusal;

    try {
      await applyRateLimit(rateLimitConfigs.storage.uploadPerWorkspace, workspaceId);
    } catch (error) {
      return {
        response: rateLimitErrorResponse(
          error,
          error instanceof Error ? error.message : "Rate limit exceeded",
          true
        ),
      };
    }

    const uploadPermission = validateSurveyAllowsUpload({
      fileName,
      elementId,
      blocks: survey.blocks,
      questions: survey.questions,
    });

    if (!uploadPermission.ok) {
      return {
        response: responses.badRequestResponse(
          getUploadRefusalMessage(uploadPermission.reason) ??
            "File extension is not allowed for this element",
          undefined
        ),
      };
    }

    const maxFileUploadSize = await getMaxFileUploadSize(organization.id, survey, elementId);

    const signedUrlResponse = await getSignedUrlForUpload(
      fileName,
      workspaceId,
      "private",
      maxFileUploadSize,
      ["surveys", surveyId, "elements", elementId]
    );

    if (!signedUrlResponse.ok) {
      logger.error({ error: signedUrlResponse.error }, "Error getting signed url for upload");
      const errorResponse = getErrorResponseFromStorageError(signedUrlResponse.error, { fileName });
      return errorResponse.status >= 500
        ? {
            response: errorResponse,
            error: signedUrlResponse.error,
          }
        : {
            response: errorResponse,
          };
    }

    return {
      response: responses.successResponse(signedUrlResponse.data),
    };
  },
  customRateLimitConfig: rateLimitConfigs.storage.upload,
});

import { UAParser } from "ua-parser-js";
import { logger } from "@formbricks/logger";
import { type TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import { InvalidInputError, UniqueConstraintError } from "@formbricks/types/errors";
import { TResponseWithQuotaFull } from "@formbricks/types/quota";
import {
  type TResponseCoordinates,
  isPlainRecord,
  pickAutoCapturedResponseMeta,
} from "@formbricks/types/responses";
import { findRecentDuplicateResponse } from "@/app/api/client/[workspaceId]/responses/lib/duplicate-response";
import { checkSurveyValidity } from "@/app/api/v2/client/[workspaceId]/responses/lib/utils";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { withClientRateLimit } from "@/app/lib/api/client-rate-limit";
import { parseAndValidateJsonBody } from "@/app/lib/api/parse-and-validate-json-body";
import { responses } from "@/app/lib/api/response";
import { sendToPipeline } from "@/app/lib/pipelines";
import { withRequestScope } from "@/lib/request-scope";
import { applyAnonymizePolicy } from "@/lib/response/anonymize";
import { resolveResponseCountry } from "@/lib/response/country";
import { applyIngestContractToResponseInput } from "@/lib/response/ingest";
import { resolveResponseLocation } from "@/lib/response/location";
import { getSurvey } from "@/lib/survey/service";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getClientIpFromHeaders } from "@/lib/utils/client-ip";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { formatValidationErrorsForV1Api, validateResponseData } from "@/modules/api/lib/validation";
import { validateOtherOptionLengthForMultipleChoice } from "@/modules/api/v2/lib/element";
import {
  type TWriteDistributionCheck,
  checkWriteDistribution,
} from "@/modules/distributions/lib/write-distribution";
import { getOpenedByCreativeMeta } from "@/modules/ee/creatives/lib/attribution";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { createQuotaFullObject } from "@/modules/ee/quotas/lib/helpers";
import { prepareLinkCreate } from "@/modules/finish-later/lib/link-saves";
import { prepareWebsiteCreate } from "@/modules/finish-later/lib/website-saves";
import { validateClientFileUploads } from "@/modules/storage/utils";
import {
  checkSurveyInviteCreate,
  continueSurveyInviteResponse,
  getSurveyInviteResponseContactId,
  surveyInviteRefusalResponse,
  toSurveyInviteGateSurvey,
} from "@/modules/survey-invites/lib/client-responses";
import {
  SurveyInviteResponseExistsError,
  SurveyInviteWriteRefusedError,
  overlaySurveyInviteEmbeddedData,
} from "@/modules/survey-invites/lib/response-writes";
import { createResponseWithQuotaEvaluation } from "./lib/response";
import { TResponseInputV2, ZResponseInputV2 } from "./types/response";

interface Context {
  params: Promise<{
    workspaceId: string;
  }>;
}

type TResponseSurvey = NonNullable<Awaited<ReturnType<typeof getSurvey>>>;

type TValidatedResponseInputResult =
  | {
      workspaceId: string;
      responseInputData: TResponseInputV2;
    }
  | { response: Response };

const getUnexpectedPublicErrorResponse = (): Response =>
  responses.internalServerErrorResponse("Something went wrong. Please try again.", true);

const parseAndValidateResponseInput = async (
  request: Request,
  workspaceId: string
): Promise<TValidatedResponseInputResult> => {
  const responseInputValidation = await parseAndValidateJsonBody({
    request,
    schema: ZResponseInputV2,
    // Set on the parsed body rather than spread into a copy: a copy is a pass over every key the caller
    // sent, before the schema has bounded any of them.
    buildInput: (jsonInput) => {
      if (!isPlainRecord(jsonInput)) return { workspaceId };
      jsonInput.workspaceId = workspaceId;
      return jsonInput;
    },
    malformedJsonMessage: "Invalid JSON in request body",
  });

  if ("response" in responseInputValidation) {
    return responseInputValidation;
  }

  return {
    workspaceId,
    responseInputData: responseInputValidation.data,
  };
};

const getContactsDisabledResponse = async (
  workspaceId: string,
  { contactId, inviteToken }: Pick<TResponseInputV2, "contactId" | "inviteToken">
): Promise<Response | null> => {
  // With an invite token, a contact is the gate's 400: the invite page never sends one.
  if (!contactId || inviteToken != null) {
    return null;
  }

  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  const isContactsEnabled = await getIsContactsEnabled(organizationId);

  return isContactsEnabled
    ? null
    : responses.forbiddenResponse("User identification is only available for enterprise users.", true);
};

const validateResponseSubmission = async (
  workspaceId: string,
  responseInputData: TResponseInputV2,
  survey: TResponseSurvey,
  invalidCalElementId: string | undefined,
  viaSurveyInvite: boolean,
  distributionCheck: TWriteDistributionCheck
): Promise<Response | null> => {
  const surveyCheckResult = await checkSurveyValidity(survey, workspaceId, responseInputData, {
    viaSurveyInvite,
    distributionCheck,
  });
  if (surveyCheckResult) {
    return surveyCheckResult;
  }

  // After the PIN and workspace checks, so a caller without access learns nothing about its input.
  if (invalidCalElementId) {
    return responses.badRequestResponse("Invalid booking details", { elementId: invalidCalElementId }, true);
  }

  if (
    !validateClientFileUploads({
      data: responseInputData.data,
      workspaceId,
      surveyId: survey.id,
      blocks: survey.blocks,
      questions: survey.questions,
    })
  ) {
    return responses.badRequestResponse("Invalid file upload response", undefined, true);
  }

  const otherResponseInvalidQuestionId = validateOtherOptionLengthForMultipleChoice({
    responseData: responseInputData.data,
    surveyQuestions: getElementsFromBlocks(survey.blocks),
    responseLanguage: responseInputData.language,
  });

  if (otherResponseInvalidQuestionId) {
    return responses.badRequestResponse(
      `Response exceeds character limit`,
      {
        questionId: otherResponseInvalidQuestionId,
      },
      true
    );
  }

  const validationErrors = validateResponseData(
    survey.blocks,
    responseInputData.data,
    responseInputData.language ?? "en",
    survey.questions,
    responseInputData.notShown
  );

  return validationErrors
    ? responses.badRequestResponse(
        "Validation failed",
        formatValidationErrorsForV1Api(validationErrors),
        true
      )
    : null;
};

const createResponseForRequest = async ({
  request,
  survey,
  responseInputData,
  country,
  location,
  ingestFlags,
}: {
  request: Request;
  survey: TResponseSurvey;
  responseInputData: TResponseInputV2;
  country: string | undefined;
  location: TResponseCoordinates | undefined;
  ingestFlags: readonly TIngestFlag[];
}): Promise<TResponseWithQuotaFull | Response | SurveyInviteResponseExistsError> => {
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty User-Agent header reads as absent
  const userAgent = request.headers.get("user-agent") || undefined;
  const agent = new UAParser(userAgent);

  try {
    const meta: TResponseInputV2["meta"] = {
      // The browser-runtime context the renderer snapshotted at display time (ENG-1841). This
      // literal is a whitelist — anything not re-listed here never reaches the database — so the
      // auto-captured keys have to be pulled in explicitly. Spread from the schema rather than
      // retyped key by key, so the two cannot drift.
      ...pickAutoCapturedResponseMeta(responseInputData?.meta),
      source: responseInputData?.meta?.source,
      url: responseInputData?.meta?.url,
      userAgent: {
        browser: agent.getBrowser().name,
        device: agent.getDevice().type ?? "desktop",
        os: agent.getOS().name,
      },
      country,
      ...location,
      action: responseInputData?.meta?.action,
      // Only the creative's id comes from the client; the server checks it and stamps the name.
      ...(responseInputData.meta?.openedByCreativeId
        ? await getOpenedByCreativeMeta({
            creativeId: responseInputData.meta.openedByCreativeId,
            workspaceId: survey.workspaceId,
            surveyId: survey.id,
          })
        : {}),
    };

    if (survey.isCaptureIpEnabled && !survey.isAnonymizeResponsesEnabled) {
      meta.ipAddress = await getClientIpFromHeaders();
    }

    const metaToStore = applyAnonymizePolicy(meta, survey.isAnonymizeResponsesEnabled);

    return await createResponseWithQuotaEvaluation(
      {
        ...responseInputData,
        meta: metaToStore,
      },
      ingestFlags,
      survey
    );
  } catch (error) {
    if (error instanceof InvalidInputError) {
      return responses.badRequestResponse(error.message, undefined, true);
    }

    if (error instanceof UniqueConstraintError) {
      return responses.conflictResponse(error.message, undefined, true);
    }

    // Decided again under the invite's lock: refused, or another create made the invite's response first.
    if (error instanceof SurveyInviteWriteRefusedError) return surveyInviteRefusalResponse(error.access);
    if (error instanceof SurveyInviteResponseExistsError) return error;

    const response = getUnexpectedPublicErrorResponse();
    reportApiError({
      request,
      status: response.status,
      error,
    });
    return response;
  }
};

type TSurveyInviteCheck = Awaited<ReturnType<typeof checkSurveyInviteCreate>>;
type TAllowedSurveyInviteCheck = Exclude<TSurveyInviteCheck, { response: Response }>;

/**
 * The distribution the response goes through (ADR 0113): an invite's own, else the one the browser names.
 * `checkSurveyValidity` refuses it when it isn't open.
 */
const checkResponseDistribution = (
  survey: TResponseSurvey,
  inviteCheck: TAllowedSurveyInviteCheck | null,
  responseInputData: TResponseInputV2
) =>
  checkWriteDistribution({
    survey,
    distributionId: inviteCheck ? inviteCheck.invite.distributionId : responseInputData.distributionId,
  });

const getCheckedDistributionId = (check: TWriteDistributionCheck) =>
  check.refused ? null : (check.distribution?.id ?? null);

/** The gate's decision for a create that carries an invite token (ADR 0094), or null without one. */
const getSurveyInviteCheck = async (
  inviteToken: string | undefined,
  survey: TResponseSurvey,
  workspaceId: string,
  responseInputData: TResponseInputV2
): Promise<TSurveyInviteCheck | null> =>
  inviteToken === undefined
    ? null
    : checkSurveyInviteCreate({
        token: inviteToken,
        survey,
        workspaceId,
        carriesIdentity: Boolean(responseInputData.contactId) || Boolean(responseInputData.singleUseId),
      });

/**
 * Write the invite's Embedded Data over the browser's into `responseInputData.data`, in place (as the ingest
 * contract writes its result), and return the flags and held keys; the browser's alone without an invite.
 */
const applySurveyInviteEmbeddedDataToInput = (
  survey: TResponseSurvey,
  inviteCheck: TAllowedSurveyInviteCheck | null,
  responseInputData: TResponseInputV2,
  flags: readonly TIngestFlag[]
): { flags: TIngestFlag[]; heldKeys: Set<string> } => {
  if (!inviteCheck) return { flags: [...flags], heldKeys: new Set<string>() };
  const overlaid = overlaySurveyInviteEmbeddedData(survey, inviteCheck.invite, {
    data: responseInputData.data,
    flags,
  });
  responseInputData.data = overlaid.data;
  return { flags: overlaid.flags, heldKeys: overlaid.heldKeys };
};

/**
 * A create the gate let through with an invite: one for an unfinished response continues it and returns
 * that answer; otherwise it sets the input's contact to the invite's and ties the input to the invite, in
 * place, for the transaction to claim, and returns null.
 */
const continueOrTieInputToSurveyInvite = async (
  inviteCheck: TAllowedSurveyInviteCheck,
  survey: TResponseSurvey,
  workspaceId: string,
  responseInputData: TResponseInputV2,
  continueInvite: (invite: { id: string }, responseId: string) => Promise<Response>
): Promise<Response | null> => {
  if (inviteCheck.continuesResponseId) {
    return continueInvite(inviteCheck.invite, inviteCheck.continuesResponseId);
  }
  responseInputData.contactId = await getSurveyInviteResponseContactId(inviteCheck.invite, workspaceId);
  responseInputData.surveyInvite = {
    inviteId: inviteCheck.invite.id,
    survey: toSurveyInviteGateSurvey(survey),
  };
  return null;
};

/**
 * Same fold as the v1 endpoint (ENG-1147): a scanner's click-time check and the contact's own click submit
 * identical answers seconds apart, and the second gets the first one's id. An invite needs none: it has one
 * response, which a second create continues.
 */
const foldDuplicateSubmission = async (
  survey: TResponseSurvey,
  responseInputData: TResponseInputV2
): Promise<Response | null> => {
  const duplicate = await findRecentDuplicateResponse({
    surveyId: survey.id,
    surveyType: survey.type,
    contactId: responseInputData.contactId,
    data: responseInputData.data,
    finished: responseInputData.finished,
    calBookings: responseInputData.calBookings,
  });
  if (!duplicate) return null;
  logger.info({ surveyId: survey.id, responseId: duplicate.id }, "Folded duplicate response submission");
  return responses.successResponse({ id: duplicate.id, ...createQuotaFullObject() }, true);
};

export const OPTIONS = (): Response => {
  return responses.successResponse(
    {},
    true,
    // HTTP caching of this OPTIONS response (1 h in the browser and at Cloudflare). Browsers cache
    // the preflight result itself through Access-Control-Max-Age, which the CORS headers set.
    "public, s-maxage=3600, max-age=3600"
  );
};

const handlePost = async (request: Request, context: Context): Promise<Response> => {
  const params = await context.params;
  // Resolve: accepts either an environmentId (old SDK) or a workspaceId (new SDK)
  const resolved = await resolveClientApiIds(params.workspaceId);
  if (!resolved) {
    return responses.notFoundResponse("Workspace", params.workspaceId);
  }
  const { workspaceId } = resolved;

  const validatedInput = await parseAndValidateResponseInput(request, workspaceId);

  if ("response" in validatedInput) {
    return validatedInput.response;
  }

  const { responseInputData } = validatedInput;
  const country = resolveResponseCountry(responseInputData.meta?.country, request.headers);
  const location = resolveResponseLocation(
    responseInputData.meta?.latitude,
    responseInputData.meta?.longitude,
    request.headers
  );

  // A survey invite's link (ADR 0094). `null` is what the survey sends when there is none.
  const inviteToken = responseInputData.inviteToken ?? undefined;

  try {
    const contactsDisabledResponse = await getContactsDisabledResponse(workspaceId, responseInputData);
    if (contactsDisabledResponse) {
      return contactsDisabledResponse;
    }

    const survey = await getSurvey(responseInputData.surveyId);
    if (!survey) {
      return responses.notFoundResponse("Survey", responseInputData.surveyId, true);
    }

    const inviteCheck = await getSurveyInviteCheck(inviteToken, survey, workspaceId, responseInputData);
    if (inviteCheck && "response" in inviteCheck) return inviteCheck.response;

    const distributionCheck = await checkResponseDistribution(survey, inviteCheck, responseInputData);

    // The Embedded Data ingest contract (ENG-1845), re-run server-side because this endpoint is
    // public and the renderer's filtering is never trusted. It has to precede
    // `validateResponseSubmission` on both counts: `validateResponseData` should see the values that
    // will be stored, and `checkSurveyValidity` stamps `verifiedEmail` from the verification token —
    // a forbidden field name no survey declares, so the contract has to run before that write rather
    // than after it.
    // The same step splits a Cal element's booking record out of `data` (the stored answer stays the
    // string "booked").
    const ingestResult = applyIngestContractToResponseInput(survey, responseInputData);
    // An invite's Embedded Data wins over the browser's and the link's (ADR 0095), so validation and quotas
    // see the invite's values.
    const embedded = applySurveyInviteEmbeddedDataToInput(
      survey,
      inviteCheck,
      responseInputData,
      ingestResult.flags
    );

    const validationResponse = await validateResponseSubmission(
      workspaceId,
      responseInputData,
      survey,
      ingestResult.invalidCalElementId,
      inviteCheck !== null,
      distributionCheck
    );
    if (validationResponse) {
      return validationResponse;
    }
    // Only the checked distribution is stored, never the browser's claim.
    responseInputData.distributionId = getCheckedDistributionId(distributionCheck);

    const continueInvite = (invite: { id: string }, responseId: string) =>
      continueSurveyInviteResponse({
        responseId,
        workspaceId,
        survey,
        invite,
        input: responseInputData,
        ingestFlags: embedded.flags,
        heldKeys: embedded.heldKeys,
      });

    const earlyResponse = inviteCheck
      ? await continueOrTieInputToSurveyInvite(
          inviteCheck,
          survey,
          workspaceId,
          responseInputData,
          continueInvite
        )
      : await foldDuplicateSubmission(survey, responseInputData);
    if (earlyResponse) return earlyResponse;

    const { save, giveKey } = prepareLinkCreate(request, {
      distributionCheck,
      input: responseInputData,
    });
    const websiteCreate = prepareWebsiteCreate(survey, responseInputData);
    const createdResponse = await createResponseForRequest({
      request,
      survey,
      responseInputData: { ...responseInputData, respondentSave: { ...save, ...websiteCreate.save } },
      country,
      location,
      ingestFlags: embedded.flags,
    });
    if (createdResponse instanceof Response) {
      return createdResponse;
    }
    if (createdResponse instanceof SurveyInviteResponseExistsError) {
      // Only a create tied to an invite claims one, so the check is there.
      return inviteCheck
        ? await continueInvite(inviteCheck.invite, createdResponse.responseId)
        : getUnexpectedPublicErrorResponse();
    }
    const { quotaFull, ...responseData } = createdResponse;

    await sendToPipeline({
      event: "responseCreated",
      workspaceId,
      surveyId: responseData.surveyId,
      response: responseData,
    });

    if (responseData.finished) {
      await sendToPipeline({
        event: "responseFinished",
        workspaceId,
        surveyId: responseData.surveyId,
        response: responseData,
      });
    }

    const quotaObj = createQuotaFullObject(quotaFull);

    const responseDataWithQuota = {
      id: responseData.id,
      ...quotaObj,
      ...websiteCreate.getAnswerFields(createdResponse),
    };

    return giveKey(responses.successResponse(responseDataWithQuota, true), createdResponse);
  } catch (error) {
    const response = getUnexpectedPublicErrorResponse();
    reportApiError({
      request,
      status: response.status,
      error,
    });
    return response;
  }
};

export const POST = withRequestScope(withClientRateLimit(handlePost));

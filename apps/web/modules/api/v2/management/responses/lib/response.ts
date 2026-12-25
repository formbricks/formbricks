import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma, Response } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { Result, err, ok } from "@formbricks/types/error-handlers";
import { isDisplayLinkableToNewResponse } from "@/lib/display/service";
import { countResponsesMatching } from "@/lib/response/capped-count";
import { calculateTtcTotal, clampTtcBuckets, normalizeResponseLanguage } from "@/lib/response/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { getContactByUserId } from "@/modules/api/v2/management/responses/lib/contact";
import {
  getOrganizationBilling,
  getOrganizationIdFromWorkspaceId,
} from "@/modules/api/v2/management/responses/lib/organization";
import {
  getResponsesCountWhereSql,
  getResponsesQuery,
} from "@/modules/api/v2/management/responses/lib/utils";
import { TGetResponsesFilter, TResponseInput } from "@/modules/api/v2/management/responses/types/responses";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { ApiResponseWithMeta } from "@/modules/api/v2/types/api-success";
import { connectSurveyLink } from "@/modules/distributions/lib/response-distribution";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/license-check/lib/quotas-api";

export const getResponses = async (
  workspaceIds: string[],
  params: TGetResponsesFilter,
  /** ENG-3282: who is reading, for the visibility rule on the response's survey. */
  access: TSurveyActorContext
): Promise<Result<ApiResponseWithMeta<Response[]>, ApiErrorResponseV2>> => {
  try {
    // The page and the count read the same filter: one as a Prisma `where`, the other as SQL, because a
    // capped count must not be ordered (see `countResponsesMatching`). Never pass the page's `skip` to
    // the count: the total is for the whole filter.
    const [responses, total] = await Promise.all([
      prisma.response.findMany(getResponsesQuery(workspaceIds, params, access)),
      countResponsesMatching(
        getResponsesCountWhereSql(workspaceIds, params, access),
        params.precision ?? "capped"
      ),
    ]);

    return ok({
      data: responses,
      meta: {
        total: total.count,
        totalRelation: total.relation,
        limit: params.limit,
        offset: params.skip,
      },
    });
  } catch (error) {
    return err({
      type: "internal_server_error",
      details: [
        { field: "responses", issue: error instanceof Error ? error.message : "Unknown error occurred" },
      ],
    });
  }
};

/**
 * What a create reads before its transaction opens: the contact the response links to, and the
 * workspace's organization with its billing row (both checked to exist). These go through the root
 * client, so reading them inside the transaction would check out a second pool connection while the
 * transaction holds the first, and on a saturated pool that read queues behind the very transaction
 * waiting for it (ENG-3722).
 *
 * Each is kept as a `Result` rather than failing the resolve, so `createResponse` still reports the
 * failures in the order it always has: display, then contact, then organization.
 */
export type TCreateResponseContext = {
  contact: Result<{ id: string; attributes: TContactAttributes } | null, ApiErrorResponseV2>;
  organization: Result<string, ApiErrorResponseV2>;
};

const NO_CONTACT: TCreateResponseContext["contact"] = ok(null);

const resolveOrganization = async (workspaceId: string): Promise<Result<string, ApiErrorResponseV2>> => {
  const organizationIdResult = await getOrganizationIdFromWorkspaceId(workspaceId);
  if (!organizationIdResult.ok) {
    return err(organizationIdResult.error as ApiErrorResponseV2);
  }

  const billing = await getOrganizationBilling(organizationIdResult.data);
  if (!billing.ok) {
    return err(billing.error as ApiErrorResponseV2);
  }

  return ok(organizationIdResult.data);
};

/** The reads a create needs, made before its transaction opens — see `TCreateResponseContext`. */
export const resolveCreateResponseContext = async (
  workspaceId: string,
  userId: string | null | undefined
): Promise<TCreateResponseContext> => {
  const [contact, organization] = await Promise.all([
    userId ? getContactByUserId(workspaceId, userId) : NO_CONTACT,
    resolveOrganization(workspaceId),
  ]);
  return { contact, organization };
};

export const createResponse = async (
  responseInput: TResponseInput,
  context: TCreateResponseContext,
  tx?: Prisma.TransactionClient
): Promise<Result<Response, ApiErrorResponseV2>> => {
  const {
    surveyId,
    displayId,
    finished,
    data,
    language,
    meta,
    singleUseId,
    variables,
    ttc: initialTtc,
    createdAt,
    updatedAt,
    endingId,
  } = responseInput;

  try {
    // `displayId` is caller-supplied, so it must belong to this survey and be unclaimed before it is
    // connected (see `isDisplayLinkableToNewResponse`). Uniform not-found for "does not exist", "belongs
    // elsewhere" and "already linked": they must stay indistinguishable or this endpoint becomes a
    // cross-tenant existence oracle for display ids — the same reason the historical-response import
    // raises not-found rather than forbidden (#8679).
    if (displayId && !(await isDisplayLinkableToNewResponse(displayId, surveyId, tx))) {
      return err({
        type: "not_found",
        details: [{ field: "display", issue: "not found" }],
      });
    }

    if (!context.contact.ok) {
      return err(context.contact.error);
    }
    const contact = context.contact.data;

    // Each element is clamped into [0, MAX_RESPONSE_TTC], as v1 and v3 do, so negative or absurd
    // timings cannot skew summaries and exports; `_total` is always derived from the clamped values.
    let ttc = {};
    if (initialTtc) {
      const clamped = clampTtcBuckets(initialTtc);
      ttc = finished ? calculateTtcTotal(clamped) : clamped;
    }

    const prismaData: Prisma.ResponseCreateInput = {
      survey: {
        connect: {
          id: surveyId,
        },
      },
      display: displayId ? { connect: { id: displayId } } : undefined,
      ...(contact?.id && {
        contact: {
          connect: {
            id: contact.id,
          },
        },
        contactAttributes: contact.attributes,
      }),
      finished,
      data,
      language: normalizeResponseLanguage(language),
      meta,
      singleUseId,
      variables,
      ttc,
      createdAt,
      updatedAt,
      endingId,
    };

    if (!context.organization.ok) {
      return err(context.organization.error);
    }

    const prismaClient = tx ?? prisma;

    const response = await prismaClient.response.create({
      data: { ...prismaData, ...(await connectSurveyLink(surveyId, prismaClient)) },
    });

    return ok(response);
  } catch (error) {
    return err({
      type: "internal_server_error",
      details: [
        { field: "response", issue: error instanceof Error ? error.message : "Unknown error occurred" },
      ],
    });
  }
};

export const createResponseWithQuotaEvaluation = async (
  workspaceId: string,
  responseInput: TResponseInput
): Promise<Result<Response, ApiErrorResponseV2>> => {
  // Canonicalize once so quota evaluation uses the same code persisted on the response (createResponse
  // canonicalizes the stored value via the same helper). Keeps a request internally consistent.
  const canonicalLanguage = normalizeResponseLanguage(responseInput.language);
  // Independent reads, so in parallel and before the transaction opens. Neither rejects: the context
  // carries its failures as results, and the quota load logs and returns null. Evaluation checks the
  // quota context against the survey of the row written.
  const [responseContext, quotaContext] = await Promise.all([
    resolveCreateResponseContext(workspaceId, responseInput.userId),
    loadQuotaEvaluationContext(responseInput.surveyId),
  ]);
  const txResponse = await prisma.$transaction<Result<Response, ApiErrorResponseV2>>(async (tx) => {
    const responseResult = await createResponse(responseInput, responseContext, tx);
    if (!responseResult.ok) {
      return responseResult;
    }

    const response = responseResult.data;

    const quotaResult = await evaluateResponseQuotas({
      surveyId: response.surveyId,
      responseId: response.id,
      data: responseInput.data,
      variables: responseInput.variables,
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty language is the default language too
      language: canonicalLanguage || "default",
      responseFinished: response.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response,
      tx,
      quotaContext,
    });

    if (quotaResult.shouldEndSurvey) {
      if (quotaResult.refreshedResponse) {
        return ok(quotaResult.refreshedResponse);
      }

      return ok({
        ...response,
        finished: true,
        ...(quotaResult.quotaFull?.endingCardId && {
          endingId: quotaResult.quotaFull.endingCardId,
        }),
      });
    }

    return ok(response);
  });

  return txResponse;
};

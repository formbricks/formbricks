import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { type TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseWithQuotaFull } from "@formbricks/types/quota";
import { TResponse, type TResponseChoiceIds, ZResponseInput } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TClientResponseCreateContext,
  buildClientResponse,
  createResponseWithQuotaEvaluation as createClientResponseWithQuotaEvaluation,
} from "@/app/api/client/[workspaceId]/responses/lib/response";
import { handleClientResponseCreateError } from "@/app/api/client/[workspaceId]/responses/lib/response-error";
import { responseSelection } from "@/app/api/v1/client/[workspaceId]/responses/lib/response";
import { buildPrismaResponseData as buildV1PrismaResponseData } from "@/app/api/v1/lib/utils";
import { TResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { assertDisplayOwnership } from "@/lib/display/service";
import { getOrganization } from "@/lib/organization/service";
import { validateCollectedChoiceIds } from "@/lib/response/choice-provenance";
import { withoutNotShownAnswers } from "@/lib/response/not-shown-answers";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { validateInputs } from "@/lib/utils/validate";
import { getRespondentSaveColumns } from "@/modules/finish-later/lib/respondent-save";
import { recordSurveyInviteProgress } from "@/modules/survey-invites/lib/link";
import { claimSurveyInviteForCreate } from "@/modules/survey-invites/lib/response-writes";
import { getContact } from "./contact";

export const createResponseWithQuotaEvaluation = async (
  responseInput: TResponseInputV2,
  ingestFlags?: readonly TIngestFlag[],
  // The full survey the route already loaded, so quota evaluation doesn't read it again (ENG-7972).
  loadedSurvey?: TSurvey
): Promise<TResponseWithQuotaFull> => {
  return await createClientResponseWithQuotaEvaluation(
    responseInput,
    { resolveContext: resolveCreateResponseContext, createResponse },
    ingestFlags,
    undefined,
    loadedSurvey
  );
};

/** The reads a create needs, made before its transaction opens — see `TClientResponseCreateContext`. */
export const resolveCreateResponseContext = async ({
  workspaceId,
  contactId,
}: Pick<TResponseInputV2, "workspaceId" | "contactId">): Promise<TClientResponseCreateContext> => {
  try {
    const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
    const organization = await getOrganization(organizationId);
    if (!organization) {
      throw new ResourceNotFoundError("Organization", null);
    }

    const contact: { id: string; attributes: TContactAttributes } | null = contactId
      ? await getContact(contactId, workspaceId)
      : null;
    return { contact };
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

const buildPrismaResponseData = (
  responseInput: TResponseInputV2,
  contact: { id: string; attributes: TContactAttributes } | null,
  ttc: Record<string, number>,
  ingestFlags?: readonly TIngestFlag[],
  choiceIds?: TResponseChoiceIds
): Prisma.ResponseCreateInput => {
  // Reuses the v1 builder but drops caller-supplied timestamps: unlike the v1 management create,
  // the public client create must not let respondents backdate responses
  return {
    ...buildV1PrismaResponseData(responseInput, contact, ttc, ingestFlags, choiceIds),
    createdAt: undefined,
    updatedAt: undefined,
  };
};

export const createResponse = async (
  responseInput: TResponseInputV2,
  { contact }: TClientResponseCreateContext,
  tx?: Prisma.TransactionClient,
  ingestFlags?: readonly TIngestFlag[]
): Promise<TResponse> => {
  validateInputs([responseInput, ZResponseInput]);

  const { workspaceId, contactId, finished, ttc: initialTtc } = responseInput;

  try {
    const ttc = initialTtc && finished ? calculateTtcTotal(initialTtc) : (initialTtc ?? {});

    if (responseInput.displayId) {
      await assertDisplayOwnership(
        responseInput.displayId,
        workspaceId,
        responseInput.surveyId,
        contactId ?? null,
        tx
      );
    }

    const prismaClient = tx ?? prisma;
    // ENG-6936: an answer to anything the not-shown record lists is not stored, as on an update.
    const data = await withoutNotShownAnswers(
      prismaClient,
      responseInput.surveyId,
      responseInput.notShown,
      responseInput.data
    );

    const choiceIds = await validateCollectedChoiceIds(
      prismaClient,
      responseInput.surveyId,
      data,
      responseInput.choiceIds
    );

    const prismaData = buildPrismaResponseData(
      { ...responseInput, data },
      contact,
      ttc,
      ingestFlags,
      choiceIds
    );

    // A response through an invite link (ADR 0094): decided again under the invite's lock, tied to it,
    // and the invite's timestamps written in this same transaction.
    const { surveyInvite } = responseInput;
    if (surveyInvite) {
      if (!tx) throw new Error("A response tied to a survey invite is created inside a transaction");
      await claimSurveyInviteForCreate(tx, surveyInvite);
    }

    const responsePrisma = await prismaClient.response.create({
      data: {
        ...prismaData,
        ...(surveyInvite && { invite: { connect: { id: surveyInvite.inviteId } } }),
        // Set by the route to the distribution it checked (ADR 0113).
        ...(responseInput.distributionId && {
          distribution: { connect: { id: responseInput.distributionId } },
        }),
        ...getRespondentSaveColumns(responseInput.respondentSave),
      },
      select: responseSelection,
    });

    if (surveyInvite && tx)
      await recordSurveyInviteProgress(tx, surveyInvite.inviteId, responsePrisma.finished);

    return buildClientResponse(responsePrisma, contact);
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

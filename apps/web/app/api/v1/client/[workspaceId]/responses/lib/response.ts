import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { type TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseWithQuotaFull } from "@formbricks/types/quota";
import {
  TClientResponseInput,
  TResponse,
  TResponseInput,
  ZClientResponseInput,
} from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TClientResponseCreateContext,
  type TCreateResponseTxContext,
  buildClientResponse,
  createResponseWithQuotaEvaluation as createClientResponseWithQuotaEvaluation,
} from "@/app/api/client/[workspaceId]/responses/lib/response";
import { handleClientResponseCreateError } from "@/app/api/client/[workspaceId]/responses/lib/response-error";
import { buildPrismaResponseData } from "@/app/api/v1/lib/utils";
import { assertDisplayOwnership } from "@/lib/display/service";
import { getOrganization } from "@/lib/organization/service";
import { validateCollectedChoiceIds } from "@/lib/response/choice-provenance";
import { withoutNotShownAnswers } from "@/lib/response/not-shown-answers";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { validateInputs } from "@/lib/utils/validate";
import { type TRespondentSave, getRespondentSaveColumns } from "@/modules/finish-later/lib/respondent-save";
import { getContactByUserId } from "./contact";

/** The parsed input plus what the route stores for Finish later, which no input names. */
type TClientResponseCreateInput = TClientResponseInput & { respondentSave?: TRespondentSave };

export const responseSelection = {
  id: true,
  createdAt: true,
  updatedAt: true,
  surveyId: true,
  finished: true,
  data: true,
  meta: true,
  ttc: true,
  variables: true,
  contactAttributes: true,
  singleUseId: true,
  language: true,
  outcome: true,
  displayId: true,
  endingId: true,
  contact: {
    select: {
      id: true,
      attributes: {
        select: { attributeKey: true, value: true },
      },
    },
  },
  tags: {
    select: {
      tag: {
        select: {
          id: true,
          createdAt: true,
          updatedAt: true,
          name: true,
          workspaceId: true,
        },
      },
    },
  },
} satisfies Prisma.ResponseSelect;

export const createResponseWithQuotaEvaluation = async (
  responseInput: TClientResponseCreateInput,
  ingestFlags?: readonly TIngestFlag[],
  // Optional caller-owned transaction — see the comment on the client helper this delegates to.
  txContext?: TCreateResponseTxContext,
  // The full survey the route already loaded, so quota evaluation doesn't read it again.
  loadedSurvey?: TSurvey
): Promise<TResponseWithQuotaFull> => {
  return await createClientResponseWithQuotaEvaluation(
    responseInput,
    { resolveContext: resolveCreateResponseContext, createResponse },
    ingestFlags,
    txContext,
    loadedSurvey
  );
};

/** The reads a create needs, made before its transaction opens — see `TClientResponseCreateContext`. */
export const resolveCreateResponseContext = async ({
  workspaceId,
  userId,
}: Pick<TResponseInput, "workspaceId" | "userId">): Promise<TClientResponseCreateContext> => {
  try {
    const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
    const organization = await getOrganization(organizationId);
    if (!organization) {
      throw new ResourceNotFoundError("Organization", organizationId);
    }

    const contact: { id: string; attributes: TContactAttributes } | null = userId
      ? await getContactByUserId(workspaceId, userId)
      : null;
    return { contact };
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

export const createResponse = async (
  responseInput: TClientResponseCreateInput,
  { contact }: TClientResponseCreateContext,
  tx: Prisma.TransactionClient,
  ingestFlags?: readonly TIngestFlag[]
): Promise<TResponse> => {
  validateInputs([responseInput, ZClientResponseInput]);

  const { workspaceId, finished, ttc: initialTtc } = responseInput;

  try {
    const ttc = initialTtc && finished ? calculateTtcTotal(initialTtc) : (initialTtc ?? {});

    if (responseInput.displayId) {
      await assertDisplayOwnership(
        responseInput.displayId,
        workspaceId,
        responseInput.surveyId,
        contact?.id ?? null,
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
      { ...responseInput, data, createdAt: undefined, updatedAt: undefined },
      contact,
      ttc,
      ingestFlags,
      choiceIds
    );

    const responsePrisma = await prismaClient.response.create({
      data: {
        ...prismaData,
        // Set by the route to the distribution it checked (ADR 0113).
        ...(responseInput.distributionId && {
          distribution: { connect: { id: responseInput.distributionId } },
        }),
        ...getRespondentSaveColumns(responseInput.respondentSave),
      },
      select: responseSelection,
    });

    return buildClientResponse(responsePrisma, contact);
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

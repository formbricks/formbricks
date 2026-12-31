import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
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
import { buildResponseColumns } from "@/app/api/v1/lib/utils";
import { assertDisplayOwnership } from "@/lib/display/service";
import { getOrganization } from "@/lib/organization/service";
import { validateCollectedChoiceIds } from "@/lib/response/choice-provenance";
import { withoutNotShownAnswers } from "@/lib/response/not-shown-answers";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import type { TResolvedClientWorkspace } from "@/lib/utils/resolve-client-id";
import { validateInputs } from "@/lib/utils/validate";
import { type TRespondentSave, getRespondentSaveColumns } from "@/modules/finish-later/lib/respondent-save";
import { getContactByUserId, hasCurrentContactDirectory } from "./contact";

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

// Present only on the public route. A null contact is a completed lookup with no match.
type TLoadedResponseData = {
  workspace: TResolvedClientWorkspace;
  userId: TResponseInput["userId"];
  contact: TClientResponseCreateContext["contact"] | undefined;
};

export const createResponseWithQuotaEvaluation = async (
  responseInput: TClientResponseCreateInput,
  ingestFlags?: readonly TIngestFlag[],
  // Optional caller-owned transaction — see the comment on the client helper this delegates to.
  txContext?: TCreateResponseTxContext,
  // The full survey the route already loaded, so quota evaluation doesn't read it again.
  loadedSurvey?: TSurvey,
  loaded?: TLoadedResponseData
): Promise<TResponseWithQuotaFull> => {
  return await createClientResponseWithQuotaEvaluation(
    responseInput,
    { resolveContext: (input) => resolveCreateResponseContext(input, loaded), createResponse },
    ingestFlags,
    txContext,
    loadedSurvey
  );
};

/** The reads a create needs, made before its transaction opens — see `TClientResponseCreateContext`. */
export const resolveCreateResponseContext = async (
  { workspaceId, userId }: Pick<TResponseInput, "workspaceId" | "userId">,
  loaded?: TLoadedResponseData
): Promise<TClientResponseCreateContext> => {
  try {
    // The workspace's required organization FK already established existence for this request.
    const matching = loaded?.workspace.id === workspaceId && loaded.userId === userId ? loaded : undefined;
    if (!matching) {
      const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
      const organization = await getOrganization(organizationId);
      if (!organization) {
        throw new ResourceNotFoundError("Organization", organizationId);
      }
    }
    if (matching?.contact !== undefined) return { contact: matching.contact, workspace: matching.workspace };
    const contact = userId ? await getContactByUserId(matching?.workspace ?? workspaceId, userId) : null;
    return { contact, workspace: matching?.workspace };
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

export const createResponse = async (
  responseInput: TClientResponseCreateInput,
  { contact: loadedContact, workspace }: TClientResponseCreateContext,
  tx: Prisma.TransactionClient,
  ingestFlags?: readonly TIngestFlag[]
): Promise<TResponse> => {
  validateInputs([responseInput, ZClientResponseInput]);

  const { workspaceId, finished, ttc: initialTtc } = responseInput;

  try {
    // A directory can be unlinked while reCAPTCHA is running. Recheck membership under
    // the write lock before linking a contact or copying any of its attributes (ADR 0063).
    let contact = loadedContact;
    if (contact && workspace && !(await hasCurrentContactDirectory(workspace, tx))) {
      contact = null;
    }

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

    const prismaData = buildResponseColumns(
      { ...responseInput, data, createdAt: undefined, updatedAt: undefined },
      contact,
      ttc,
      ingestFlags,
      choiceIds
    );

    const responsePrisma = await prismaClient.response.create({
      data: {
        ...prismaData,
        // IDs checked above or by the route (ADR 0113). Scalar FKs avoid Prisma re-reading
        // every connected record, including the contact we already have.
        surveyId: responseInput.surveyId,
        displayId: responseInput.displayId === "" ? undefined : responseInput.displayId,
        contactId: contact?.id,
        distributionId: responseInput.distributionId,
        ...getRespondentSaveColumns(responseInput.respondentSave),
      },
      select: responseSelection,
    });

    return buildClientResponse(responsePrisma, contact);
  } catch (error) {
    return handleClientResponseCreateError(error);
  }
};

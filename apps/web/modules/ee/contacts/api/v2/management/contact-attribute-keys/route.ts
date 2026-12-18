import { NextRequest } from "next/server";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { responses } from "@/modules/api/v2/lib/response";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { getAuthorizedApiKeyWorkspaceIds } from "@/modules/api/v2/management/lib/authorized-workspace-ids";
import { resolveBodyIdsV2 } from "@/modules/api/v2/management/lib/workspace-resolver";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import {
  createContactAttributeKey,
  getContactAttributeKeys,
} from "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/lib/contact-attribute-key";
import {
  ZContactAttributeKeyCreateInput,
  ZGetContactAttributeKeysFilter,
} from "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/types/contact-attribute-keys";
import {
  checkContactDirectoryApiV2,
  checkContactsEnabledApiV2,
} from "@/modules/ee/license-check/lib/contacts-api-guard";

export const GET = async (request: NextRequest) =>
  authenticatedApiClient({
    request,
    schemas: {
      query: ZGetContactAttributeKeysFilter,
    },
    handler: async ({ authentication, parsedInput }) => {
      const { query } = parsedInput;

      const contactsNotEnabledError = await checkContactsEnabledApiV2(authentication.organizationId);
      if (contactsNotEnabledError) {
        return handleApiError(request, contactsNotEnabledError);
      }

      const workspaceIds = await getAuthorizedApiKeyWorkspaceIds(authentication);

      const res = await getContactAttributeKeys(workspaceIds, query);

      if (!res.ok) {
        return handleApiError(request, res.error as ApiErrorResponseV2);
      }

      return responses.successResponse(res.data);
    },
  });

export const POST = async (request: NextRequest) =>
  authenticatedApiClient({
    request,
    schemas: {
      body: ZContactAttributeKeyCreateInput,
    },
    bodyTransform: async (body, auth) => {
      const resolved = await resolveBodyIdsV2(body, auth, "POST");
      // eslint-disable-next-line typescript/only-throw-error -- the API wrapper turns a thrown error response into its reply
      if (!resolved.ok) throw resolved.error;
      return { ...body, ...resolved.data };
    },
    handler: async ({ authentication, parsedInput, auditLog }) => {
      const { body } = parsedInput;

      const contactsNotEnabledError = await checkContactsEnabledApiV2(authentication.organizationId);
      if (contactsNotEnabledError) {
        return handleApiError(request, contactsNotEnabledError, auditLog);
      }

      // The body's workspace was authorized by `resolveBodyIdsV2` above.
      const directoryResult = await checkContactDirectoryApiV2(body.workspaceId);
      if (!directoryResult.ok) {
        return handleApiError(request, directoryResult.error, auditLog);
      }

      const createContactAttributeKeyResult = await createContactAttributeKey(body);

      if (!createContactAttributeKeyResult.ok) {
        return handleApiError(request, createContactAttributeKeyResult.error, auditLog);
      }

      if (auditLog) {
        auditLog.targetId = createContactAttributeKeyResult.data.id;
        auditLog.newObject = createContactAttributeKeyResult.data;
      }

      return responses.createdResponse(createContactAttributeKeyResult);
    },
    action: "created",
    targetType: "contactAttributeKey",
  });

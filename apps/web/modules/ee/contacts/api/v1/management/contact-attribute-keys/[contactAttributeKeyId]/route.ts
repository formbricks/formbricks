import { logger } from "@formbricks/logger";
import { handleErrorResponse } from "@/app/api/v1/auth";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { responses } from "@/app/lib/api/response";
import { transformErrorToDetails } from "@/app/lib/api/validator";
import { TApiKeyAuthentication, THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { loggableError } from "@/lib/utils/loggable-error";
import { sanitizeUrlForLogging } from "@/lib/utils/logger-helpers";
import { findApiKeyWorkspaceOnDirectory } from "@/modules/ee/contacts/lib/api-key-directory-access";
import {
  ContactAttributeKeyInUseError,
  withCallerWorkspace,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { CONTACTS_API_V1_NOT_ENABLED_MESSAGE } from "@/modules/ee/contacts/lib/contacts-entitlement";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  deleteContactAttributeKey,
  getContactAttributeKey,
  updateContactAttributeKey,
} from "./lib/contact-attribute-key";
import { ZContactAttributeKeyUpdateInput } from "./types/contact-attribute-keys";

async function fetchAndAuthorizeContactAttributeKey(
  attributeKeyId: string,
  authentication: NonNullable<TApiKeyAuthentication>,
  requiredPermission: "GET" | "PUT" | "DELETE"
) {
  // Entitlement first, matching the plural route: without the contacts feature the caller may
  // not interact with attribute keys at all, regardless of workspace permissions.
  const isContactsEnabled = await getIsContactsEnabled(authentication.organizationId);
  if (!isContactsEnabled) {
    return { error: responses.forbiddenResponse(CONTACTS_API_V1_NOT_ENABLED_MESSAGE) };
  }

  const row = await getContactAttributeKey(attributeKeyId);
  if (!row) {
    return { error: responses.notFoundResponse("Attribute Key", attributeKeyId) };
  }

  // A key's own `workspaceId` only records where it was created; access goes through its directory.
  const { directoryId, ...key } = row;
  const workspaceId = await findApiKeyWorkspaceOnDirectory(
    authentication.apiKeyId,
    getWorkspaceAuthorizationActionForMethod(requiredPermission),
    directoryId,
    authentication.workspacePermissions.map((permission) => permission.workspaceId)
  );
  if (!workspaceId) {
    return { error: responses.unauthorizedResponse() };
  }

  return { attributeKey: withCallerWorkspace(key, workspaceId), workspaceId };
}
export const GET = withV1ApiWrapper({
  handler: async ({
    props,
    authentication,
  }: THandlerParams<{ params: Promise<{ contactAttributeKeyId: string }> }>) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const params = await props.params;

      const result = await fetchAndAuthorizeContactAttributeKey(
        params.contactAttributeKeyId,
        authentication,
        "GET"
      );
      if (result.error) {
        return {
          response: result.error,
        };
      }

      return {
        response: responses.successResponse(result.attributeKey),
      };
    } catch (error) {
      return handleErrorResponse(error);
    }
  },
});

export const DELETE = withV1ApiWrapper({
  handler: async ({
    props,
    auditLog,
    authentication,
  }: THandlerParams<{ params: Promise<{ contactAttributeKeyId: string }> }>) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    const params = await props.params;
    if (auditLog) {
      auditLog.targetId = params.contactAttributeKeyId;
    }
    try {
      const result = await fetchAndAuthorizeContactAttributeKey(
        params.contactAttributeKeyId,
        authentication,
        "DELETE"
      );

      if (result.error) {
        return {
          response: result.error,
        };
      }
      if (auditLog) {
        auditLog.oldObject = result.attributeKey;
      }
      if (result.attributeKey.type === "default") {
        return {
          response: responses.badRequestResponse("Default Contact Attribute Keys cannot be deleted"),
        };
      }
      const deletedContactAttributeKey = await deleteContactAttributeKey(
        params.contactAttributeKeyId,
        result.workspaceId
      );
      return {
        response: responses.successResponse(deletedContactAttributeKey),
      };
    } catch (error) {
      // ENG-7746: a segment of the directory names the key, so deleting it would leave the segment's
      // filters naming a gone key and silently change who they match.
      if (error instanceof ContactAttributeKeyInUseError) {
        return { response: responses.conflictResponse(error.message) };
      }
      return handleErrorResponse(error);
    }
  },
  action: "deleted",
  targetType: "contactAttributeKey",
});

export const PUT = withV1ApiWrapper({
  handler: async ({
    req,
    props,
    auditLog,
    authentication,
  }: THandlerParams<{ params: Promise<{ contactAttributeKeyId: string }> }>) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    const params = await props.params;
    if (auditLog) {
      auditLog.targetId = params.contactAttributeKeyId;
    }
    try {
      const result = await fetchAndAuthorizeContactAttributeKey(
        params.contactAttributeKeyId,
        authentication,
        "PUT"
      );
      if (result.error) {
        return {
          response: result.error,
        };
      }
      if (auditLog) {
        auditLog.oldObject = result.attributeKey;
      }

      let contactAttributeKeyUpdate;
      try {
        contactAttributeKeyUpdate = await parseJsonBodyWithLimit(req);
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          return {
            response: responses.payloadTooLargeResponse("Payload Too Large", { error: error.message }),
          };
        }

        logger.error(
          { ...loggableError(error), url: sanitizeUrlForLogging(req.url) },
          "Error parsing JSON input"
        );
        return {
          response: responses.badRequestResponse("Malformed JSON input, please check your request body"),
        };
      }

      const inputValidation = ZContactAttributeKeyUpdateInput.safeParse(contactAttributeKeyUpdate);
      if (!inputValidation.success) {
        return {
          response: responses.badRequestResponse(
            "Fields are missing or incorrectly formatted",
            transformErrorToDetails(inputValidation.error)
          ),
        };
      }
      const updatedAttributeClass = await updateContactAttributeKey(
        params.contactAttributeKeyId,
        result.workspaceId,
        inputValidation.data
      );
      if (updatedAttributeClass) {
        if (auditLog) {
          auditLog.newObject = updatedAttributeClass;
        }
        return {
          response: responses.successResponse(updatedAttributeClass),
        };
      }
      return {
        response: responses.internalServerErrorResponse(
          "Some error occurred while updating contact attribute key"
        ),
      };
    } catch (error) {
      return handleErrorResponse(error);
    }
  },
  action: "updated",
  targetType: "contactAttributeKey",
});

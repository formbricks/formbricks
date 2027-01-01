import { logger } from "@formbricks/logger";
import { parseV1Pagination } from "@/app/api/v1/management/lib/pagination";
import { resolveBodyIds } from "@/app/api/v1/management/lib/workspace-resolver";
import { handleApiError } from "@/app/lib/api/handle-api-error";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { responses } from "@/app/lib/api/response";
import { transformErrorToDetails } from "@/app/lib/api/validator";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { getRequestSearchParams } from "@/lib/request-scope/path";
import { loggableError } from "@/lib/utils/loggable-error";
import { sanitizeUrlForLogging } from "@/lib/utils/logger-helpers";
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { CONTACTS_API_V1_NOT_ENABLED_MESSAGE } from "@/modules/ee/contacts/lib/contacts-entitlement";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { ZContactAttributeKeyCreateInput } from "./[contactAttributeKeyId]/types/contact-attribute-keys";
import { createContactAttributeKey, getContactAttributeKeys } from "./lib/contact-attribute-keys";

export const GET = withV1ApiWrapper({
  handler: async ({ req, authentication }) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const isContactsEnabled = await getIsContactsEnabled(authentication.organizationId);
      if (!isContactsEnabled) {
        return {
          response: responses.forbiddenResponse(CONTACTS_API_V1_NOT_ENABLED_MESSAGE),
        };
      }

      const { limit, offset } = parseV1Pagination(getRequestSearchParams(req));
      const workspaceIds = [
        ...new Set(authentication.workspacePermissions.map((permission) => permission.workspaceId)),
      ];

      const contactAttributeKeys = await getContactAttributeKeys(workspaceIds, limit, offset);

      return {
        response: responses.successResponse(contactAttributeKeys),
      };
    } catch (error) {
      // Shared v1 boundary: domain 4xx messages surface, anything else (a DatabaseError wrapping a raw
      // Prisma or Postgres message included) answers with a generic 500 and is logged server-side.
      return handleApiError(error);
    }
  },
});

export const POST = withV1ApiWrapper({
  handler: async ({ req, auditLog, authentication }: THandlerParams) => {
    if (!authentication || !("apiKeyId" in authentication)) {
      return { response: responses.notAuthenticatedResponse() };
    }

    try {
      const isContactsEnabled = await getIsContactsEnabled(authentication.organizationId);
      if (!isContactsEnabled) {
        return {
          response: responses.forbiddenResponse(CONTACTS_API_V1_NOT_ENABLED_MESSAGE),
        };
      }

      let contactAttributeKeyInput;
      try {
        contactAttributeKeyInput = await parseJsonBodyWithLimit<Record<string, unknown>>(req);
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

      // Accept workspaceId as alternative to environmentId — resolve to production environment
      const resolved = await resolveBodyIds(contactAttributeKeyInput, authentication, "POST");
      if (!resolved.ok) return { response: resolved.response };

      const inputValidation = ZContactAttributeKeyCreateInput.safeParse(resolved.body);

      if (!inputValidation.success) {
        return {
          response: responses.badRequestResponse(
            "Fields are missing or incorrectly formatted",
            transformErrorToDetails(inputValidation.error),
            true
          ),
        };
      }
      if (
        !resolved.alreadyAuthorized &&
        !(await can(
          { type: "apiKey", id: authentication.apiKeyId },
          getWorkspaceAuthorizationActionForMethod("POST"),
          { type: "workspace", id: inputValidation.data.workspaceId }
        ))
      ) {
        return { response: responses.unauthorizedResponse() };
      }

      // No directory, nowhere to put the key: a 403 with the decision 13 message, through handleApiError.
      await requireWorkspaceContactDirectory(inputValidation.data.workspaceId);

      const contactAttributeKey = await createContactAttributeKey(
        inputValidation.data.workspaceId,
        inputValidation.data
      );

      if (!contactAttributeKey) {
        return {
          response: responses.internalServerErrorResponse("Failed creating attribute class"),
        };
      }
      if (auditLog) {
        auditLog.targetId = contactAttributeKey.id;
        auditLog.newObject = contactAttributeKey;
      }

      return {
        response: responses.successResponse(contactAttributeKey),
      };
    } catch (error) {
      // Shared v1 boundary: domain 4xx messages surface, anything else (a DatabaseError wrapping a raw
      // Prisma or Postgres message included) answers with a generic 500 and is logged server-side.
      return handleApiError(error);
    }
  },
  action: "created",
  targetType: "contactAttributeKey",
});

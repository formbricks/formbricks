import { Result, err, ok } from "@formbricks/types/error-handlers";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { readAttributeValue } from "@/modules/ee/contacts/lib/attribute-storage";
import {
  ContactDirectoryMissingError,
  type TWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  type TDirectoryContactWriteRefusal,
  createDirectoryContact,
} from "@/modules/ee/contacts/lib/directory-contact-writes";
import { TContactCreateRequest, TContactResponse } from "@/modules/ee/contacts/types/contact-api-requests";

/** A refusal of the shared create, in the error shapes this route has always answered with. */
const toApiError = (refusal: TDirectoryContactWriteRefusal): ApiErrorResponseV2 => {
  const { reason } = refusal;
  switch (reason) {
    case "identity_required":
      return {
        type: "bad_request",
        details: [{ field: "attributes", issue: `${refusal.key} attribute is required` }],
      };
    case "identity_too_long":
      return {
        type: "bad_request",
        details: [{ field: `attributes.${refusal.key}`, issue: refusal.message }],
      };
    case "value_taken":
      return {
        type: "conflict",
        details: [{ field: refusal.key, issue: `contact with this ${refusal.key} already exists` }],
      };
    case "unknown_keys":
      return {
        type: "bad_request",
        details: [{ field: "attributes", issue: `attribute keys not found: ${refusal.keys.join(", ")}. ` }],
      };
    case "invalid_values":
      return {
        type: "bad_request",
        details: refusal.issues.map(({ key, message }) => ({ field: `attributes.${key}`, issue: message })),
      };
    case "contact_not_found":
    case "stale":
      return { type: "internal_server_error", details: [{ field: "contact", issue: refusal.reason }] };
  }
  throw new Error("Unhandled contact write refusal", { cause: reason satisfies never });
};

/**
 * Creates a contact in `directory`, from the request's workspace, under the rules every contact create
 * shares (`createDirectoryContact`): the directory's matching key (`email` or `userId`) is required and,
 * like the other of the two keys when given, must not belong to another contact of the directory; every
 * key must exist. Values are all text here, so each is stored in its key's columns where it converts.
 */
export const createContact = async (
  contactData: TContactCreateRequest,
  directory: TWorkspaceContactDirectory
): Promise<Result<TContactResponse, ApiErrorResponseV2>> => {
  const { workspaceId, attributes } = contactData;

  if (!workspaceId) {
    return err({
      type: "bad_request",
      details: [{ field: "workspaceId", issue: "workspaceId must be provided" }],
    });
  }

  try {
    const result = await createDirectoryContact({
      directory,
      workspaceId,
      attributes,
      mode: "lenient",
      read: (tx, contactId) =>
        tx.contact.findUniqueOrThrow({
          where: { id: contactId },
          select: {
            id: true,
            createdAt: true,
            attributes: {
              select: {
                value: true,
                valueNumber: true,
                valueDate: true,
                attributeKey: { select: { key: true, dataType: true } },
              },
            },
          },
        }),
    });
    if (!result.ok) return err(toApiError(result.refusal));

    // Format the response with flattened attributes, resolving from typed columns
    const flattenedAttributes: Record<string, string> = {};
    result.data.attributes.forEach((attr) => {
      flattenedAttributes[attr.attributeKey.key] = readAttributeValue(attr, attr.attributeKey.dataType);
    });

    return ok({
      id: result.data.id,
      createdAt: result.data.createdAt,
      workspaceId,
      attributes: flattenedAttributes,
    });
  } catch (error) {
    if (error instanceof ContactDirectoryMissingError) {
      return err({ type: "forbidden", details: [{ field: "workspaceId", issue: error.message }] });
    }
    return err({
      type: "internal_server_error",
      details: [
        { field: "contact", issue: error instanceof Error ? error.message : "Unknown error occurred" },
      ],
    });
  }
};

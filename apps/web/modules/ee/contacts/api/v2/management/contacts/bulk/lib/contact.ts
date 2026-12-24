import { logger } from "@formbricks/logger";
import { Result, err, ok } from "@formbricks/types/error-handlers";
import { loggableError } from "@/lib/utils/loggable-error";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { getReservedFutureDefaultAttributeKeyIssue } from "@/modules/ee/contacts/lib/attribute-key-policy";
import {
  ContactDirectoryMissingError,
  type TWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  type TBulkContactRefusal,
  type TBulkContactValueIssue,
  upsertDirectoryContactsBulk,
} from "@/modules/ee/contacts/lib/directory-contact-bulk-upsert";
import { TContactBulkUploadContact } from "@/modules/ee/contacts/types/contact-api-requests";

/** A human-readable error for values an existing key's type can't store. */
const invalidValuesIssue = ({ key, dataType, values }: TBulkContactValueIssue): string => {
  const sampleInvalid = values
    .slice(0, 3)
    .map(({ value }) => value)
    .join(", ");
  const additionalCount = values.length - 3;
  const suffix = additionalCount > 0 ? ` (and ${additionalCount.toString()} more)` : "";
  return `Attribute "${key}" is typed as "${dataType}" but received invalid values: ${sampleInvalid}${suffix}`;
};

/** A refusal of the shared bulk write, as this API has always answered it. */
const refusalError = (refusal: TBulkContactRefusal): ApiErrorResponseV2 => {
  const { reason } = refusal;
  switch (reason) {
    case "identity_too_long":
      return {
        type: "bad_request",
        details: [{ field: "contacts", issue: `${refusal.message} for contact at index ${refusal.index}` }],
      };
    case "invalid_new_keys":
      return {
        type: "bad_request",
        details: [
          {
            field: "attributes",
            issue: `Invalid attribute key(s): ${refusal.keys.join(", ")}. Keys must only contain lowercase letters, numbers, and underscores, and must start with a letter.`,
          },
        ],
      };
    case "reserved_keys":
      return {
        type: "bad_request",
        details: [{ field: "attributes", issue: getReservedFutureDefaultAttributeKeyIssue(refusal.keys) }],
      };
    case "invalid_values":
      return {
        type: "bad_request",
        details: refusal.issues.map((issue) => ({ field: "attributes", issue: invalidValuesIssue(issue) })),
      };
    // Only when the caller passes `maxAttributeKeys`, which this API doesn't.
    case "too_many_keys":
      return {
        type: "bad_request",
        details: [
          {
            field: "attributes",
            issue: `The contacts add ${refusal.newKeys} attribute keys, past ${refusal.max}`,
          },
        ],
      };
  }
  throw new Error("Unhandled bulk contact refusal", { cause: reason satisfies never });
};

/**
 * Creates or updates contacts of `directory`, as sent from `workspaceId`, through the bulk write the v3
 * API shares (`upsertDirectoryContactsBulk`). A contact matches existing ones by the directory's matching
 * key (`email` or `userId`), which the route has checked is present.
 *
 * The other key (`userId` in an email directory, `email` in a userId one) belongs to one contact too: a
 * contact that would take one another contact holds is skipped, and its index returned in
 * `contactIdxWithConflictingUserIds` (named before userId directories).
 */
export const upsertBulkContacts = async (
  contacts: TContactBulkUploadContact[],
  workspaceId: string,
  directory: TWorkspaceContactDirectory
): Promise<
  Result<
    {
      contactIdxWithConflictingUserIds: number[];
    },
    ApiErrorResponseV2
  >
> => {
  try {
    const result = await upsertDirectoryContactsBulk({ directory, workspaceId, rows: contacts });
    if (!result.ok) return err(refusalError(result.refusal));

    return ok({
      contactIdxWithConflictingUserIds: result.rows.flatMap((row, index) =>
        row.status === "failed" ? [index] : []
      ),
    });
  } catch (error) {
    if (error instanceof ContactDirectoryMissingError) {
      return err({ type: "forbidden", details: [{ field: "workspaceId", issue: error.message }] });
    }
    logger.error(loggableError(error), "Failed to upsert contacts");

    return err({
      type: "internal_server_error",
      details: [{ field: "error", issue: "Failed to upsert contacts" }],
    });
  }
};

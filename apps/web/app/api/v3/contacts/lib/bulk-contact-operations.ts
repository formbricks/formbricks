import "server-only";
import { logger } from "@formbricks/logger";
import type { TV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import {
  type InvalidParam,
  problemBadRequest,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { getReservedFutureDefaultAttributeKeyIssue } from "@/modules/ee/contacts/lib/attribute-key-policy";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  type TBulkContactAudit,
  type TBulkContactRefusal,
  type TBulkContactRow,
  type TBulkContactRowOutcome,
  findBulkContactRowsRefusal,
  upsertDirectoryContactsBulk,
} from "@/modules/ee/contacts/lib/directory-contact-bulk-upsert";
import { getContactIdentityValueIssue } from "@/modules/ee/contacts/types/contact-api-requests";
import {
  type TV3ContactOperationContext,
  authorizeV3ContactWrite as authorize,
  contactOperationFailure as failure,
  invalidContact,
} from "./contact-operation-shared";
import { V3_CONTACTS_BULK_MAX_ROWS } from "./limits";
import type { TV3BulkUpsertContactsBody } from "./write-schemas";

/**
 * The v3 bulk contact upsert (ADR 0096), split from the single-contact operations
 * (`contact-operations.ts`): the same gate, budget and failure mapping, for up to
 * `V3_CONTACTS_BULK_MAX_ROWS` rows in one call.
 */

const VALUE_TAKEN_DETAIL = (key: string) =>
  `Another contact in this contact directory already has this ${key}.`;

type TV3BulkUpsertRow = {
  index: number;
  status: TBulkContactRowOutcome["status"];
  contactId?: string;
  error?: { code: "contact_attribute_value_taken"; detail: string; attribute: "email" | "userId" };
};

const rowParam = (index: number, key: string): string => `contacts.${index}.attributes.${key}`;

/** A bulk row as the shared write takes it: every value as text, the way the v2 upload sends them. */
const toBulkRow = ({ attributes }: TV3BulkUpsertContactsBody["contacts"][number]): TBulkContactRow => ({
  attributes: Object.entries(attributes).map(([key, value]) => ({
    attributeKey: { key },
    value: String(value),
  })),
});

/** Rows whose matching key's value is missing, or an invalid email: every one, named. */
const identityIssues = (
  body: TV3BulkUpsertContactsBody,
  identityKey: TV3ContactDirectoryContents["matchingKey"]
): InvalidParam[] =>
  body.contacts.flatMap(({ attributes }, index) => {
    const value = attributes[identityKey];
    const issue = getContactIdentityValueIssue(identityKey, value);
    if (!issue) return [];
    const missing = value === undefined || value === "";
    return [
      missing
        ? {
            name: rowParam(index, identityKey),
            reason: `The contact directory matches contacts on ${identityKey}, so every row needs a value for it`,
            code: "missing_required_field" as const,
          }
        : { name: rowParam(index, identityKey), reason: issue },
    ];
  });

/** The first row naming each key, which a refusal over that key points at. */
const firstRowOf = (rows: TBulkContactRow[], key: string): number =>
  Math.max(
    0,
    rows.findIndex((row) => row.attributes.some((attr) => attr.attributeKey.key === key))
  );

/** A refusal of the whole batch by the directory's state, as this API answers it. */
const bulkRefusalParams = (refusal: TBulkContactRefusal, rows: TBulkContactRow[]): InvalidParam[] => {
  switch (refusal.reason) {
    case "identity_too_long":
      return [{ name: rowParam(refusal.index, refusal.key), reason: refusal.message }];
    case "invalid_new_keys":
      return refusal.keys.map((key) => ({
        name: rowParam(firstRowOf(rows, key), key),
        reason: `"${key}" is not an attribute key of the contact directory, and a new key must start with a letter and hold only lowercase letters, numbers and underscores`,
      }));
    case "reserved_keys":
      return refusal.keys.map((key) => ({
        name: rowParam(firstRowOf(rows, key), key),
        reason: getReservedFutureDefaultAttributeKeyIssue([key]),
      }));
    case "too_many_keys":
      return [
        {
          name: "contacts",
          reason: `The rows add ${refusal.newKeys} attribute keys, past the ${refusal.max} a contact directory can have`,
          code: "limit_exceeded",
        },
      ];
    case "invalid_values":
      return refusal.issues.flatMap(({ key, dataType, values }) =>
        values.map(({ index }) => ({
          name: rowParam(index, key),
          reason: `The attribute key "${key}" holds ${dataType === "number" ? "numbers" : "ISO 8601 dates"}; this value isn't one`,
        }))
      );
  }
  throw new Error("Unhandled bulk contact refusal", { cause: refusal satisfies never });
};

const toResultRow = (outcome: TBulkContactRowOutcome, index: number): TV3BulkUpsertRow =>
  outcome.status === "failed"
    ? {
        index,
        status: "failed",
        error: {
          code: "contact_attribute_value_taken",
          detail: VALUE_TAKEN_DETAIL(outcome.key),
          attribute: outcome.key,
        },
      }
    : { index, status: outcome.status, contactId: outcome.contactId };

/**
 * The batch's values for the audit, by contact id, before and after, so the audit's diff shows each
 * updated contact's changed keys going from their old value (null: none) to the new one, and each
 * created contact's values as new. Bounded by the row cap.
 */
const auditedContacts = (
  audit: TBulkContactAudit
): {
  oldContacts: Record<string, Record<string, string | null>>;
  newContacts: Record<string, Record<string, string>>;
} => ({
  oldContacts: Object.fromEntries(
    audit.updated.map(({ contactId, changes }) => [
      contactId,
      Object.fromEntries(changes.map(({ key, from }) => [key, from])),
    ])
  ),
  newContacts: Object.fromEntries([
    ...audit.created.map(({ contactId, values }) => [contactId, values] as const),
    ...audit.updated.map(
      ({ contactId, changes }) =>
        [contactId, Object.fromEntries(changes.map(({ key, to }) => [key, to]))] as const
    ),
  ]),
});

/**
 * `PUT /api/v3/contact-directories/{contactDirectoryId}/contacts/bulk`: create or update up to
 * `V3_CONTACTS_BULK_MAX_ROWS` contacts in one transaction, matched as the v2 bulk upload matches them
 * (the shared `upsertDirectoryContactsBulk`), creating missing keys named after themselves, and report
 * each row. A new or changed overlong identity answers 400. These other batch errors answer 422: too many rows, a missing or
 * invalid matching key, a value repeated across rows, then (in the write's transaction) a bad new key,
 * a mistyped value or the directory's key cap. Charged once to the per-workspace write budget. Audited
 * once (`bulkCreated` on the contact directory), before and after, as a single update is: the ids of the
 * contacts created and updated and the rows that failed, each created contact's values, each updated
 * contact's changed keys with their old and new values (read and written in the write's transaction),
 * and the attribute keys the batch created.
 */
export async function bulkUpsertV3Contacts({
  contactDirectoryId,
  body,
  ...context
}: TV3ContactOperationContext & {
  contactDirectoryId: string;
  body: TV3BulkUpsertContactsBody;
}): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    if (body.contacts.length > V3_CONTACTS_BULK_MAX_ROWS) {
      return problemUnprocessableContent(requestId, "Too many contacts in one request", {
        invalid_params: [
          {
            name: "contacts",
            reason: `At most ${V3_CONTACTS_BULK_MAX_ROWS} rows; send the rest in another request`,
            code: "limit_exceeded",
          },
        ],
        instance,
      });
    }

    const identityProblems = identityIssues(body, access.matchingKey);
    if (identityProblems.length > 0) return invalidContact(requestId, instance, identityProblems);

    const rows = body.contacts.map(toBulkRow);
    const repeated = findBulkContactRowsRefusal(rows, access.matchingKey);
    if (repeated) {
      return invalidContact(
        requestId,
        instance,
        repeated.indices.map((index) => ({
          name: rowParam(index, repeated.key),
          // A missing matching key is refused above; kept total for the shared rule.
          ...(repeated.reason === "duplicate_values"
            ? {
                reason: `An earlier row has this ${repeated.key}; each ${repeated.key} can appear in one row only`,
                code: "duplicate_identifier" as const,
              }
            : {
                reason: `Every row needs a value for ${repeated.key}`,
                code: "missing_required_field" as const,
              }),
        }))
      );
    }

    let result: Awaited<ReturnType<typeof upsertDirectoryContactsBulk>>;
    try {
      result = await upsertDirectoryContactsBulk({
        directory: { id: access.contactDirectoryId, matchingKey: access.matchingKey },
        workspaceId: access.workspaceIds[0],
        rows,
        maxAttributeKeys: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT,
      });
    } catch (error) {
      if (error instanceof ContactDirectoryMissingError)
        return problemForbidden(requestId, undefined, instance);
      throw error;
    }
    if (!result.ok) {
      const params = bulkRefusalParams(result.refusal, rows);
      return result.refusal.reason === "identity_too_long"
        ? problemBadRequest(requestId, "Invalid request body", { instance, invalid_params: params })
        : invalidContact(requestId, instance, params);
    }

    const resultRows = result.rows.map((outcome, index) => toResultRow(outcome, index));
    const idsOf = (status: TBulkContactRowOutcome["status"]) =>
      resultRows.flatMap((row) => (row.status === status && row.contactId ? [row.contactId] : []));
    const created = idsOf("created");
    const updated = idsOf("updated");
    const failed = resultRows.filter((row) => row.status === "failed").map((row) => row.index);

    if (auditLog) {
      auditLog.organizationId = access.organizationId;
      auditLog.targetId = access.contactDirectoryId;
      const { oldContacts, newContacts } = auditedContacts(result.audit);
      auditLog.oldObject = { contactDirectoryId: access.contactDirectoryId, contacts: oldContacts };
      auditLog.newObject = {
        contactDirectoryId: access.contactDirectoryId,
        createdContactIds: created,
        updatedContactIds: updated,
        failedRows: failed,
        createdAttributeKeys: result.audit.createdKeys,
        contacts: newContacts,
      };
    }

    return successResponse(
      {
        summary: { created: created.length, updated: updated.length, failed: failed.length },
        rows: resultRows,
      },
      { requestId }
    );
  } catch (error) {
    return failure(error, "bulkUpsert", context, log);
  }
}

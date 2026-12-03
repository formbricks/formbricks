import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import {
  type TV3ContactDirectoryContents,
  type TV3ContactDirectoryContentsAccessLevel,
  requireV3ContactDirectoryContentsWrite,
} from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { getReservedFutureDefaultAttributeKeyIssue } from "@/modules/ee/contacts/lib/attribute-key-policy";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  CONTACT_IN_SHARED_DIRECTORY_MESSAGE,
  ContactInSharedDirectoryError,
  deleteContactOfWorkspace,
} from "@/modules/ee/contacts/lib/contacts";
import {
  type TBulkContactRefusal,
  type TBulkContactRow,
  type TBulkContactRowOutcome,
  findBulkContactRowsRefusal,
  upsertDirectoryContactsBulk,
} from "@/modules/ee/contacts/lib/directory-contact-bulk-upsert";
import {
  type TDirectoryContactWriteRefusal,
  type TDirectoryContactWriteResult,
  createDirectoryContact,
  updateDirectoryContact,
} from "@/modules/ee/contacts/lib/directory-contact-writes";
import { getContactIdentityValueIssue } from "@/modules/ee/contacts/types/contact";
import { type TV3ContactResource, V3_CONTACT_SELECT, serializeV3Contact } from "../serializers";
import { V3_CONTACTS_BULK_MAX_ROWS } from "./limits";
import type { TV3BulkUpsertContactsBody, TV3CreateContactBody, TV3PatchContactBody } from "./write-schemas";

/**
 * The v3 contact operations: create, get, update and delete a contact of a contact directory, and bulk
 * upsert its contacts (ADR 0065). The REST routes and the MCP tools both call them, so every outcome is a `Response`.
 *
 * Order, for every operation: the directory-contents gate (`requireV3ContactDirectoryContents`: read or
 * write on any workspace linked to the directory, then the Contacts licence), then, for a write, the
 * per-workspace contact write budget the app charges (`actions.stateMutation`, on the linked workspace the
 * write goes through, so the API can't get round the app's limit), then the data. An unknown directory,
 * one the caller can't reach and a contact of another directory all answer the same 403.
 *
 * The matching and uniqueness rules are the ones every contact write shares (`directory-contact-writes`,
 * which the v2 management API's create calls too, and `directory-contact-bulk-upsert`, which its bulk
 * upload calls); the delete is the app's (`deleteContactOfWorkspace`),
 * with its shared-directory refusal answered 409.
 */

export type TV3ContactOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TContactAddress = { contactDirectoryId: string; contactId: string };

const readContact = (directoryId: string, contactId: string) =>
  prisma.contact.findFirst({ where: { id: contactId, directoryId }, select: V3_CONTACT_SELECT });

/** The contact as a write holding its lock reads it, for the audit trail. */
const readLockedContact = (tx: Prisma.TransactionClient, contactId: string) =>
  tx.contact.findUnique({ where: { id: contactId }, select: V3_CONTACT_SELECT });

const recordAudit = (
  auditLog: TV3AuditLog | undefined,
  organizationId: string,
  targetId: string,
  objects: { oldObject?: TV3ContactResource; newObject?: TV3ContactResource }
): void => {
  if (!auditLog) return;
  auditLog.organizationId = organizationId;
  auditLog.targetId = targetId;
  if (objects.oldObject !== undefined) auditLog.oldObject = objects.oldObject;
  if (objects.newObject !== undefined) auditLog.newObject = objects.newObject;
};

/** The gate, and for a write the per-workspace budget (`requireV3ContactDirectoryContentsWrite`). */
const authorize = (
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  { authentication, requestId, instance }: TV3ContactOperationContext
): Promise<Response | TV3ContactDirectoryContents> =>
  requireV3ContactDirectoryContentsWrite(authentication, contactDirectoryId, level, requestId, instance);

const attributeParam = (key: string): string => `attributes.${key}`;

const invalidContact = (requestId: string, instance: string, invalidParams: InvalidParam[]): Response =>
  problemUnprocessableContent(requestId, "The contact failed validation", {
    invalid_params: invalidParams,
    instance,
  });

/** A refusal of the shared write, as this API answers it. */
const refusalResponse = (
  refusal: TDirectoryContactWriteRefusal,
  { requestId, instance }: TV3ContactOperationContext,
  expectedUpdatedAt: string | undefined
): Response => {
  switch (refusal.reason) {
    case "identity_required":
      return invalidContact(requestId, instance, [
        {
          name: attributeParam(refusal.key),
          reason: `The contact directory matches contacts on ${refusal.key}, so every contact needs a value for it`,
          code: "missing_required_field",
        },
      ]);
    case "value_taken":
      return problemConflict(
        requestId,
        `Another contact in this contact directory already has this ${refusal.key}.`,
        instance,
        { code: "contact_attribute_value_taken", details: { attribute: refusal.key } }
      );
    case "unknown_keys":
      return invalidContact(
        requestId,
        instance,
        refusal.keys.map((key) => ({
          name: attributeParam(key),
          reason: `The contact directory has no attribute key "${key}"; create it first`,
          code: "invalid_reference",
        }))
      );
    case "invalid_values":
      return invalidContact(
        requestId,
        instance,
        refusal.issues.map(({ key, message }) => ({ name: attributeParam(key), reason: message }))
      );
    case "contact_not_found":
      return problemForbidden(requestId, undefined, instance);
    case "stale": {
      const currentUpdatedAt = refusal.currentUpdatedAt.toISOString();
      return problemConflict(
        requestId,
        `The contact changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the contact and retry.`,
        instance,
        { details: { expectedUpdatedAt, currentUpdatedAt } }
      );
    }
  }
};

/** An identity value the write would set that the directory's rule refuses (an invalid email), or null. */
const identityValueProblem = (
  access: TV3ContactDirectoryContents,
  attributes: Record<string, unknown>,
  context: TV3ContactOperationContext
): Response | null => {
  const key = access.matchingKey;
  const value = attributes[key];
  // A missing or empty identity is the shared write's refusal (create) or a removal (update).
  if (value === undefined || value === null || value === "") return null;
  const issue = getContactIdentityValueIssue(key, value);
  return issue
    ? invalidContact(context.requestId, context.instance, [{ name: attributeParam(key), reason: issue }])
    : null;
};

/** Runs a shared write; the workspace leaving the directory meanwhile answers the uniform 403. */
const runWrite = async <T>(
  write: () => Promise<TDirectoryContactWriteResult<T>>,
  { requestId, instance }: TV3ContactOperationContext
): Promise<Response | { data: T } | { refusal: TDirectoryContactWriteRefusal }> => {
  try {
    const result = await write();
    return result.ok ? { data: result.data } : { refusal: result.refusal };
  } catch (error) {
    if (error instanceof ContactDirectoryMissingError)
      return problemForbidden(requestId, undefined, instance);
    throw error;
  }
};

/** Anything unexpected, mapped (and logged) the way every v3 operation maps it. */
const failure = (
  error: unknown,
  operation: string,
  { requestId, instance }: TV3ContactOperationContext,
  log: ReturnType<typeof logger.withContext>
): Response => mapV3ThrownError(error, { log, requestId, instance, operation: `contacts.${operation}` });

/**
 * `POST /api/v3/contact-directories/{contactDirectoryId}/contacts`: create a contact from its attribute
 * values. Audited as `created`, with the contact as stored.
 */
export async function createV3Contact({
  contactDirectoryId,
  body,
  ...context
}: TV3ContactOperationContext & {
  contactDirectoryId: string;
  body: TV3CreateContactBody;
}): Promise<Response> {
  const { requestId, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    const invalidIdentity = identityValueProblem(access, body.attributes, context);
    if (invalidIdentity) return invalidIdentity;

    const result = await runWrite(
      () =>
        createDirectoryContact({
          directory: { id: access.contactDirectoryId, matchingKey: access.matchingKey },
          workspaceId: access.workspaceIds[0],
          attributes: body.attributes,
          mode: "strict",
          read: (tx, contactId) =>
            tx.contact.findUniqueOrThrow({ where: { id: contactId }, select: V3_CONTACT_SELECT }),
        }),
      context
    );
    if (result instanceof Response) return result;
    if ("refusal" in result) return refusalResponse(result.refusal, context, undefined);

    const resource = serializeV3Contact(result.data);
    recordAudit(auditLog, access.organizationId, resource.id, { newObject: resource });
    return createdResponse(resource, {
      location: `/api/v3/contact-directories/${access.contactDirectoryId}/contacts/${resource.id}`,
      requestId,
    });
  } catch (error) {
    return failure(error, "create", context, log);
  }
}

/** `GET /api/v3/contact-directories/{contactDirectoryId}/contacts/{contactId}`: one contact. */
export async function getV3Contact({
  contactDirectoryId,
  contactId,
  ...context
}: TV3ContactOperationContext & TContactAddress): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactId });

  try {
    const access = await authorize(contactDirectoryId, "read", context);
    if (access instanceof Response) return access;

    const contact = await readContact(access.contactDirectoryId, contactId);
    if (!contact) return problemForbidden(requestId, undefined, instance);
    return successResponse(serializeV3Contact(contact), { requestId });
  } catch (error) {
    return failure(error, "get", context, log);
  }
}

/**
 * `PATCH /api/v3/contact-directories/{contactDirectoryId}/contacts/{contactId}`: change a contact's
 * attribute values as a merge. Audited as `updated`, with the contact before and after.
 */
export async function patchV3Contact({
  contactDirectoryId,
  contactId,
  body,
  ...context
}: TV3ContactOperationContext & TContactAddress & { body: TV3PatchContactBody }): Promise<Response> {
  const { requestId, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    const invalidIdentity = identityValueProblem(access, body.attributes, context);
    if (invalidIdentity) return invalidIdentity;

    const result = await runWrite(
      () =>
        updateDirectoryContact({
          directory: { id: access.contactDirectoryId, matchingKey: access.matchingKey },
          workspaceId: access.workspaceIds[0],
          contactId,
          attributes: body.attributes,
          ...(body.expectedUpdatedAt === undefined
            ? {}
            : { expectedUpdatedAt: new Date(body.expectedUpdatedAt) }),
          read: (tx, id) => tx.contact.findUniqueOrThrow({ where: { id }, select: V3_CONTACT_SELECT }),
        }),
      context
    );
    if (result instanceof Response) return result;
    if ("refusal" in result) return refusalResponse(result.refusal, context, body.expectedUpdatedAt);

    const resource = serializeV3Contact(result.data.after);
    recordAudit(auditLog, access.organizationId, contactId, {
      oldObject: serializeV3Contact(result.data.before),
      newObject: resource,
    });
    return successResponse(resource, { requestId });
  } catch (error) {
    return failure(error, "update", context, log);
  }
}

/**
 * `DELETE /api/v3/contact-directories/{contactDirectoryId}/contacts/{contactId}`: delete a contact, under
 * the app's rule: refused (409 `contact_in_shared_directory`) while another workspace uses the directory
 * or the contact has a response or display in another workspace. Audited as `deleted`, with the contact.
 */
export async function deleteV3Contact({
  contactDirectoryId,
  contactId,
  ...context
}: TV3ContactOperationContext & TContactAddress): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    let before: Awaited<ReturnType<typeof readLockedContact>>;
    try {
      // Through a linked workspace the caller may write; the app's share check is part of the delete, and
      // the audited contact is the one it removed, read under its lock.
      before = await deleteContactOfWorkspace(contactId, access.workspaceIds[0], readLockedContact);
    } catch (error) {
      if (error instanceof ContactInSharedDirectoryError) {
        log.warn({ statusCode: 409 }, "Contact in a shared directory");
        return problemConflict(requestId, CONTACT_IN_SHARED_DIRECTORY_MESSAGE, instance, {
          code: "contact_in_shared_directory",
        });
      }
      if (error instanceof ResourceNotFoundError) return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    recordAudit(auditLog, access.organizationId, contactId, { oldObject: serializeV3Contact(before) });
    return noContentResponse({ requestId });
  } catch (error) {
    return failure(error, "delete", context, log);
  }
}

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
 * `PUT /api/v3/contact-directories/{contactDirectoryId}/contacts/bulk`: create or update up to
 * `V3_CONTACTS_BULK_MAX_ROWS` contacts in one transaction, matched as the v2 bulk upload matches them
 * (the shared `upsertDirectoryContactsBulk`), creating missing keys named after themselves, and report
 * each row. A batch the rows can't all pass answers 422 and writes nothing: too many rows, a missing or
 * invalid matching key, a value repeated across rows, then (in the write's transaction) a bad new key,
 * a mistyped value or the directory's key cap. Charged once to the per-workspace write budget. Audited
 * once (`bulkCreated`), with the ids of the contacts created and updated, never their values.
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
    if (!result.ok) return invalidContact(requestId, instance, bulkRefusalParams(result.refusal, rows));

    const resultRows = result.rows.map(toResultRow);
    const idsOf = (status: TBulkContactRowOutcome["status"]) =>
      resultRows.flatMap((row) => (row.status === status && row.contactId ? [row.contactId] : []));
    const created = idsOf("created");
    const updated = idsOf("updated");
    const failed = resultRows.filter((row) => row.status === "failed").map((row) => row.index);

    if (auditLog) {
      auditLog.organizationId = access.organizationId;
      auditLog.targetId = access.contactDirectoryId;
      auditLog.newObject = {
        contactDirectoryId: access.contactDirectoryId,
        createdContactIds: created,
        updatedContactIds: updated,
        failedRows: failed,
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

import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { getContactIdentityAttributeLengthIssue } from "@formbricks/types/contact-attribute";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { TV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import {
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  CONTACT_IN_SHARED_DIRECTORY_MESSAGE,
  ContactInSharedDirectoryError,
  deleteContactOfWorkspace,
} from "@/modules/ee/contacts/lib/contacts";
import {
  type TDirectoryContactWriteRefusal,
  type TDirectoryContactWriteResult,
  createDirectoryContact,
  updateDirectoryContact,
} from "@/modules/ee/contacts/lib/directory-contact-writes";
import { getContactIdentityValueIssue } from "@/modules/ee/contacts/types/contact-api-requests";
import { type TV3ContactResource, V3_CONTACT_SELECT, serializeV3Contact } from "../serializers";
import {
  type TV3ContactOperationContext,
  authorizeV3ContactWrite as authorize,
  contactOperationFailure as failure,
  invalidContact,
} from "./contact-operation-shared";
import type { TV3CreateContactBody, TV3PatchContactBody } from "./write-schemas";

/**
 * The v3 contact operations: create, get, update and delete a contact of a contact directory (ADR 0096);
 * the bulk upsert is `bulk-contact-operations.ts`. The REST routes and the MCP tools both call them, so every outcome is a `Response`.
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

const attributeParam = (key: string): string => `attributes.${key}`;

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
    case "identity_too_long":
      return problemBadRequest(requestId, "Invalid request body", {
        instance,
        invalid_params: [{ name: attributeParam(refusal.key), reason: refusal.message }],
      });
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
  throw new Error("Unhandled contact write refusal", { cause: refusal satisfies never });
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

    // An overlong matching email may be a legacy value. The locked write either skips it or refuses it.
    if (!getContactIdentityAttributeLengthIssue(access.matchingKey, body.attributes[access.matchingKey])) {
      const invalidIdentity = identityValueProblem(access, body.attributes, context);
      if (invalidIdentity) return invalidIdentity;
    }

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

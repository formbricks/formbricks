import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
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
import { whereAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/attribute-key-scope";
import {
  ContactAttributeKeyInUseError,
  ContactAttributeKeyLimitError,
  ContactAttributeKeyStaleError,
  ContactAttributeKeyTakenError,
  createContactAttributeKey,
  deleteContactAttributeKey,
  selectContactAttributeKey,
  updateContactAttributeKeyReturningBefore,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import { type TV3ContactAttributeKeyResource, serializeV3ContactAttributeKey } from "../serializers";
import type { TV3CreateContactAttributeKeyBody, TV3PatchContactAttributeKeyBody } from "./write-schemas";

/**
 * The v3 single attribute key operations (ENG-7746): read, create, update and delete one attribute key of
 * a contact directory (ADR 0069). The REST routes and the MCP tools both call them, so every outcome is a
 * `Response`.
 *
 * Order, for every operation: the directory-contents gate (read or write on any workspace linked to the
 * directory, then the Contacts licence), then, for a write, the per-workspace write budget the app charges
 * (`requireV3ContactDirectoryContentsWrite`), then the data. An unknown directory, one the caller can't
 * reach and a key of another directory all answer the same 403.
 *
 * The rules are the app's (`contact-attribute-keys.ts`, which the attributes page's internal routes call
 * too): reserved keys, a key unique in its directory, default keys that can't be changed or deleted, and
 * (ENG-7746) no delete of a key a segment's filters use. Each write goes through an authorized linked
 * workspace and holds it on the directory (`withWorkspaceDirectory` with the directory as expected), so it
 * never lands after that workspace left the directory. This API also holds a create to the directory's
 * key cap, as the bulk upsert and the v1 key create do.
 */

export type TV3ContactAttributeKeyOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TKeyAddress = { contactDirectoryId: string; contactAttributeKeyId: string };

const DEFAULT_KEY_DELETE_MESSAGE =
  "Default contact attribute keys, such as email and userId, can't be deleted";

const keyPath = (directoryId: string, keyId: string) =>
  `/api/v3/contact-directories/${directoryId}/contact-attribute-keys/${keyId}`;

const readKey = (directoryId: string, keyId: string) =>
  prisma.contactAttributeKey.findFirst({
    where: { id: keyId, ...whereAttributeKeysOfDirectory(directoryId) },
    select: selectContactAttributeKey,
  });

const recordAudit = (
  auditLog: TV3AuditLog | undefined,
  organizationId: string,
  targetId: string,
  objects: { oldObject?: TV3ContactAttributeKeyResource; newObject?: TV3ContactAttributeKeyResource }
): void => {
  if (!auditLog) return;
  auditLog.organizationId = organizationId;
  auditLog.targetId = targetId;
  if (objects.oldObject !== undefined) auditLog.oldObject = objects.oldObject;
  if (objects.newObject !== undefined) auditLog.newObject = objects.newObject;
};

const authorize = (
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  { authentication, requestId, instance }: TV3ContactAttributeKeyOperationContext
): Promise<Response | TV3ContactDirectoryContents> =>
  requireV3ContactDirectoryContentsWrite(authentication, contactDirectoryId, level, requestId, instance);

const invalidKey = (
  { requestId, instance }: TV3ContactAttributeKeyOperationContext,
  invalidParams: InvalidParam[]
): Response =>
  problemUnprocessableContent(requestId, "The contact attribute key failed validation", {
    invalid_params: invalidParams,
    instance,
  });

const staleProblem = (
  expectedUpdatedAt: string | undefined,
  currentUpdatedAt: Date,
  { requestId, instance }: TV3ContactAttributeKeyOperationContext
): Response => {
  const current = currentUpdatedAt.toISOString();
  return problemConflict(
    requestId,
    `The contact attribute key changed since it was last read; updatedAt is now ${current}. Re-read the key and retry.`,
    instance,
    { details: { expectedUpdatedAt, currentUpdatedAt: current } }
  );
};

/** Anything unexpected, mapped (and logged) the way every v3 operation maps it. */
const failure = (
  error: unknown,
  operation: string,
  { requestId, instance }: TV3ContactAttributeKeyOperationContext,
  log: ReturnType<typeof logger.withContext>
): Response =>
  mapV3ThrownError(error, { log, requestId, instance, operation: `contact-attribute-keys.${operation}` });

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys/{contactAttributeKeyId}`:
 * one attribute key of the directory.
 */
export async function getV3ContactAttributeKey({
  contactDirectoryId,
  contactAttributeKeyId,
  ...context
}: TV3ContactAttributeKeyOperationContext & TKeyAddress): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactAttributeKeyId });

  try {
    const access = await authorize(contactDirectoryId, "read", context);
    if (access instanceof Response) return access;

    const key = await readKey(access.contactDirectoryId, contactAttributeKeyId);
    if (!key) return problemForbidden(requestId, undefined, instance);
    return successResponse(serializeV3ContactAttributeKey(key), { requestId, cache: "private, no-store" });
  } catch (error) {
    return failure(error, "get", context, log);
  }
}

/**
 * `POST /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys`: add a custom key to the
 * directory. A key it has answers 409 `contact_attribute_key_taken`; a reserved key, or one past the
 * directory's cap, 422. Audited as `created`, with the key as stored.
 */
export async function createV3ContactAttributeKey({
  contactDirectoryId,
  body,
  ...context
}: TV3ContactAttributeKeyOperationContext & {
  contactDirectoryId: string;
  body: TV3CreateContactAttributeKeyBody;
}): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    let created: Awaited<ReturnType<typeof createContactAttributeKey>>;
    try {
      created = await createContactAttributeKey(
        {
          workspaceId: access.workspaceIds[0],
          key: body.key,
          name: body.name,
          description: body.description ?? null,
          dataType: body.dataType,
        },
        { expectedDirectoryId: access.contactDirectoryId, maxKeys: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT }
      );
    } catch (error) {
      if (error instanceof ContactAttributeKeyTakenError) {
        return problemConflict(
          requestId,
          `The contact directory already has an attribute key "${error.key}".`,
          instance,
          { code: "contact_attribute_key_taken" }
        );
      }
      if (error instanceof ContactAttributeKeyLimitError) {
        return invalidKey(context, [
          {
            name: "key",
            reason: `The contact directory has its ${error.max} attribute keys; delete one before adding another`,
            code: "limit_exceeded",
          },
        ]);
      }
      // A key reserved for future default attributes.
      if (error instanceof InvalidInputError)
        return invalidKey(context, [{ name: "key", reason: error.message }]);
      // The workspace the write went through left the directory meanwhile: the uniform 403.
      if (error instanceof ContactDirectoryMissingError)
        return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    const resource = serializeV3ContactAttributeKey(created);
    recordAudit(auditLog, access.organizationId, resource.id, { newObject: resource });
    return createdResponse(resource, {
      location: keyPath(access.contactDirectoryId, resource.id),
      requestId,
    });
  } catch (error) {
    return failure(error, "create", context, log);
  }
}

type TWritableKeyField = "name" | "description";

/** The writable fields the body sets to something other than the stored value. */
const changedFields = (
  body: TV3PatchContactAttributeKeyBody,
  stored: TV3ContactAttributeKeyResource
): TWritableKeyField[] => [
  ...(body.name !== undefined && body.name !== stored.name ? (["name"] as const) : []),
  ...(body.description !== undefined && body.description !== stored.description
    ? (["description"] as const)
    : []),
];

/** What a patch would change, and the read-only fields it would change, given the key as stored. */
const plannedChange = (body: TV3PatchContactAttributeKeyBody, stored: TV3ContactAttributeKeyResource) => {
  const readOnly: InvalidParam[] = [];
  if (body.key !== undefined && body.key !== stored.key) {
    readOnly.push({
      name: "key",
      reason: "An attribute key's key can't be changed",
      code: "read_only_field",
    });
  }
  if (body.dataType !== undefined && body.dataType !== stored.dataType) {
    readOnly.push({
      name: "dataType",
      reason: "An attribute key's data type can't be changed",
      code: "read_only_field",
    });
  }

  const changed = changedFields(body, stored);
  // `stored` was read before the write takes its lock. Once anything changes, write every field the body
  // supplied: diffing against that read would drop an explicit field a concurrent write had just changed.
  const data: { name?: string; description?: string | null } =
    changed.length === 0
      ? {}
      : {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.description === undefined ? {} : { description: body.description }),
        };
  // The app's rule: a default key (email, userId, …) can't be changed at all.
  if (stored.type === "default") {
    for (const field of changed) {
      readOnly.push({
        name: field,
        reason: "Default contact attribute keys, such as email and userId, can't be changed",
        code: "read_only_field",
      });
    }
  }
  return { data, readOnly };
};

/**
 * `PATCH /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys/{contactAttributeKeyId}`:
 * change a custom key's name or description. A different `key` or `dataType`, or any change to a default
 * key, answers 422 `read_only_field`; echoing a stored value changes nothing. Audited as `updated`, from
 * the key as it was to the key as saved.
 */
export async function patchV3ContactAttributeKey({
  contactDirectoryId,
  contactAttributeKeyId,
  body,
  ...context
}: TV3ContactAttributeKeyOperationContext &
  TKeyAddress & { body: TV3PatchContactAttributeKeyBody }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactAttributeKeyId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    const storedRow = await readKey(access.contactDirectoryId, contactAttributeKeyId);
    if (!storedRow) return problemForbidden(requestId, undefined, instance);
    const stored = serializeV3ContactAttributeKey(storedRow);

    if (
      body.expectedUpdatedAt !== undefined &&
      new Date(body.expectedUpdatedAt).getTime() !== storedRow.updatedAt.getTime()
    ) {
      return staleProblem(body.expectedUpdatedAt, storedRow.updatedAt, context);
    }

    const { data, readOnly } = plannedChange(body, stored);
    if (readOnly.length > 0) return invalidKey(context, readOnly);
    if (Object.keys(data).length === 0) return successResponse(stored, { requestId });

    let written: Awaited<ReturnType<typeof updateContactAttributeKeyReturningBefore>>;
    try {
      written = await updateContactAttributeKeyReturningBefore(
        contactAttributeKeyId,
        access.workspaceIds[0],
        data,
        {
          expectedDirectoryId: access.contactDirectoryId,
          // The precondition, repeated under the key's lock, so a change committed since the check above
          // still refuses the write.
          ...(body.expectedUpdatedAt === undefined
            ? {}
            : { expectedUpdatedAt: new Date(body.expectedUpdatedAt) }),
        }
      );
    } catch (error) {
      if (error instanceof ContactAttributeKeyStaleError) {
        return staleProblem(body.expectedUpdatedAt, error.currentUpdatedAt, context);
      }
      // Deleted meanwhile, or the workspace left the directory: the uniform 403.
      if (error instanceof ResourceNotFoundError) return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    // Both sides as read under the key's lock: a write committed since the read above is in `before`.
    const resource = serializeV3ContactAttributeKey(written.after);
    recordAudit(auditLog, access.organizationId, contactAttributeKeyId, {
      oldObject: serializeV3ContactAttributeKey(written.before),
      newObject: resource,
    });
    return successResponse(resource, { requestId });
  } catch (error) {
    return failure(error, "update", context, log);
  }
}

/**
 * `DELETE /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys/{contactAttributeKeyId}`:
 * delete a custom key, with every contact's value for it, under the app's rules: a default key answers 403
 * with the reason, as in the app, and (ENG-7746) a key segment filters use answers 409
 * `contact_attribute_key_in_use` naming them. Audited as `deleted`, with the key as it was.
 */
export async function deleteV3ContactAttributeKey({
  contactDirectoryId,
  contactAttributeKeyId,
  ...context
}: TV3ContactAttributeKeyOperationContext & TKeyAddress): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, contactAttributeKeyId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;

    // The key as the delete removed it, read under its lock, is the one audited.
    let deleted: Awaited<ReturnType<typeof deleteContactAttributeKey>>;
    try {
      deleted = await deleteContactAttributeKey(contactAttributeKeyId, access.workspaceIds[0], {
        expectedDirectoryId: access.contactDirectoryId,
      });
    } catch (error) {
      if (error instanceof ContactAttributeKeyInUseError) {
        log.warn({ statusCode: 409 }, "Contact attribute key in use");
        return problemConflict(requestId, error.message, instance, {
          code: "contact_attribute_key_in_use",
          details: { ...error.use },
        });
      }
      if (error instanceof OperationNotAllowedError) {
        return problemForbidden(requestId, DEFAULT_KEY_DELETE_MESSAGE, instance);
      }
      if (error instanceof ResourceNotFoundError) return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    recordAudit(auditLog, access.organizationId, contactAttributeKeyId, {
      oldObject: serializeV3ContactAttributeKey(deleted),
    });
    return noContentResponse({ requestId });
  } catch (error) {
    return failure(error, "delete", context, log);
  }
}

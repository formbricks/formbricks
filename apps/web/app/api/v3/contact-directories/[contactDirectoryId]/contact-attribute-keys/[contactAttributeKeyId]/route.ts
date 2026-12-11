/**
 * /api/v3/contact-directories/{contactDirectoryId}/contact-attribute-keys/{contactAttributeKeyId} — read
 * (GET), change (PATCH) and delete (DELETE) one attribute key of a contact directory (ADR 0096). Read or
 * write on any workspace linked to the directory, Contacts-licence gated. An unknown directory, one the
 * caller can't reach and a key that isn't in the directory all answer 403.
 *
 * Thin adapters: the operations own the access check and the writes; `get_contact_attribute_key` and
 * `update_contact_attribute_key` call them too. The delete has no MCP tool (agents never delete).
 */
import {
  deleteV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "@/app/api/v3/contact-attribute-keys/lib/key-operations";
import {
  ZV3ContactAttributeKeyIdParams,
  ZV3PatchContactAttributeKeyBody,
} from "@/app/api/v3/contact-attribute-keys/lib/write-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactAttributeKeyIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3ContactAttributeKey({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "contactAttributeKey",
  schemas: {
    params: ZV3ContactAttributeKeyIdParams,
    body: ZV3PatchContactAttributeKeyBody,
    query: ZV3EmptyQuery,
  },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    patchV3ContactAttributeKey({
      ...parsedInput.params,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "both",
  action: "deleted",
  targetType: "contactAttributeKey",
  schemas: { params: ZV3ContactAttributeKeyIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteV3ContactAttributeKey({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});

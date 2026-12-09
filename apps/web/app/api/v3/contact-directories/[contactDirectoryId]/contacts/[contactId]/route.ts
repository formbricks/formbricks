/**
 * /api/v3/contact-directories/{contactDirectoryId}/contacts/{contactId} — read (GET), change (PATCH) and
 * delete (DELETE) one contact of a contact directory (ADR 0070). Read or write on any workspace linked to
 * the directory, Contacts-licence gated. An unknown directory, one the caller can't reach and a contact
 * that isn't in the directory all answer 403.
 *
 * Thin adapters: the operations own the access check and the writes; `get_contact` and `update_contact`
 * call them too. The delete has no MCP tool (agents never delete).
 */
import { deleteV3Contact, getV3Contact, patchV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { ZV3ContactIdParams, ZV3PatchContactBody } from "@/app/api/v3/contacts/lib/write-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3ContactIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3Contact({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "contact",
  schemas: { params: ZV3ContactIdParams, body: ZV3PatchContactBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    patchV3Contact({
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
  targetType: "contact",
  schemas: { params: ZV3ContactIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteV3Contact({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});

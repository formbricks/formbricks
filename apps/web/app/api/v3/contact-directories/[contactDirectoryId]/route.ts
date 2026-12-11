/**
 * /api/v3/contact-directories/{contactDirectoryId} — read (GET) and rename (PATCH) one contact directory
 * (ADR 0096). An unknown directory, or one the caller can't reach, answers 403. There is no DELETE: a
 * directory is archived, never deleted (ADR 0064).
 *
 * Thin adapters: the orchestration lives in the operations, which the MCP `get_contact_directory` and
 * `update_contact_directory` tools call too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { getV3ContactDirectory, patchV3ContactDirectory } from "../lib/operations";
import { ZV3ContactDirectoryIdParams, ZV3PatchContactDirectoryBody } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { params: ZV3ContactDirectoryIdParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3ContactDirectory({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      authentication,
      requestId,
      instance,
    }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "updated",
  targetType: "contactDirectory",
  schemas: { params: ZV3ContactDirectoryIdParams, body: ZV3PatchContactDirectoryBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    patchV3ContactDirectory({
      contactDirectoryId: parsedInput.params.contactDirectoryId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

/**
 * /api/v3/contact-directories — list (GET) and create (POST) the organization's contact directories
 * (ADR 0096).
 *
 * Thin adapters: the orchestration lives in the operations, which the MCP `list_contact_directories` and
 * `create_contact_directory` tools call too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { createV3ContactDirectory, listV3ContactDirectories } from "./lib/operations";
import { ZV3ContactDirectoryListQuery, ZV3CreateContactDirectoryBody } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { query: ZV3ContactDirectoryListQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listV3ContactDirectories({ query: parsedInput.query, authentication, requestId, instance }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "created",
  targetType: "contactDirectory",
  schemas: { body: ZV3CreateContactDirectoryBody, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3ContactDirectory({ body: parsedInput.body, authentication, auditLog, requestId, instance }),
});

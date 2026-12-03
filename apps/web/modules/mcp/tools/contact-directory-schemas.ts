import { z } from "zod";
import { MCP_MAX_CURSOR_LENGTH } from "./audience-schemas";

/**
 * Input schemas for the read-only contact directory tools (ENG-7746, ADR 0065). Each maps onto one
 * `GET /api/v3/contact-directories…` operation, which owns access and validation; these give an agent the
 * shape and bounds and reject unknown keys.
 *
 * The page is capped below the API's 250, as for the other MCP lists: each directory lists its workspaces.
 */

export const MCP_CONTACT_DIRECTORIES_MAX_LIMIT = 50;
const MCP_CONTACT_DIRECTORIES_DEFAULT_LIMIT = 20;

export const ZMcpListContactDirectoriesInput = z.strictObject({
  organizationId: z
    .cuid2()
    .describe("Organization ID (organizationId from list_workspaces) whose contact directories to list."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_CONTACT_DIRECTORIES_MAX_LIMIT)
    .default(MCP_CONTACT_DIRECTORIES_DEFAULT_LIMIT)
    .describe(
      `Maximum number of contact directories to return. Defaults to ${String(MCP_CONTACT_DIRECTORIES_DEFAULT_LIMIT)}.`
    ),
  cursor: z
    .string()
    .min(1)
    .max(MCP_MAX_CURSOR_LENGTH)
    .optional()
    .describe("Opaque pagination cursor from a previous list_contact_directories response."),
});

export type TMcpListContactDirectoriesInput = z.infer<typeof ZMcpListContactDirectoriesInput>;

export const ZMcpGetContactDirectoryInput = z.strictObject({
  contactDirectoryId: z
    .cuid2()
    .describe(
      "Contact directory ID: contactDirectoryId from list_workspaces, or id from list_contact_directories."
    ),
});

export type TMcpGetContactDirectoryInput = z.infer<typeof ZMcpGetContactDirectoryInput>;

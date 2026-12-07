import { z } from "zod";
import {
  zCreateContactDirectoryRequest,
  zPatchContactDirectoryRequest,
  zUnlinkContactDirectoryWorkspaceV3Query,
} from "@formbricks/api-v3-schemas";
import { MCP_MAX_CURSOR_LENGTH, contactDirectoryIdField } from "./audience-schemas";

/**
 * Input schemas for the contact directory tools (ENG-7746, ADR 0069). Each maps onto one
 * `/api/v3/contact-directories…` operation, which owns access and validation; these give an agent the
 * shape and bounds and reject unknown keys. The writes extend the generated v3 request bodies, so the tool
 * and the REST contract can't drift; the operation's own schema still runs on what they pass on. The
 * organization and directory ids are authorized by the operations, never trusted.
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
  contactDirectoryId: contactDirectoryIdField("to read"),
});

export type TMcpGetContactDirectoryInput = z.infer<typeof ZMcpGetContactDirectoryInput>;

export const ZMcpCreateContactDirectoryInput = zCreateContactDirectoryRequest.extend({
  organizationId: zCreateContactDirectoryRequest.shape.organizationId.describe(
    "Organization ID (organizationId from list_workspaces) to create the contact directory in."
  ),
  name: zCreateContactDirectoryRequest.shape.name.describe(
    "Directory name, unique in the organization whatever its case (at most 100 characters)."
  ),
  matchingKey: zCreateContactDirectoryRequest.shape.matchingKey.describe(
    "The attribute contacts are matched on when added or imported: email or userId. It never changes later."
  ),
  workspaceIds: zCreateContactDirectoryRequest.shape.workspaceIds.describe(
    "Workspace IDs (from list_workspaces) to link from the start; each needs manage and must use no other directory. Leave out to link none."
  ),
});
export type TMcpCreateContactDirectoryInput = z.infer<typeof ZMcpCreateContactDirectoryInput>;

/** Only the name: the read-only fields of the REST body are for echoing a GET back, which a tool never does. */
export const ZMcpUpdateContactDirectoryInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to rename"),
  name: zPatchContactDirectoryRequest.shape.name
    .unwrap()
    .describe("The new name, unique in the organization whatever its case (at most 100 characters)."),
  expectedUpdatedAt: zPatchContactDirectoryRequest.shape.expectedUpdatedAt.describe(
    "The directory's updatedAt from your last read: the rename is refused with 409 if the directory changed since."
  ),
});
export type TMcpUpdateContactDirectoryInput = z.infer<typeof ZMcpUpdateContactDirectoryInput>;

export const ZMcpArchiveContactDirectoryInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to archive"),
});
export type TMcpArchiveContactDirectoryInput = z.infer<typeof ZMcpArchiveContactDirectoryInput>;

export const ZMcpRestoreContactDirectoryInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to restore"),
});
export type TMcpRestoreContactDirectoryInput = z.infer<typeof ZMcpRestoreContactDirectoryInput>;

const linkedWorkspaceIdField = (what: string) =>
  z.cuid2().describe(`Workspace ID (id from list_workspaces) ${what}; you need manage on it.`);

export const ZMcpLinkWorkspaceToContactDirectoryInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to link the workspace to"),
  workspaceId: linkedWorkspaceIdField("to link"),
});
export type TMcpLinkWorkspaceToContactDirectoryInput = z.infer<
  typeof ZMcpLinkWorkspaceToContactDirectoryInput
>;

export const ZMcpUnlinkWorkspaceFromContactDirectoryInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to unlink the workspace from"),
  workspaceId: linkedWorkspaceIdField("to unlink"),
  targetedSurveys: zUnlinkContactDirectoryWorkspaceV3Query.shape.targetedSurveys.describe(
    "What happens to the workspace's surveys that target the directory: pause pauses them, keep leaves them running but reaching nobody until the workspace is linked again. Leave out to be refused with the list of them (list_contact_directory_targeted_surveys shows them first)."
  ),
});
export type TMcpUnlinkWorkspaceFromContactDirectoryInput = z.infer<
  typeof ZMcpUnlinkWorkspaceFromContactDirectoryInput
>;

export const ZMcpListContactDirectoryTargetedSurveysInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("whose targeted surveys to list"),
});
export type TMcpListContactDirectoryTargetedSurveysInput = z.infer<
  typeof ZMcpListContactDirectoryTargetedSurveysInput
>;

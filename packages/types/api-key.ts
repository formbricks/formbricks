import { z } from "zod";

export enum OrganizationAccessType {
  Read = "read",
  Write = "write",
}

/**
 * The organization-level permissions an API key can hold, each with its own read and write flag.
 *
 * - `accessControl`: members, invites, teams and workspace-team access.
 * - `contactDirectories`: the organization's contact directories themselves (ADR 0096), never the
 *   contacts in them, which follow the key's workspace permissions.
 * - `knowledgeGraphs`: the organization's Knowledge Graphs (read: list and read; write: create, edit,
 *   assign and archive). Never inferred from workspace access or `accessControl`.
 */
export enum OrganizationAccess {
  AccessControl = "accessControl",
  ContactDirectories = "contactDirectories",
  KnowledgeGraphs = "knowledgeGraphs",
}

const ZOrganizationAccessFlags = z.strictObject({
  [OrganizationAccessType.Read]: z.boolean(),
  [OrganizationAccessType.Write]: z.boolean(),
});

export type TOrganizationAccessFlags = z.infer<typeof ZOrganizationAccessFlags>;

/**
 * `ApiKey.organizationAccess`. `contactDirectories` is optional because keys minted before it existed
 * don't carry it: a missing entry is no access, never a default grant.
 */
export const ZOrganizationAccess = z.object({
  [OrganizationAccess.AccessControl]: ZOrganizationAccessFlags,
  [OrganizationAccess.ContactDirectories]: ZOrganizationAccessFlags.optional(),
  [OrganizationAccess.KnowledgeGraphs]: ZOrganizationAccessFlags.optional(),
});

export type TOrganizationAccess = z.infer<typeof ZOrganizationAccess>;

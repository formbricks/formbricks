import { z } from "zod";
import { ZOrganizationAccess } from "@formbricks/types/api-key";
import { ZApiKeyPermission } from "@formbricks/types/auth";

export const ZMeWorkspacePermission = z.object({
  permissions: ZApiKeyPermission.describe("The permissions granted for the workspace"),
  workspaceId: z.cuid2().describe("The ID of the workspace"),
  workspaceName: z.string().describe("The name of the workspace"),
});

export const ZMeEnvironmentPermission = z.object({
  environmentId: z.string().describe("The legacy environment ID of the workspace"),
  environmentType: z.literal("production").describe("The legacy environment type"),
  permissions: ZApiKeyPermission.describe("The permissions granted for the workspace"),
  projectId: z.string().describe("The workspace ID, kept as projectId for legacy consumers"),
  projectName: z.string().describe("The workspace name, kept as projectName for legacy consumers"),
});

export const ZMeResponse = z.object({
  workspacePermissions: z.array(ZMeWorkspacePermission),
  environmentPermissions: z.array(ZMeEnvironmentPermission),
  organizationId: z.string(),
  organizationAccess: ZOrganizationAccess,
});

/** What `GET /me` returns; the route checks its response against it. */
export type TMeResponse = z.infer<typeof ZMeResponse>;

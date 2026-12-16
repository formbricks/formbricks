import { z } from "zod";
import { ZWorkspaceTeam } from "@formbricks/database/zod/workspace-teams";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";
import { requireAnyOfOpenApiMeta } from "@/modules/api/v2/types/workspace-id-alias";

// Backwards compatibility: accept `projectId` as alias for `workspaceId`
export const ZGetWorkspaceTeamsFilter = ZGetFilter.extend({
  teamId: z.cuid2().optional(),
  workspaceId: z.cuid2().optional().describe("The ID of the Workspace to filter by"),
  projectId: z
    .cuid2()
    .optional()
    .meta({
      deprecated: true,
      description: "Deprecated alias for workspaceId.",
      param: { deprecated: true },
    }),
}).refine(
  (data) => {
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      return false;
    }
    return true;
  },
  {
    message: "startDate must be before endDate",
  }
);

export type TGetWorkspaceTeamsFilter = z.infer<typeof ZGetWorkspaceTeamsFilter>;

// Backwards compatibility: accept `projectId` as alias for `workspaceId`
export const ZWorkspaceTeamInput = ZWorkspaceTeam.pick({
  teamId: true,
  workspaceId: true,
  permission: true,
})
  .extend({
    workspaceId: z.cuid2().optional().describe("The ID of the Workspace"),
    projectId: z.cuid2().optional().meta({
      deprecated: true,
      description: "Deprecated alias for workspaceId.",
    }),
  })
  .meta(requireAnyOfOpenApiMeta(["workspaceId", "projectId"]));

export type TWorkspaceTeamInput = z.infer<typeof ZWorkspaceTeamInput>;

// Backwards compatibility: accept `projectId` as alias for `workspaceId`
export const ZGetWorkspaceTeamUpdateFilter = z.object({
  teamId: z.cuid2().describe("The ID of the team"),
  workspaceId: z.cuid2().optional().describe("The ID of the Workspace"),
  projectId: z
    .cuid2()
    .optional()
    .meta({
      deprecated: true,
      description: "Deprecated alias for workspaceId.",
      param: { deprecated: true },
    }),
});

export const ZWorkspaceZTeamUpdateSchema = ZWorkspaceTeam.pick({
  permission: true,
});

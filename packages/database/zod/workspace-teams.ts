import { z } from "zod";
import type { WorkspaceTeam } from "../src/prisma";
import { WorkspaceTeamPermission } from "./enums";

export const ZWorkspaceTeam = z.object({
  createdAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the Workspace team was created"),
  updatedAt: z.coerce
    .date()
    .meta({
      example: "2021-01-01T00:00:00.000Z",
    })
    .describe("The date and time the Workspace team was last updated"),
  workspaceId: z.cuid2().describe("The ID of the Workspace"),
  projectId: z.cuid2().optional().meta({
    deprecated: true,
    description: "Deprecated alias for workspaceId.",
  }),
  teamId: z.cuid2().describe("The ID of the team"),
  permission: z.enum(WorkspaceTeamPermission).describe("Level of access granted to the Workspace"),
}) satisfies z.ZodType<WorkspaceTeam>;

ZWorkspaceTeam.meta({
  id: "workspaceTeam",
}).describe("A relationship between a workspace and a team with associated permissions");

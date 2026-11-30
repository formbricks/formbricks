import { describe, expect, test, vi } from "vitest";
import { ZGetWorkspaceTeamsFilter } from "@/modules/api/v2/organizations/[organizationId]/workspace-teams/types/workspace-teams";
import { getWorkspaceTeamsQuery } from "../utils";

vi.mock("@formbricks/database", () => ({ prisma: {} }));

describe("getWorkspaceTeamsQuery", () => {
  // WorkspaceTeam has no `id`, so the shared tie-break would name a column Prisma rejects (a 500 on
  // every sorted list call). Its key is (workspaceId, teamId).
  test.each(["asc", "desc"] as const)("breaks sort ties by the composite key (%s)", (order) => {
    const query = getWorkspaceTeamsQuery(
      "org-1",
      ZGetWorkspaceTeamsFilter.parse({ sortBy: "updatedAt", order })
    );

    expect(query.orderBy).toEqual([{ updatedAt: order }, { workspaceId: order }, { teamId: order }]);
  });
});

import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { deleteTeamDashboardLimitsInWorkspaces } from "./team-dashboard-limits";

const TEAM = "team_1";

describe("deleteTeamDashboardLimitsInWorkspaces", () => {
  const tx = prisma as unknown as Prisma.TransactionClient;

  test("does nothing for no workspaces", async () => {
    await deleteTeamDashboardLimitsInWorkspaces(tx, TEAM, []);
    expect(prisma.teamDashboard.deleteMany).not.toHaveBeenCalled();
  });

  test("removes the team's limits on dashboards of those workspaces", async () => {
    await deleteTeamDashboardLimitsInWorkspaces(tx, TEAM, ["ws_1", "ws_2"]);
    expect(prisma.teamDashboard.deleteMany).toHaveBeenCalledWith({
      where: { teamId: TEAM, dashboard: { workspaceId: { in: ["ws_1", "ws_2"] } } },
    });
  });
});

import "server-only";
import { prisma } from "@formbricks/database";
import { getReportingTimeZone } from "@/lib/date-ranges";

/** What a chart tool names: the workspace it previews in, the chart it reads, or the dashboard it filters. */
export type TMcpChartTimeZoneTarget = { workspaceId: string } | { chartId: string } | { dashboardId: string };

const organizationTimeZone = { organization: { select: { displayTimeZone: true } } } as const;

const findWorkspaceTimeZone = async (target: TMcpChartTimeZoneTarget) => {
  if ("workspaceId" in target) {
    return prisma.workspace.findUnique({ where: { id: target.workspaceId }, select: organizationTimeZone });
  }
  if ("chartId" in target) {
    const chart = await prisma.chart.findUnique({
      where: { id: target.chartId },
      select: { workspace: { select: organizationTimeZone } },
    });
    return chart?.workspace ?? null;
  }
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: target.dashboardId },
    select: { workspace: { select: organizationTimeZone } },
  });
  return dashboard?.workspace ?? null;
};

/**
 * The reporting time zone of the organization a chart tool's target belongs to, so a relative window's
 * "today" is the organization's day, as the app's date presets anchor it (`resolveDateRangePreset`).
 *
 * Read before the v3 operation checks access, in one query. That is safe: the zone only picks which day
 * the window ends on, nothing of it is returned, and the operation still refuses a target the caller
 * cannot read. A target that does not exist reads as UTC, and the operation answers its 404.
 */
export const getMcpChartReportingTimeZone = async (target: TMcpChartTimeZoneTarget): Promise<string> =>
  getReportingTimeZone((await findWorkspaceTimeZone(target))?.organization.displayTimeZone);

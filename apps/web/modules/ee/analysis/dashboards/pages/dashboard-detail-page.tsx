import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { getDashboardWorkspaceRow } from "@/app/api/v3/dashboards/lib/service";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { VIEW_AS_PARAM } from "@/modules/ee/analysis/lib/api-client";
import { getDashboardsPageAuth } from "@/modules/ee/analysis/lib/dashboards-page-auth";
import { getViewAsMember } from "@/modules/ee/dashboard-access/lib/dashboard-access-overview";
import { canManageDashboardAccess } from "@/modules/ee/dashboard-access/lib/spicedb-access";
import {
  getIsDashboardViewerRoleEnabled,
  getIsDashboardsEnabled,
} from "@/modules/ee/license-check/lib/utils";
import { getAuthorizedWorkspaceFeedbackDirectories } from "@/modules/ee/unify-feedback/lib/access";
import { DashboardDetailClient } from "../components/dashboard-detail-client";
import { getDateFilterCookieName, readStoredDateFilterFromCookie } from "../lib/dashboard-date-filter";
import { deserializeFilters, getFiltersCookieName } from "../lib/dashboard-filter-state";
import { deserializeOpenPicks, getOpenPicksCookieName } from "../lib/open-filter-picks";

export async function DashboardDetailPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ workspaceId: string; dashboardId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const { workspaceId, dashboardId } = await params;
  const { isReadOnly, organizationId, userId, isDashboardViewer } = await getDashboardsPageAuth(workspaceId);

  // The per-dashboard filter persisted in a cookie seeds the first fetch, so a revisit renders its
  // widgets filtered on the first pass instead of unfiltered and then again. A date filter pinned in the
  // URL (a shared link) still wins; the client reads that one itself.
  const cookieOwner = { dashboardId, userId };
  const cookieStore = await cookies();
  const storedDateFilter = readStoredDateFilterFromCookie(
    cookieStore.get(getDateFilterCookieName(cookieOwner))?.value
  );
  // The filters are remembered the same way, so a revisit's first fetch is already narrowed by them.
  const storedFilters = deserializeFilters(cookieStore.get(getFiltersCookieName(cookieOwner))?.value);
  const storedOpenPicks = deserializeOpenPicks(cookieStore.get(getOpenPicksCookieName(cookieOwner))?.value);

  const [isDashboardsAllowed, dashboardRow] = await Promise.all([
    getIsDashboardsEnabled(organizationId),
    getDashboardWorkspaceRow(dashboardId),
  ]);
  // The page belongs to the workspace in its URL: its role, chart list and "create chart" all come from
  // there, so a dashboard of another workspace is not found here, as one that does not exist.
  if (dashboardRow?.workspaceId !== workspaceId) notFound();
  // Never for sale online, so not On is Hidden: not found, with no upgrade prompt (ADR 0105).
  if (!isDashboardsAllowed) notFound();

  // A Dashboard viewer only views (ADR-0025): the datasets and AI feed chart creation and editing, which
  // the page never offers them, and SpiceDB would refuse them the datasets anyway.
  if (isDashboardViewer) {
    return (
      <DashboardDetailClient
        workspaceId={workspaceId}
        dashboardId={dashboardId}
        userId={userId}
        storedDateFilter={storedDateFilter}
        storedFilters={storedFilters}
        storedOpenPicks={storedOpenPicks}
        directories={[]}
        isReadOnly
        isAIAvailable={false}
      />
    );
  }

  const [directories, aiConfig, canManageAccess] = await Promise.all([
    getAuthorizedWorkspaceFeedbackDirectories(userId, workspaceId),
    getOrganizationAIConfig(organizationId),
    getCanManageDashboardAccess(userId, dashboardId, organizationId),
  ]);
  const aiUnavailableReason = getAISmartToolsUnavailableReason(aiConfig);
  const isAIAvailable = !aiUnavailableReason;

  // View as (ENG-7484): an Owner or Manager sees the dashboard as a chosen member — read-only, without
  // their own remembered filters. The reads carry `viewAs` and the server decides them as that member.
  const viewAsParam = (await searchParams)?.[VIEW_AS_PARAM];
  // For repeated parameters, only the first value can select the member for the banner and all reads.
  const viewAsUserId = (Array.isArray(viewAsParam) ? viewAsParam[0] : viewAsParam) ?? null;
  const viewAsMember =
    canManageAccess && viewAsUserId ? await getViewAsMember(organizationId, viewAsUserId) : null;
  if (viewAsMember) {
    return (
      <DashboardDetailClient
        workspaceId={workspaceId}
        dashboardId={dashboardId}
        userId={userId}
        storedDateFilter={null}
        storedFilters={[]}
        storedOpenPicks={{}}
        directories={[]}
        isReadOnly
        isAIAvailable={false}
        viewAsMember={viewAsMember}
      />
    );
  }

  return (
    <DashboardDetailClient
      workspaceId={workspaceId}
      dashboardId={dashboardId}
      userId={userId}
      storedDateFilter={storedDateFilter}
      storedFilters={storedFilters}
      storedOpenPicks={storedOpenPicks}
      directories={directories}
      isReadOnly={isReadOnly}
      isAIAvailable={isAIAvailable}
      aiUnavailableReason={aiUnavailableReason}
      canManageAccess={canManageAccess}
    />
  );
}

/** Whether the "View as" and "Access" buttons show: Owners and Managers, with Access Control and Dashboards. */
const getCanManageDashboardAccess = async (
  userId: string,
  dashboardId: string,
  organizationId: string
): Promise<boolean> => {
  const [entitled, allowed] = await Promise.all([
    getIsDashboardViewerRoleEnabled(organizationId),
    canManageDashboardAccess(userId, dashboardId),
  ]);
  return entitled && allowed;
};

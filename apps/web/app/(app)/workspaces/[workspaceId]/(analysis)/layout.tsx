import type { ReactNode } from "react";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";
import { notFoundWhenFeatureHidden } from "@/modules/entitlements/lib/hidden-feature";

export const generateMetadata = workspaceFeatureMetadata("dashboards");

/**
 * Dashboards and charts answer not found when the organization has Dashboards Hidden (ADR 0105).
 *
 * One query cache for everything under the analysis routes, so the chart list, the dashboards and the chart
 * builder dialogs read and invalidate the same entries: a chart saved in a dialog updates the list behind it
 * without a page refresh. Nothing here is prefetched on the server, so data is stale at once: reopening a
 * dashboard or returning to the tab refetches it, and a save is checked against the latest `updatedAt`.
 */
const AnalysisLayout = async ({
  params,
  children,
}: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>) => {
  const { workspaceId } = await params;
  await notFoundWhenFeatureHidden(workspaceId, "dashboards");

  return <ApiQueryClientProvider staleTime={0}>{children}</ApiQueryClientProvider>;
};

export default AnalysisLayout;

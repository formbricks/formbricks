import "server-only";
import type { TChartQuery } from "@formbricks/types/analysis";
import { executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import type { TCubeQueryActor, TCubeQuerySource } from "@/modules/ee/analysis/api/lib/cube-config";
import {
  dropEmptyMeasureRows,
  withOptionIdFilter,
  withResponseTopicFieldTypeFilter,
} from "@/modules/ee/analysis/charts/lib/empty-measure-rows";
import { pruneChartLabels, resolveOptionGrouping } from "@/modules/ee/analysis/charts/lib/option-grouping";
import type { TChartDataRow, TChartLabelMaps } from "@/modules/ee/analysis/types/analysis";
import type { TCubeViewerAccessClaim } from "@/modules/ee/dashboard-access/lib/viewer-access-claim";

export type TChartQueryRun = TChartLabelMaps & {
  rows: TChartDataRow[];
  /** The query as Cube ran it, after option grouping — what a renderer has to read the rows against. */
  effectiveQuery: TChartQuery;
};

/**
 * Run a chart query the way every surface renders one — the builder's preview, a dashboard widget, the
 * chart data API — so they cannot disagree on a number:
 *
 * 1. resolve option grouping, which attaches survey labels for option and matrix-row ids;
 * 2. run it in the dataset's tenant, attributed to `actor`, with the execution-only filters that keep a
 *    query fast or its groups meaningful (`withOptionIdFilter`, `withResponseTopicFieldTypeFilter`);
 * 3. drop the groups no selected measure can answer for (ENG-3150);
 * 4. prune the label maps to what the rows use.
 *
 * Authorization is the caller's: by the time this runs, the actor must already be allowed to read the
 * dataset from `workspaceId`.
 */
export const runChartQuery = async ({
  query,
  datasetId,
  workspaceId,
  organizationId,
  actor,
  source,
  viewerAccess,
  now,
}: {
  query: TChartQuery;
  datasetId: string;
  workspaceId: string;
  organizationId: string;
  actor: TCubeQueryActor;
  source: TCubeQuerySource;
  /** Dashboard Viewer access for this read (ADR-0061); absent for everyone else. */
  viewerAccess?: { claim: TCubeViewerAccessClaim; embeddedKeys: readonly string[] } | null;
  /** The moment a relative date range counts from, for a caller that works out a range of its own beside it. */
  now?: Date;
}): Promise<TChartQueryRun> => {
  const grouping = await resolveOptionGrouping(query, workspaceId, datasetId);
  const { rewrittenQuery } = grouping;

  const data = await executeTenantScopedQuery({
    query: withResponseTopicFieldTypeFilter(withOptionIdFilter(rewrittenQuery)),
    feedbackDirectoryId: datasetId,
    workspaceId,
    organizationId,
    actor,
    source,
    viewerAccess,
    now,
  });

  const rows = dropEmptyMeasureRows(Array.isArray(data) ? data : [], rewrittenQuery);
  return { rows, ...pruneChartLabels(grouping, rows), effectiveQuery: rewrittenQuery };
};

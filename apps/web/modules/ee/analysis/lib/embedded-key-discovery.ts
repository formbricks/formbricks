import "server-only";
import type { TCubeQueryActor } from "@/modules/ee/analysis/api/lib/cube-config";

export type TEmbeddedKeysScope = {
  datasetId: string;
  workspaceId: string;
  organizationId: string;
  actor: TCubeQueryActor;
};

export const EMBEDDED_DATA_KEY_DIMENSION = "FeedbackRecords.embeddedDataKey";

/**
 * The dataset's keys ranked by how many records carry them, through Cube like every other read of the
 * dataset, on the plain model: the keys are what it is finding out. Imported lazily: the Cube client
 * resolves a dataset's keys through this module.
 */
export const scanRankedKeys = async (scope: TEmbeddedKeysScope, limit: number): Promise<unknown[]> => {
  const { executeTenantScopedQuery } = await import("@/modules/ee/analysis/api/lib/cube-client");
  const rows = await executeTenantScopedQuery({
    query: {
      measures: ["FeedbackRecords.count"],
      dimensions: [EMBEDDED_DATA_KEY_DIMENSION],
      order: [
        ["FeedbackRecords.count", "desc"],
        [EMBEDDED_DATA_KEY_DIMENSION, "asc"],
      ],
      limit,
    },
    feedbackDirectoryId: scope.datasetId,
    workspaceId: scope.workspaceId,
    organizationId: scope.organizationId,
    actor: scope.actor,
    source: "charts.embeddedKeyDiscovery",
    embeddedKeys: [],
  });
  return rows.map((row) => row[EMBEDDED_DATA_KEY_DIMENSION]);
};

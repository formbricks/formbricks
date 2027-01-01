import "server-only";
import { logger } from "@formbricks/logger";
import type { TV3ChartOperationContext } from "@/app/api/v3/charts/lib/access";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemForbidden, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import { getNumericEmbeddedFields } from "@/modules/ee/analysis/dashboards/lib/embedded-field-types";
import { getDatasetChartFields } from "@/modules/ee/analysis/lib/dataset-chart-fields";
import type { TEmbeddedChartField } from "@/modules/ee/analysis/lib/field-catalog";
import { TOPIC_FIELDS } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { authorizeDashboardRead } from "./chart-data-operations";
import {
  getReadablePageIdsCached,
  keepChartsOfReadableDatasets,
  refuseUnlessDashboardDatasetReadable,
} from "./dashboard-read-access";
import type { TV3DashboardFilterFields } from "./resources";
import { getDashboardChartsRow, keepChartsOnPages } from "./service";
import { getGroupedEmbeddedFields, mayFilterBy } from "./viewer-filter-fields";

/** How many of a dashboard's Feedback Datasets have their keys read at once. */
const DATASET_KEYS_CONCURRENCY = 5;

/**
 * The keys of several datasets, one field per member, in key order: a key in several datasets is one field.
 * A key among `numericFields` is a number on this dashboard; every other key is text.
 */
const mergeFields = (
  perDataset: ReadonlyArray<readonly TEmbeddedChartField[]>,
  numericFields: ReadonlySet<string>
): Pick<TV3DashboardFilterFields, "fields"> => {
  const byName = new Map<string, TEmbeddedChartField>();
  for (const field of perDataset.flat()) if (!byName.has(field.name)) byName.set(field.name, field);
  return {
    fields: [...byName.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(({ name, key, label }) => ({
        name,
        key,
        // The workspace's name for the key when it has been renamed, else the key as collected.
        label: label ?? key,
        type: numericFields.has(name) ? ("number" as const) : ("string" as const),
      })),
  };
};

/**
 * `GET /api/v3/dashboards/{dashboardId}/filter-fields` → 200
 * `{ data: { fields: [{ name, key, label, type }], topicFields: [{ name, label }] } }`.
 *
 * The embedded-data fields a filter on this dashboard can use: the keys of the Feedback Datasets its charts
 * read, and of no other dataset. A dashboard-bound read (ADR-0025), so a Dashboard viewer may make it: it is
 * how the dashboard's filter picker offers embedded-data keys to someone the field catalog
 * (`GET /api/v3/charts/fields`) refuses. A dataset the caller cannot read through the dashboard is left out
 * rather than failing the list, so its keys are never named to them; its charts refuse them anyway. A
 * Dashboard viewer gets only the keys some chart on the dashboard groups by (`viewer-filter-fields`). A key
 * whose Embedded Data fields are all numbers is `type: "number"` (`getNumericEmbeddedFields`). `topicFields` are
 * the four topic fields (ENG-6990), listed when a chart's dataset the caller may read has an active taxonomy,
 * which is how the dashboard's filter picker learns it can offer them: a viewer cannot read the field catalog.
 *
 * Needs read access to the dashboard's workspace. Spends from the default v3 budget (the route wrapper).
 */
export async function listV3DashboardFilterFields({
  dashboardId,
  ...context
}: TV3ChartOperationContext & { dashboardId: string }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    const fullRow = await getDashboardChartsRow(dashboardId);
    // A dashboard that does not exist answers the same 403 as one the caller may not see.
    if (!fullRow) return problemForbidden(requestId, undefined, instance);
    const access = await authorizeDashboardRead(fullRow, context);
    if (access instanceof Response) return access;
    // A Dashboard Viewer's fields come only from the charts on pages they can open (ENG-7472).
    const row = keepChartsOnPages(
      fullRow,
      await getReadablePageIdsCached(
        access,
        fullRow,
        fullRow.widgets.flatMap(({ pageIds }) => pageIds),
        context
      )
    );

    const actor = getV3AuthorizationActor(context.authentication);
    if (!actor) return problemUnauthorized(requestId, "Not authenticated", instance);

    const datasetIds = [...new Set(row.widgets.map(({ chart }) => chart.feedbackDirectoryId))];
    const perDataset = await mapWithConcurrency(datasetIds, DATASET_KEYS_CONCURRENCY, async (datasetId) => {
      const refused = await refuseUnlessDashboardDatasetReadable(access, datasetId, row, context);
      if (refused) return { embeddedFields: [], hasTopics: false };
      const { embeddedFields, topics } = await getDatasetChartFields(
        {
          datasetId,
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          actor,
        },
        { withTopics: true }
      );
      return { embeddedFields, hasTopics: topics?.status === "active" };
    });

    const merged = mergeFields(
      perDataset.map(({ embeddedFields }) => embeddedFields),
      await getNumericEmbeddedFields(access.workspaceId, datasetIds)
    );
    const grouped = getGroupedEmbeddedFields(
      (await keepChartsOfReadableDatasets(row, access, context)).widgets
    );
    return successResponse(
      {
        fields: merged.fields.filter(({ name }) => mayFilterBy(access, name, grouped)),
        topicFields: perDataset.some(({ hasTopics }) => hasTopics)
          ? TOPIC_FIELDS.map(({ id, label }) => ({ name: id, label }))
          : [],
      },
      { requestId }
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.filterFields" });
  }
}

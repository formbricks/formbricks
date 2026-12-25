import "server-only";
import { logger } from "@formbricks/logger";
import type { TV3ChartOperationContext } from "@/app/api/v3/charts/lib/access";
import { DATA_ROUTE_DATE_RANGE_NAMES, requestedDateRangeOf } from "@/app/api/v3/charts/lib/data-operations";
import {
  ChartQuerySlotRefusedError,
  getOrganizationReportingTimeZone,
  holdChartQuerySlot,
} from "@/app/api/v3/charts/lib/query-run";
import type { TWholeResponseTable } from "@/app/api/v3/charts/lib/response-table-operations";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import { problemUnprocessableContent } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getSessionUserId } from "@/app/api/v3/surveys/lib/operations";
import { getUserLocaleOrDefault } from "@/lib/user/locale";
import { buildAttachmentContentDisposition, buildDownloadFileName } from "@/lib/utils/content-disposition";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import { getTranslate } from "@/lingodotdev/server";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { resolveDatasetValueLabels } from "@/modules/ee/analysis/charts/lib/option-grouping";
import { buildChartSheet } from "@/modules/ee/analysis/dashboards/export/chart-sheet";
import { buildFilterSheet } from "@/modules/ee/analysis/dashboards/export/filter-sheet";
import { listExportedCharts } from "@/modules/ee/analysis/dashboards/export/list-charts";
import { retryWhileBusy } from "@/modules/ee/analysis/dashboards/export/retry-while-busy";
import {
  MAX_EXPORTED_RESPONSES,
  type TExportChart,
  type TExportChartData,
  type TExportContext,
} from "@/modules/ee/analysis/dashboards/export/types";
import { writeDashboardWorkbook } from "@/modules/ee/analysis/dashboards/export/workbook";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import {
  buildToolbarProperties,
  pinnedOnlyFields,
  toFilterFields,
  withPinnedFields,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-toolbar-filters";
import { parseRequestedDateRange } from "@/modules/ee/analysis/lib/chart-query-validator";
import { isLabelledValueDimension } from "@/modules/ee/analysis/lib/schema-definition";
import { getViewAsMember } from "@/modules/ee/dashboard-access/lib/dashboard-access-overview";
import { EXCEL_EXPORT_CONTENT_TYPE, EXCEL_EXPORT_EXTENSION } from "@/modules/survey/excel-export/write";
import type { TFilterProperty } from "@/modules/ui/components/table-toolbar/lib/types";
import { authorizeDashboardRead, getV3DashboardChartData } from "./chart-data-operations";
import { listV3DashboardFilterFields } from "./filter-fields-operations";
import { getV3Dashboard } from "./operations";
import { checkRequestFilters } from "./request-filters";
import type { TV3DashboardFilterFields, TV3DashboardResource } from "./resources";
import type { TV3DashboardExportQuery } from "./schemas";
import { getDashboardChartsRow } from "./service";

/** Charts read at once: fewer than a dashboard page load asks for, so a download never crowds one out. */
const CHART_CONCURRENCY = 4;

const holdSlot: TWholeResponseTable["holdSlot"] = async (context, query) => {
  const held = await retryWhileBusy(
    () => holdChartQuerySlot(context, query),
    (answer) => "refused" in answer
  );
  if ("refused" in held) throw new ChartQuerySlotRefusedError(held.refused);
  return held.value;
};

const WHOLE_TABLE: TWholeResponseTable = { maxResponses: MAX_EXPORTED_RESPONSES, holdSlot };

type TReadChartInput = TV3ChartOperationContext & {
  dashboardId: string;
  chartId: string;
  type: TExportChart["type"];
  query: TV3DashboardExportQuery;
};

/** Why a chart could not be read, as its tile says it. */
const readFailure = async (response: Response): Promise<{ error: string | undefined }> => {
  const problem = (await response.json().catch(() => null)) as {
    detail?: string;
    invalid_params?: { reason: string }[];
  } | null;
  return { error: problem?.invalid_params?.[0]?.reason ?? problem?.detail };
};

/**
 * One chart's data exactly as its tile reads it, access, locked filters and all, or why there is none. Never
 * throws: a chart that fails gets a sheet that says so, and the others are still downloaded.
 */
const readChart = async ({ type, ...input }: TReadChartInput): Promise<TExportChart["result"]> => {
  const response = await retryWhileBusy(
    () => getV3DashboardChartData({ ...input, wholeTable: WHOLE_TABLE }),
    // A Response table has already waited for a slot, query by query.
    ({ status }) => status === 429 && type !== "response_table"
  );
  if (!response.ok) return readFailure(response);
  return { data: ((await response.json()) as { data: TExportChartData }).data };
};

/** The names of the survey, option and ending ids the filters hold, from the datasets of the charts. */
const labelFilterValues = async (
  properties: readonly TFilterProperty[],
  fields: ReadonlySet<string>,
  { workspaceId, widgets }: TV3DashboardResource
): Promise<TFilterProperty[]> => {
  const datasetIds = new Set(widgets.flatMap(({ chart }) => (chart ? [chart.datasetId] : [])));
  return Promise.all(
    properties.map(async (property) => {
      if (!fields.has(property.id) || !isLabelledValueDimension(property.id)) return property;
      const labels = await Promise.all(
        [...datasetIds].map((datasetId) => resolveDatasetValueLabels(property.id, workspaceId, datasetId))
      );
      return { ...property, valueLabels: Object.assign({}, ...labels) as Record<string, string> };
    })
  );
};

/** The filter bar's properties, which name every field and value of the first sheet. */
const readFilterProperties = async (
  dashboard: TV3DashboardResource,
  requested: readonly TDashboardFilter[],
  t: TExportContext["t"],
  context: TV3ChartOperationContext
): Promise<TFilterProperty[]> => {
  const response = await listV3DashboardFilterFields({ dashboardId: dashboard.id, ...context });
  // Without them an embedded key is named by its id, which is no reason to refuse the download.
  const fields = toFilterFields(
    response.ok
      ? ((await response.json()) as { data: TV3DashboardFilterFields }).data
      : { fields: [], topicFields: [] }
  );
  const properties = buildToolbarProperties({
    t,
    dashboardId: dashboard.id,
    viewAs: null,
    filters: [],
    dateRange: null,
    ...withPinnedFields(fields, pinnedOnlyFields(dashboard.openFilters, fields.embeddedFields)),
  });
  const named = new Set([...dashboard.filters, ...requested].map(({ field }) => field));
  return labelFilterValues(properties, named, dashboard);
};

/**
 * `GET /api/v3/dashboards/{dashboardId}/export` → 200 with an Excel file: a sheet of the filters and dates
 * the numbers were read with, then one sheet per chart of the pages the caller can open.
 *
 * Every chart is read through `getV3DashboardChartData`, so the file holds what the caller's own dashboard
 * shows and nothing else: their data access, the locked filters and the filters of the request, or those of
 * the member they view the dashboard as. A Response table is read up to `MAX_EXPORTED_RESPONSES`.
 */
export async function exportV3Dashboard({
  dashboardId,
  query,
  auditLog,
  ...context
}: TV3ChartOperationContext & {
  dashboardId: string;
  query: TV3DashboardExportQuery;
  auditLog?: TV3AuditLog;
}): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    const limited = await applyV3OperationRateLimit({
      config: rateLimitConfigs.api.v3DashboardExport,
      ...context,
    });
    if (limited) return limited;

    const read = await getV3Dashboard({ dashboardId, ...context });
    if (!read.ok) return read;
    const dashboard = ((await read.json()) as { data: TV3DashboardResource }).data;

    // What every chart would refuse alike is refused once, instead of a file of failed sheets.
    const row = await getDashboardChartsRow(dashboardId);
    const access = await authorizeDashboardRead(row, context);
    if (access instanceof Response) return access;
    const dates = parseRequestedDateRange(requestedDateRangeOf(query), DATA_ROUTE_DATE_RANGE_NAMES);
    if (!dates.ok) {
      return problemUnprocessableContent(requestId, "The date range is not valid", {
        instance,
        invalid_params: dates.issues,
      });
    }
    const requested = await checkRequestFilters(query, { access, dashboardId, context });
    if (requested instanceof Response) return requested;

    // The person downloading reads the file, also when they view the dashboard as someone else.
    const locale = await getUserLocaleOrDefault(getSessionUserId(context.authentication));
    const [t, timeZone, viewedAs] = await Promise.all([
      getTranslate(locale),
      getOrganizationReportingTimeZone(access.organizationId),
      context.viewAs ? getViewAsMember(access.organizationId, context.viewAs) : null,
    ]);
    const properties = await readFilterProperties(dashboard, requested.filters, t, context);
    const labels = new Map(properties.map(({ id, label }) => [id, label]));
    const sheetContext: TExportContext = {
      t,
      locale,
      timeZone,
      now: new Date(),
      fieldLabel: (field) => labels.get(field) ?? field,
    };

    const charts = listExportedCharts(dashboard);
    // Each chart becomes its sheet as soon as it is read, so its answer is not kept beside the others'.
    const chartSheets = await mapWithConcurrency(charts, CHART_CONCURRENCY, async ({ id, ...chart }) =>
      buildChartSheet(
        {
          ...chart,
          result: await readChart({ dashboardId, chartId: id, type: chart.type, query, ...context }),
        },
        sheetContext
      )
    );
    const filterSheet = buildFilterSheet(
      {
        dashboardName: dashboard.name,
        viewedAs: viewedAs?.name ?? undefined,
        filters: {
          dateFilter: dates.filter,
          locked: dashboard.filters,
          open: dashboard.openFilters,
          requested: requested.filters.map((filter) => ({
            ...filter,
            label: filter.field,
            values: query.picks?.[filter.id] ?? [],
          })),
          access: dashboard.viewerAccess?.chips ?? [],
        },
        properties,
      },
      sheetContext
    );
    const body = await writeDashboardWorkbook(
      [filterSheet, ...chartSheets],
      t("workspace.analysis.dashboards.export_unnamed_chart")
    );

    if (auditLog) {
      auditLog.organizationId = access.organizationId;
      auditLog.targetId = dashboardId;
      auditLog.newObject = {
        workspaceId: access.workspaceId,
        chartCount: charts.length,
        ...(context.viewAs ? { viewedAsUserId: context.viewAs } : {}),
      };
    }

    const fileName = buildDownloadFileName(dashboard.name, EXCEL_EXPORT_EXTENSION, "dashboard");
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": EXCEL_EXPORT_CONTENT_TYPE,
        "Content-Disposition": buildAttachmentContentDisposition(fileName),
        "Content-Length": String(body.byteLength),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.export" });
  }
}

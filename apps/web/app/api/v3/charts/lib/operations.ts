import "server-only";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import type { TChartQuery } from "@formbricks/types/analysis";
import { InvalidInputError } from "@formbricks/types/errors";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  buildKeysetPage,
  computeFilterFingerprint,
  decodeKeysetCursor,
} from "@/app/api/v3/lib/keyset-cursor";
import {
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemChartInUse,
  problemForbidden,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { capturePostHogEvent } from "@/lib/posthog";
import {
  type TChartQueryIssue,
  type TLegacyDateRanges,
  validateChartQuery,
} from "@/modules/ee/analysis/lib/chart-query-validator";
import type { TDatasetChartFields } from "@/modules/ee/analysis/lib/field-catalog";
import {
  findKeyDriversIssues,
  validateKeyDriversQuery,
} from "@/modules/ee/analysis/lib/key-drivers/validator";
import { validateResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/validator";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";
import { type TV3ChartOperationContext, getSessionUserId, loadAuthorizedChart } from "./access";
import { loadDatasetChartFields } from "./dataset-fields";
import {
  chartNameTaken,
  chartTypeChanged,
  refuseChartQuery,
  refuseTopicsUnavailable,
  refuseTypeUntilUpgraded,
} from "./problems";
import type { TV3ChartCreateBody, TV3ChartListQuery, TV3ChartUpdateBody } from "./schemas";
import { serializeV3Chart } from "./serializers";
import {
  type TChartResourceRow,
  type TChartUpdateCondition,
  type TChartWrite,
  createChartRow,
  deleteChartRow,
  getChartResourceRow,
  isFeedbackDatasetGrantable,
  listChartResourceRows,
  updateChartRow,
} from "./service";

type TV3ChartWriteContext = TV3ChartOperationContext & { auditLog?: TV3AuditLog };

const CHARTS_CURSOR_KIND = "charts";
const CHARTS_SORT = "-createdAt";

/**
 * `GET /api/v3/charts` → 200 `{ data, meta: { limit, nextCursor } }`, newest first.
 *
 * The cursor carries no authority: the workspace is authorized before the cursor is even decoded, and
 * the cursor is bound to the filter set, so changing a filter mid-walk is a 400 rather than a page from
 * a different listing.
 */
export async function listV3Charts({
  query,
  authentication,
  requestId,
  instance,
}: TV3ChartOperationContext & { query: TV3ChartListQuery }): Promise<Response> {
  const log = logger.withContext({ requestId, workspaceId: query.workspaceId });

  try {
    const access = await requireDashboardsAccess(
      authentication,
      query.workspaceId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    const filter = {
      workspaceId: access.workspaceId,
      nameContains: query["filter[name][contains]"],
      datasetId: query["filter[datasetId][eq]"],
    };
    const fp = computeFilterFingerprint(filter);

    let cursor: { value: string; id: string } | null = null;
    if (query.cursor) {
      try {
        cursor = decodeKeysetCursor(query.cursor, { kind: CHARTS_CURSOR_KIND, sortBy: CHARTS_SORT, fp });
      } catch (error) {
        const reason = error instanceof InvalidInputError ? error.message : "The cursor is invalid.";
        return problemBadRequest(requestId, "Invalid query parameters", {
          instance,
          invalid_params: [{ name: "cursor", reason }],
        });
      }
    }

    const rows = await listChartResourceRows({ filter, cursor, limit: query.limit });
    const { page, nextCursor } = buildKeysetPage({
      rows,
      limit: query.limit,
      kind: CHARTS_CURSOR_KIND,
      sortBy: CHARTS_SORT,
      fp,
      sortValue: (row) => row.createdAt,
    });

    return successListResponse(page.map(serializeV3Chart), { limit: query.limit, nextCursor }, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "charts.list" });
  }
}

/** `GET /api/v3/charts/{chartId}` → 200 `{ data }`, with the dashboards that hold the chart embedded. */
export async function getV3Chart({
  chartId,
  ...context
}: TV3ChartOperationContext & { chartId: string }): Promise<Response> {
  const log = logger.withContext({ requestId: context.requestId, chartId });

  try {
    const loaded = await loadAuthorizedChart(chartId, "read", context);
    if (loaded instanceof Response) return loaded;

    return successResponse(serializeV3Chart(loaded.row), { requestId: context.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      log,
      requestId: context.requestId,
      instance: context.instance,
      operation: "charts.get",
    });
  }
}

/**
 * `POST /api/v3/charts` → 201 `{ data }` with `Location`.
 *
 * Needs write access to the workspace and to the Feedback Dataset the chart will read: a chart is a
 * standing query over that dataset, so creating one is a write against it, not just a read.
 */
export async function createV3Chart({
  body,
  auditLog,
  ...context
}: TV3ChartWriteContext & { body: TV3ChartCreateBody }): Promise<Response> {
  const { authentication, requestId, instance } = context;
  const log = logger.withContext({ requestId, workspaceId: body.workspaceId });

  try {
    const access = await requireDashboardsAccess(
      authentication,
      body.workspaceId,
      "readWrite",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    const refused = await refuseUnlessFeedbackDatasetAccess(
      authentication,
      access,
      body.datasetId,
      "readWrite",
      requestId,
      instance
    );
    if (refused) return refused;

    const dataset = await loadDatasetChartFields(authentication, access, body.datasetId, body.query, {
      checkTopics: true,
    });
    const topicsUnavailable = refuseTopicsUnavailable(dataset, context);
    if (topicsUnavailable) return topicsUnavailable;
    const validated = validateQueryForType(body.type, body.query, { dataset });
    if (!validated.ok) return refuseChartQuery(validated.issues, context);

    const typeRefused = await refuseTypeUntilUpgraded(body.type, context);
    if (typeRefused) return typeRefused;

    let row: TChartResourceRow;
    try {
      row = await createChartRow({
        workspaceId: access.workspaceId,
        datasetId: body.datasetId,
        name: body.name,
        type: body.type,
        query: validated.query,
        config: body.config ?? {},
        createdBy: getSessionUserId(authentication),
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) return chartNameTaken(context);
      throw error;
    }

    const chart = serializeV3Chart(row);
    if (auditLog) {
      auditLog.targetId = chart.id;
      auditLog.organizationId = access.organizationId;
      auditLog.newObject = chart;
    }

    const sessionUserId = getSessionUserId(authentication);
    if (sessionUserId) {
      capturePostHogEvent(
        sessionUserId,
        "chart_created",
        { chart_id: chart.id },
        { organizationId: access.organizationId, workspaceId: access.workspaceId }
      );
    }

    return createdResponse(chart, { location: `/api/v3/charts/${chart.id}`, requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "charts.create" });
  }
}

/** The chart types that ask more of a query, or, a Response table, another shape (ADR-0119). */
const VALIDATORS: Partial<
  Record<TChartType, typeof validateResponseTableQuery | typeof validateKeyDriversQuery>
> = {
  response_table: validateResponseTableQuery,
  key_drivers: validateKeyDriversQuery,
};

/** A chart query against its type. */
const validateQueryForType = (
  type: TChartType,
  query: unknown,
  options: { legacyDateRanges?: TLegacyDateRanges; dataset: TDatasetChartFields | undefined }
) => VALIDATORS[type]?.(query, options) ?? validateChartQuery(query, options);

const QUERY_NEEDED_FOR_RESPONSE_TABLE: TChartQueryIssue = {
  name: "type",
  reason:
    "A Response table's query names columns and other charts' name fields, so send the new query together with this type.",
};

const QUERY_NEEDED_FOR_KEY_DRIVERS: TChartQueryIssue = {
  name: "type",
  reason:
    "Key drivers takes one NPS or CSAT score by Response topic or Response subtopic, without an order or a limit, which this chart's query is not, so send the new query together with this type.",
};

/** The string date ranges a stored chart query holds, read defensively: it is a JSON column. */
const storedDateRanges = (query: unknown): Set<string> => {
  const timeDimensions =
    typeof query === "object" && query !== null ? (query as { timeDimensions?: unknown }).timeDimensions : [];
  return new Set(
    (Array.isArray(timeDimensions) ? timeDimensions : []).flatMap((entry: unknown) => {
      const dateRange =
        typeof entry === "object" && entry !== null
          ? (entry as { dateRange?: unknown }).dateRange
          : undefined;
      return typeof dateRange === "string" ? [dateRange] : [];
    })
  );
};

/**
 * The fields a chart update writes, with its query held to the validator. The editor sends the chart's
 * query back on every save — as the data route ran it, so normalized, not byte for byte as stored — so an
 * update may keep a relative range older charts were saved with, as long as the stored query already had
 * that exact range; any other range must be a current one.
 */
const chartUpdateOf = (
  body: TV3ChartUpdateBody,
  stored: { type: TChartType; query: unknown },
  dataset: TDatasetChartFields | undefined
): { ok: true; data: Partial<TChartWrite> } | { ok: false; issues: TChartQueryIssue[] } => {
  const data: Partial<TChartWrite> = {};
  const type = body.type ?? stored.type;
  if (body.name !== undefined) data.name = body.name;
  if (body.type !== undefined) data.type = body.type;
  if (body.config !== undefined) data.config = body.config;
  if (body.query !== undefined) {
    const validated = validateQueryForType(type, body.query, {
      legacyDateRanges: storedDateRanges(stored.query),
      dataset,
    });
    if (!validated.ok) return { ok: false, issues: validated.issues };
    data.query = validated.query;
  } else if ((type === "response_table") !== (stored.type === "response_table")) {
    return { ok: false, issues: [QUERY_NEEDED_FOR_RESPONSE_TABLE] };
  } else if (type === "key_drivers" && findKeyDriversIssues(stored.query as TChartQuery).length > 0) {
    return { ok: false, issues: [QUERY_NEEDED_FOR_KEY_DRIVERS] };
  }
  return { ok: true, data };
};

/**
 * The Feedback Dataset rule every chart write shares: write access to the chart's dataset, as creating one
 * needs, while it can be granted in the chart's workspace. Once it is unassigned there or archived nobody
 * can be granted it, so a chart left behind can still be renamed, restyled or deleted with workspace
 * write; changing what it reads (`evenIfUngrantable`) still needs the dataset, and so is refused. The
 * check is not atomic with the write: a dataset reassigned in between lets that one rename or delete
 * through on workspace write, which reads no data and touches only the caller's own workspace.
 */
const refuseChartDatasetWrite = async (
  loaded: { row: TChartResourceRow; access: V3WorkspaceContext },
  { authentication, requestId, instance }: TV3ChartWriteContext,
  { evenIfUngrantable }: { evenIfUngrantable: boolean }
): Promise<Response | null> => {
  const { feedbackDirectoryId, workspaceId } = loaded.row;
  if (!evenIfUngrantable && !(await isFeedbackDatasetGrantable(feedbackDirectoryId, workspaceId)))
    return null;
  return refuseUnlessFeedbackDatasetAccess(
    authentication,
    loaded.access,
    feedbackDirectoryId,
    "readWrite",
    requestId,
    instance
  );
};

/** Write a chart update, or say why it can't be: a name that is taken, another type or query by now, or no chart. */
const writeChartUpdate = async (
  chartId: string,
  data: Partial<TChartWrite>,
  onlyIf: TChartUpdateCondition | undefined,
  context: TV3ChartOperationContext
): Promise<TChartResourceRow | Response> => {
  try {
    return await updateChartRow(chartId, data, onlyIf);
  } catch (error) {
    if (isUniqueConstraintError(error)) return chartNameTaken(context);
    if (!isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) throw error;
    if (onlyIf && (await getChartResourceRow(chartId))) return chartTypeChanged(context);
    // Deleted since it was loaded: the same 403 as a chart that never existed.
    return problemForbidden(context.requestId, undefined, context.instance);
  }
};

/**
 * `PATCH /api/v3/charts/{chartId}` → 200 `{ data }`.
 *
 * Needs write access to the chart's workspace and, as every chart write does, to its Feedback Dataset
 * while that is assigned to the workspace (`refuseChartDatasetWrite`). The chart may sit on several
 * dashboards, and the edit shows on every one of them — `dashboards` in the response names them.
 */
export async function updateV3Chart({
  chartId,
  body,
  auditLog,
  ...context
}: TV3ChartWriteContext & { chartId: string; body: TV3ChartUpdateBody }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, chartId });

  try {
    const loaded = await loadAuthorizedChart(chartId, "readWrite", context);
    if (loaded instanceof Response) return loaded;
    const changesWhatItReads = body.query !== undefined || body.type !== undefined;
    const refused = await refuseChartDatasetWrite(loaded, context, { evenIfUngrantable: changesWhatItReads });
    if (refused) return refused;

    const dataset =
      body.query === undefined
        ? undefined
        : await loadDatasetChartFields(
            context.authentication,
            loaded.access,
            loaded.row.feedbackDirectoryId,
            body.query,
            { checkTopics: true }
          );
    const topicsUnavailable = refuseTopicsUnavailable(dataset, context);
    if (topicsUnavailable) return topicsUnavailable;
    const update = chartUpdateOf(body, loaded.row, dataset);
    if (!update.ok) return refuseChartQuery(update.issues, context);

    if (Object.keys(update.data).length === 0) {
      return problemBadRequest(requestId, "Nothing to update", {
        instance,
        invalid_params: [{ name: "body", reason: "Send at least one of name, type, query or config." }],
      });
    }

    const typeRefused = await refuseTypeUntilUpgraded(body.type, context);
    if (typeRefused) return typeRefused;

    const row = await writeChartUpdate(
      chartId,
      update.data,
      changesWhatItReads
        ? {
            type: loaded.row.type,
            // A new type without a query was checked with the stored one, so it holds only for that.
            ...(body.query === undefined && { query: loaded.row.query as Prisma.InputJsonValue }),
          }
        : undefined,
      context
    );
    if (row instanceof Response) return row;

    const chart = serializeV3Chart(row);
    if (auditLog) {
      auditLog.targetId = chart.id;
      auditLog.organizationId = loaded.access.organizationId;
      auditLog.oldObject = serializeV3Chart(loaded.row);
      auditLog.newObject = chart;
    }

    return successResponse(chart, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "charts.update" });
  }
}

/**
 * `DELETE /api/v3/charts/{chartId}` → 204 for a chart on no dashboard. A chart still on one answers 409
 * `chart_in_use` naming them in `details.dashboards`; there is no force option. Needs write access to the
 * chart's workspace and, while its Feedback Dataset is assigned there, to the dataset
 * (`refuseChartDatasetWrite`).
 */
export async function deleteV3Chart({
  chartId,
  auditLog,
  ...context
}: TV3ChartWriteContext & { chartId: string }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, chartId });

  try {
    const loaded = await loadAuthorizedChart(chartId, "readWrite", context);
    if (loaded instanceof Response) return loaded;
    const refused = await refuseChartDatasetWrite(loaded, context, { evenIfUngrantable: false });
    if (refused) return refused;

    const result = await deleteChartRow(chartId);
    if (result.kind === "inUse") return problemChartInUse(requestId, result.dashboards, instance);
    if (result.kind === "gone") return problemForbidden(requestId, undefined, instance);

    if (auditLog) {
      auditLog.targetId = chartId;
      auditLog.organizationId = loaded.access.organizationId;
      auditLog.oldObject = serializeV3Chart(loaded.row);
    }

    return noContentResponse({ requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "charts.delete" });
  }
}

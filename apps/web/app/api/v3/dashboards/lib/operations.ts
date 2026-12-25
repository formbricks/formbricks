import "server-only";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { getSessionUserId } from "@/app/api/v3/charts/lib/access";
import { dashboardFull } from "@/app/api/v3/charts/lib/problems";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { createWithCopyNameRetries } from "@/app/api/v3/lib/copy-name-retry";
import {
  type TDashboardsAccessContext,
  getDashboardReadSubject,
  getViewerAccessReader,
  queueViewedAsAudit,
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  CURSOR_VERSION,
  buildKeysetPage,
  computeFilterFingerprint,
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "@/app/api/v3/lib/keyset-cursor";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemUnauthorized,
  problemUnprocessableContent,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { capturePostHogEvent } from "@/lib/posthog";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { getViewerAccessSummary } from "@/modules/ee/dashboard-access/lib/viewer-data-access";
import { type TV3DashboardOperationContext, authorizeLoadedDashboard } from "./access";
import {
  createViewerDashboardListScope,
  getReadablePageIds,
  limitEmbeddedChartDashboards,
  refuseUnlessDashboardOpenable,
} from "./dashboard-read-access";
import { type TDashboardFiltersParam, findUnknownEmbeddedFilterFields } from "./embedded-filter-fields";
import { canManageDashboardAccess, ineligiblePageTeams, pageAccessDenied } from "./page-access";
import { type TDashboardReplaceResult, replaceDashboardRow } from "./replace-service";
import {
  type TV3DashboardCreateBody,
  type TV3DashboardDuplicateBody,
  type TV3DashboardFiltersBody,
  type TV3DashboardLayoutBody,
  type TV3DashboardListQuery,
  type TV3DashboardRenameBody,
  type TV3DashboardReplaceBody,
  findInvalidDashboardFilters,
} from "./schemas";
import { serializeV3Dashboard, serializeV3DashboardListItem } from "./serializers";
import {
  type TDashboardResourceRow,
  createDashboardRow,
  deleteDashboardRow,
  duplicateDashboardRow,
  getDashboardResourceRow,
  getDashboardWorkspaceRow,
  listDashboardRows,
  listReadableDashboardRows,
  renameDashboardRow,
} from "./service";

type TV3DashboardWriteContext = TV3DashboardOperationContext & { auditLog?: TV3AuditLog };

/**
 * A list read with View as is audited once, against the workspace, whatever it returned: the list itself
 * names no single dashboard.
 */
const queueViewedAsListAudit = async (access: TDashboardsAccessContext): Promise<void> => {
  if (!access.viewAs) return;
  await queueAuditEventBackground({
    action: "viewedAs",
    targetType: "workspace",
    userId: access.viewAs.actorUserId,
    userType: "user",
    targetId: access.workspaceId,
    organizationId: access.organizationId,
    status: "success",
    newObject: { workspaceId: access.workspaceId, viewedAsUserId: access.viewAs.userId },
  });
};

/** 409 for a name another dashboard in the workspace already has. */
export const dashboardNameTaken = ({ requestId, instance }: TV3DashboardOperationContext): Response =>
  problemConflict(requestId, "A dashboard with this name already exists in this workspace.", instance);

/** A write raced a delete: the same 403 as a dashboard that never existed. */
export const isGoneError = (error: unknown): boolean =>
  isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound);

const DASHBOARDS_CURSOR_KIND = "dashboards";
const DASHBOARDS_SORT = "-createdAt";

/**
 * `GET /api/v3/dashboards` → 200 `{ data, meta: { limit, nextCursor } }`, newest first, each with a
 * `widgetCount` instead of its widgets. `filter[chartId][eq]` lists the dashboards that hold a chart.
 */
export async function listV3Dashboards({
  query,
  authentication,
  requestId,
  instance,
  viewAs,
}: TV3DashboardOperationContext & { query: TV3DashboardListQuery }): Promise<Response> {
  const log = logger.withContext({ requestId, workspaceId: query.workspaceId });

  try {
    // A Dashboard viewer lists the dashboards of a workspace their team is granted (ADR-0025).
    const access = await requireDashboardsAccess(
      authentication,
      query.workspaceId,
      "read",
      requestId,
      instance,
      { allowDashboardViewer: true, viewAs }
    );
    if (access instanceof Response) return access;

    const filter = {
      workspaceId: access.workspaceId,
      nameContains: query["filter[name][contains]"],
      chartId: query["filter[chartId][eq]"],
    };
    const fp = computeFilterFingerprint(filter);
    // A Dashboard Viewer lists only the dashboards their team dashboard limits leave them, counted and
    // matched by the pages they can open (ENG-7472).
    const subject = access.asDashboardViewer ? getDashboardReadSubject(authentication, access) : null;
    const viewerScope = subject
      ? createViewerDashboardListScope(subject, access.workspaceId, filter.chartId)
      : null;

    let cursor: { value: string; id: string } | null = null;
    if (query.cursor) {
      try {
        cursor = decodeKeysetCursor(query.cursor, {
          kind: DASHBOARDS_CURSOR_KIND,
          sortBy: DASHBOARDS_SORT,
          fp,
        });
      } catch (error) {
        const reason = error instanceof InvalidInputError ? error.message : "The cursor is invalid.";
        return problemBadRequest(requestId, "Invalid query parameters", {
          instance,
          invalid_params: [{ name: "cursor", reason }],
        });
      }
    }

    const scan = viewerScope
      ? await listReadableDashboardRows({
          filter,
          cursor,
          limit: query.limit,
          readable: viewerScope.readable,
        })
      : { rows: await listDashboardRows({ filter, cursor, limit: query.limit }), resumeAfter: null };
    const built = buildKeysetPage({
      rows: scan.rows,
      limit: query.limit,
      kind: DASHBOARDS_CURSOR_KIND,
      sortBy: DASHBOARDS_SORT,
      fp,
      sortValue: (row) => row.createdAt,
    });
    // A Dashboard Viewer's walk stopped at its ceiling: the next page resumes after the last candidate read.
    const page = built.page;
    const nextCursor = scan.resumeAfter
      ? encodeKeysetCursor({
          version: CURSOR_VERSION,
          kind: DASHBOARDS_CURSOR_KIND,
          sortBy: DASHBOARDS_SORT,
          fp,
          value: scan.resumeAfter.createdAt.toISOString(),
          id: scan.resumeAfter.id,
        })
      : built.nextCursor;

    await queueViewedAsListAudit(access);

    return successListResponse(
      page.map((row) =>
        serializeV3DashboardListItem(
          viewerScope ? { ...row, _count: { widgets: viewerScope.widgetCount(row.id) } } : row
        )
      ),
      { limit: query.limit, nextCursor },
      { requestId }
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.list" });
  }
}

/**
 * `GET /api/v3/dashboards/{dashboardId}` → 200 `{ data }` with every widget and its full chart, and the
 * dashboard filters, so one call tells a caller what is on the dashboard. Each widget then fetches its own
 * data through the dashboard (`getV3DashboardChartData`), so one slow chart never holds up the rest.
 */
export async function getV3Dashboard({
  dashboardId,
  ...context
}: TV3DashboardOperationContext & { dashboardId: string }): Promise<Response> {
  const log = logger.withContext({ requestId: context.requestId, dashboardId });

  try {
    const loaded = await authorizeLoadedDashboard(
      await getDashboardResourceRow(dashboardId),
      "read",
      context,
      { allowDashboardViewer: true, viewAs: context.viewAs }
    );
    if (loaded instanceof Response) return loaded;
    const { row, access } = loaded;

    // A Dashboard Viewer sees the dashboard only if a team dashboard limit leaves it to them, and then
    // only the pages they can open, with their widgets; none open answers like no dashboard (ENG-7472).
    const refused = await refuseUnlessDashboardOpenable(access, row.id, context);
    if (refused) return refused;
    const readable = await getReadablePageIds(
      access,
      row.pages.map(({ id }) => id),
      context.authentication
    );
    if (readable.size === 0) return problemForbidden(context.requestId, undefined, context.instance);
    // Each chart names only the dashboards the reader can open, too.
    const visible = {
      ...row,
      pages: row.pages.filter(({ id }) => readable.has(id)),
      widgets: await limitEmbeddedChartDashboards(
        access,
        row.widgets.filter(({ pageId }) => readable.has(pageId)),
        context.authentication
      ),
    };
    const datasetIds = visible.widgets.flatMap(({ chart }) => (chart ? [chart.feedbackDirectoryId] : []));
    const viewerAccess = await getViewerAccessSummary(getViewerAccessReader(access), datasetIds);
    await queueViewedAsAudit(access, row.id);

    return successResponse(
      { ...serializeV3Dashboard(visible), viewerAccess },
      { requestId: context.requestId }
    );
  } catch (error) {
    return mapV3ThrownError(error, {
      log,
      requestId: context.requestId,
      instance: context.instance,
      operation: "dashboards.get",
    });
  }
}

/**
 * `POST /api/v3/dashboards` → 201 `{ data }` with `Location`. Needs write access to the workspace; a name
 * already used there answers 409.
 */
export async function createV3Dashboard({
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { body: TV3DashboardCreateBody }): Promise<Response> {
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

    let row: TDashboardResourceRow;
    try {
      row = await createDashboardRow({
        workspaceId: access.workspaceId,
        name: body.name,
        createdBy: getSessionUserId(authentication),
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) return dashboardNameTaken(context);
      throw error;
    }

    const dashboard = serializeV3Dashboard(row);
    if (auditLog) {
      auditLog.targetId = dashboard.id;
      auditLog.organizationId = access.organizationId;
      auditLog.newObject = dashboard;
    }

    const sessionUserId = getSessionUserId(authentication);
    if (sessionUserId) {
      capturePostHogEvent(
        sessionUserId,
        "dashboard_created",
        { dashboard_id: dashboard.id },
        { organizationId: access.organizationId, workspaceId: access.workspaceId }
      );
    }

    return createdResponse(dashboard, { location: `/api/v3/dashboards/${dashboard.id}`, requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.create" });
  }
}

/**
 * `PATCH /api/v3/dashboards/{dashboardId}` → 200 `{ data }`: a rename, which moves `updatedAt` so an
 * editor holding the dashboard from before is told on save. The layout is saved with `PUT`.
 */
export async function renameV3Dashboard({
  dashboardId,
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string; body: TV3DashboardRenameBody }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    const loaded = await authorizeLoadedDashboard(
      await getDashboardResourceRow(dashboardId),
      "readWrite",
      context
    );
    if (loaded instanceof Response) return loaded;

    let row: TDashboardResourceRow;
    try {
      row = await renameDashboardRow(dashboardId, body.name);
    } catch (error) {
      if (isUniqueConstraintError(error)) return dashboardNameTaken(context);
      if (isGoneError(error)) return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    const dashboard = serializeV3Dashboard(row);
    if (auditLog) {
      auditLog.targetId = dashboard.id;
      auditLog.organizationId = loaded.access.organizationId;
      auditLog.oldObject = { id: loaded.row.id, name: loaded.row.name };
      auditLog.newObject = { id: dashboard.id, name: dashboard.name };
    }

    return successResponse(dashboard, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.rename" });
  }
}

/**
 * `POST /api/v3/dashboards/{dashboardId}/duplicate` → 201 `{ data }` with `Location`.
 *
 * The copy shares the original's charts: its widgets point at the same charts, in the same layout, so an
 * edit to one of those charts shows on both dashboards. Duplicate a chart and repoint the copy's widget
 * to change it for one dashboard only.
 */
export async function duplicateV3Dashboard({
  dashboardId,
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string; body: TV3DashboardDuplicateBody }): Promise<Response> {
  const { authentication, requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    const loaded = await authorizeLoadedDashboard(
      await getDashboardResourceRow(dashboardId),
      "readWrite",
      context
    );
    if (loaded instanceof Response) return loaded;

    const created = await createWithCopyNameRetries(
      () =>
        duplicateDashboardRow({
          sourceId: dashboardId,
          name: body.name,
          createdBy: getSessionUserId(authentication),
        }),
      { nameChosen: body.name !== undefined }
    );
    if (created.nameTaken) return dashboardNameTaken(context);

    const row = created.value;
    if (!row) return problemForbidden(requestId, undefined, instance);

    const dashboard = serializeV3Dashboard(row);
    if (auditLog) {
      auditLog.targetId = dashboard.id;
      auditLog.organizationId = loaded.access.organizationId;
      auditLog.newObject = { ...dashboard, duplicatedFrom: dashboardId };
    }

    return createdResponse(dashboard, { location: `/api/v3/dashboards/${dashboard.id}`, requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.duplicate" });
  }
}

/**
 * `DELETE /api/v3/dashboards/{dashboardId}` → 204. Its widgets go with it; every chart stays, including
 * charts no other dashboard holds.
 */
export async function deleteV3Dashboard({
  dashboardId,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    const loaded = await authorizeLoadedDashboard(
      await getDashboardResourceRow(dashboardId),
      "readWrite",
      context
    );
    if (loaded instanceof Response) return loaded;

    try {
      await deleteDashboardRow(dashboardId);
    } catch (error) {
      if (isGoneError(error)) return problemForbidden(requestId, undefined, instance);
      throw error;
    }

    if (auditLog) {
      auditLog.targetId = dashboardId;
      auditLog.organizationId = loaded.access.organizationId;
      auditLog.oldObject = serializeV3Dashboard(loaded.row);
    }

    return noContentResponse({ requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.delete" });
  }
}

/** A whole-dashboard write that did not happen, as the response that says why. */
const refuseDashboardReplace = (
  result: Exclude<TDashboardReplaceResult, { kind: "ok" }>,
  expectedUpdatedAt: string,
  { requestId, instance }: TV3DashboardOperationContext
): Response => {
  const widgetsProblem = (reason: string) =>
    problemUnprocessableContent(requestId, "The widgets do not match the dashboard", {
      instance,
      invalid_params: [{ name: "widgets", reason }],
    });

  switch (result.kind) {
    case "gone":
      return problemForbidden(requestId, undefined, instance);
    case "stale":
      return problemConflict(
        requestId,
        "The dashboard changed since your read, so nothing was saved. Read it again, then retry.",
        instance,
        { details: { expectedUpdatedAt, currentUpdatedAt: result.currentUpdatedAt.toISOString() } }
      );
    case "unknownWidgets":
      return widgetsProblem(`Not on this dashboard: ${result.widgetIds.join(", ")}.`);
    case "unknownPages":
      return problemUnprocessableContent(requestId, "The pages do not match the dashboard", {
        instance,
        invalid_params: [
          { name: "pages", reason: `Not pages of this dashboard: ${result.pageIds.join(", ")}.` },
        ],
      });
    case "duplicateChart":
      return problemConflict(
        requestId,
        `Chart ${result.chartId} appears twice on one page. A chart appears at most once per page.`,
        instance
      );
    case "invalidWidget":
      return problemUnprocessableContent(requestId, "A widget is not valid", {
        instance,
        invalid_params: [{ name: `widgets[${result.index}].${result.name}`, reason: result.reason }],
      });
    case "full":
      return dashboardFull({ requestId, instance });
    case "accessDenied":
      return pageAccessDenied({ requestId, instance });
    case "ineligibleTeams":
      return ineligiblePageTeams(result.teamIds, { requestId, instance }, "pages");
    case "missingWidgets":
      return widgetsProblem(
        `List every widget on the dashboard; missing: ${result.widgetIds.join(", ")}. A rearrange never removes a widget — take a chart off the dashboard by removing its widget.`
      );
    case "overlap":
      return problemUnprocessableContent(requestId, "Two widgets overlap", {
        instance,
        invalid_params: [
          {
            name: "widgets",
            reason: `Widgets ${result.widgetIds[0]} and ${result.widgetIds[1]} overlap. Widgets may leave gaps but not overlap.`,
          },
        ],
      });
  }
  throw new Error("Unhandled dashboard replace refusal", { cause: result satisfies never });
};

/** Runs a whole-dashboard write and answers with the dashboard, or with why it was refused. */
const runDashboardReplace = async (
  {
    dashboardId,
    expectedUpdatedAt,
    auditLog,
    context,
  }: {
    dashboardId: string;
    expectedUpdatedAt: string;
    auditLog?: TV3AuditLog;
    context: TV3DashboardOperationContext;
  },
  write: (access: V3WorkspaceContext) => Promise<TDashboardReplaceResult>,
  /** Checks the write needs the caller's access for; a `Response` refuses it before anything is written. */
  precheck?: (access: V3WorkspaceContext) => Promise<Response | null>
): Promise<Response> => {
  const loaded = await authorizeLoadedDashboard(
    await getDashboardWorkspaceRow(dashboardId),
    "readWrite",
    context
  );
  if (loaded instanceof Response) return loaded;
  const refused = precheck ? await precheck(loaded.access) : null;
  if (refused) return refused;

  let result: TDashboardReplaceResult;
  try {
    result = await write(loaded.access);
  } catch (error) {
    if (isUniqueConstraintError(error)) return dashboardNameTaken(context);
    throw error;
  }
  if (result.kind !== "ok") return refuseDashboardReplace(result, expectedUpdatedAt, context);

  const dashboard = serializeV3Dashboard(result.row);
  if (auditLog) {
    auditLog.targetId = dashboard.id;
    auditLog.organizationId = loaded.access.organizationId;
    auditLog.oldObject = result.previous;
    // Page team limits are part of what a save records: a limit change is an access change (ENG-7481).
    auditLog.newObject = {
      name: dashboard.name,
      filters: dashboard.filters,
      openFilters: dashboard.openFilters,
      pages: dashboard.pages,
      widgets: dashboard.widgets.map(({ id, pageId, layout, order }) => ({ id, pageId, layout, order })),
    };
  }

  return successResponse(dashboard, { requestId: context.requestId });
};

/** The 422 every refused filters write answers, naming each problem; `null` when there is none. */
const refuseFilterIssues = (
  issues: InvalidParam[],
  { requestId, instance }: Pick<TV3DashboardOperationContext, "requestId" | "instance">
): Response | null =>
  issues.length === 0
    ? null
    : problemUnprocessableContent(requestId, "The dashboard filters are not valid", {
        instance,
        invalid_params: issues,
      });

/** The filter lists a write sends; a list left out stays as it is saved. */
type TSentFilters = Partial<
  Record<TDashboardFiltersParam, readonly (TDashboardFilter & { values: string[] })[]>
>;

const sentFilterLists = (sent: TSentFilters) =>
  (["filters", "openFilters"] as const).flatMap((param) => {
    const filters = sent[param];
    return filters ? [{ param, filters }] : [];
  });

/**
 * A filters write that names an embedded-data key no kept widget's Feedback Dataset has, as the 422 naming
 * each; `null` when every key is one a chart reads (or was already saved).
 */
const refuseUnknownEmbeddedFilterFields = async ({
  dashboardId,
  sent,
  widgetIds,
  access,
  context: { authentication, requestId, instance },
}: {
  dashboardId: string;
  sent: TSentFilters;
  widgetIds?: readonly string[];
  access: V3WorkspaceContext;
  context: TV3DashboardOperationContext;
}): Promise<Response | null> => {
  const lists = sentFilterLists(sent);
  if (lists.length === 0) return null;
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return problemUnauthorized(requestId, "Not authenticated", instance);
  const canReadDataset = async (datasetId: string) =>
    (await refuseUnlessFeedbackDatasetAccess(
      authentication,
      access,
      datasetId,
      "read",
      requestId,
      instance
    )) === null;
  const issues = await Promise.all(
    lists.map((list) =>
      findUnknownEmbeddedFilterFields({ dashboardId, ...list, widgetIds, access, actor, canReadDataset })
    )
  );
  return refuseFilterIssues(issues.flat(), { requestId, instance });
};

/**
 * Filters that are well-shaped but cannot be saved (a field outside the catalog, an operator the field
 * refuses, a repeated id, a value the field cannot take, values past the picks budget), as the 422 naming
 * each at `filters.<index>.<key>` or `openFilters.<index>.<key>`; `null` when there is none. Runs before
 * anything is read or written (ENG-7061).
 */
const refuseInvalidFilters = (
  sent: TSentFilters,
  context: Pick<TV3DashboardOperationContext, "requestId" | "instance">
): Response | null =>
  refuseFilterIssues(
    sentFilterLists(sent).flatMap(({ param, filters }) =>
      findInvalidDashboardFilters(filters).map(({ path, message, code }) => ({
        name: [param, ...path].join("."),
        reason: message,
        ...(code && { code }),
      }))
    ),
    context
  );

/**
 * `PUT /api/v3/dashboards/{dashboardId}` → 200 `{ data }`: the name, every widget's place and, when sent,
 * the locked and Open filters in one transaction, or nothing. Widgets left out are removed. A stale `updatedAt` answers 409 with the
 * current one in `details`.
 */
export async function replaceV3Dashboard({
  dashboardId,
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string; body: TV3DashboardReplaceBody }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  const invalidFilters = refuseInvalidFilters(body, context);
  if (invalidFilters) return invalidFilters;

  try {
    // Asked only when the save carries team limits: an unchanged limit sent back needs no permission, and
    // the write decides which limits change against its own read.
    const sendsTeamLimits = body.pages?.some((page) => page.teamIds !== undefined) ?? false;
    return await runDashboardReplace(
      { dashboardId, expectedUpdatedAt: body.expectedUpdatedAt, auditLog, context },
      async (access) =>
        replaceDashboardRow({
          dashboardId,
          workspaceId: access.workspaceId,
          expectedUpdatedAt: new Date(body.expectedUpdatedAt),
          name: body.name,
          filters: body.filters,
          openFilters: body.openFilters,
          pages: body.pages,
          widgets: body.widgets,
          canManageAccess: sendsTeamLimits
            ? await canManageDashboardAccess(context.authentication, dashboardId, access.organizationId)
            : false,
        }),
      (access) =>
        refuseUnknownEmbeddedFilterFields({
          dashboardId,
          sent: body,
          widgetIds: body.widgets.flatMap(({ widgetId }) => (widgetId ? [widgetId] : [])),
          access,
          context,
        })
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.replace" });
  }
}

/**
 * The MCP rearrange: moves and resizes every widget at once, keeping the name and the order. Refused
 * unless it lists exactly the current widgets, so it never removes one by leaving it out.
 */
export async function updateV3DashboardLayout({
  dashboardId,
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string; body: TV3DashboardLayoutBody }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  try {
    return await runDashboardReplace(
      { dashboardId, expectedUpdatedAt: body.expectedUpdatedAt, auditLog, context },
      (access) =>
        replaceDashboardRow({
          dashboardId,
          workspaceId: access.workspaceId,
          expectedUpdatedAt: new Date(body.expectedUpdatedAt),
          widgets: body.widgets,
          requireEveryWidget: true,
        })
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.layout" });
  }
}

/**
 * The MCP `set_dashboard_filters`: replaces the dashboard's locked filters, its Open filters, or both,
 * keeping its name and every widget — the `filters` and `openFilters` of
 * `PUT /api/v3/dashboards/{dashboardId}` without the rest of the save. An empty list removes every filter of
 * its kind; a list left out stays as it is. A stale `expectedUpdatedAt` answers 409, and an embedded-data
 * key none of the dashboard's charts reads, or a number comparison on a key that is not a number there,
 * 422, as the save does.
 */
export async function setV3DashboardFilters({
  dashboardId,
  body,
  auditLog,
  ...context
}: TV3DashboardWriteContext & { dashboardId: string; body: TV3DashboardFiltersBody }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, dashboardId });

  const invalidFilters = refuseInvalidFilters(body, context);
  if (invalidFilters) return invalidFilters;

  try {
    return await runDashboardReplace(
      { dashboardId, expectedUpdatedAt: body.expectedUpdatedAt, auditLog, context },
      (access) =>
        replaceDashboardRow({
          dashboardId,
          workspaceId: access.workspaceId,
          expectedUpdatedAt: new Date(body.expectedUpdatedAt),
          filters: body.filters,
          openFilters: body.openFilters,
        }),
      (access) => refuseUnknownEmbeddedFilterFields({ dashboardId, sent: body, access, context })
    );
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.filters" });
  }
}

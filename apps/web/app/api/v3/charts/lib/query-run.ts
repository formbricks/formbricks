import "server-only";
import type { TChartQuery, TCubeFilter } from "@formbricks/types/analysis";
import {
  applyV3OperationRateLimit,
  holdV3OperationSlot,
  withV3OperationSlot,
} from "@/app/api/v3/lib/operation-rate-limit";
import { type InvalidParam, problemBadGateway } from "@/app/api/v3/lib/response";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { getOrganization } from "@/lib/organization/service";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { CubeQueryError } from "@/modules/ee/analysis/api/lib/cube-client";
import { narrowWithFilters } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import { validateChartQuery } from "@/modules/ee/analysis/lib/chart-query-validator";
import type { TDatasetChartFields } from "@/modules/ee/analysis/lib/field-catalog";
import type { TV3ChartOperationContext } from "./access";

/** What every chart read shares, whether it is one Cube query or a Response table's few. */

/**
 * The chart query operations — preview, data and (in field-operations) field values. They share one
 * budget, 600 per minute per user or API key, instead of the v3 default: every dashboard widget fetches
 * its own data, so a dashboard load is one query per chart (ADR 0002). The budget is charged here rather
 * than by the route wrapper, so an MCP call spends from the same one.
 */
export const applyChartQueryRateLimit = (context: TV3ChartOperationContext): Promise<Response | null> =>
  applyV3OperationRateLimit({ config: rateLimitConfigs.api.v3ChartQueries, ...context });

/** Run a Cube query holding one of the caller's in-flight chart query slots. */
export const withChartQuerySlot = (
  context: TV3ChartOperationContext,
  query: () => Promise<Response>
): Promise<Response> =>
  withV3OperationSlot({ config: rateLimitConfigs.api.v3ChartQueriesInFlight, ...context }, query);

/**
 * Run one Cube query of an operation that runs several, holding an in-flight chart query slot for that
 * query alone: `refused` when every slot is taken, else the query's `value`.
 */
export const holdChartQuerySlot = <T>(
  context: TV3ChartOperationContext,
  query: () => Promise<T>
): Promise<{ value: T } | { refused: Response }> =>
  holdV3OperationSlot({ config: rateLimitConfigs.api.v3ChartQueriesInFlight, ...context }, query);

/** Every slot stayed taken for one query of an operation that runs several; `response` says so to the caller. */
export class ChartQuerySlotRefusedError extends Error {
  constructor(readonly response: Response) {
    super("Every chart query slot stayed taken");
    this.name = "ChartQuerySlotRefusedError";
  }
}

/**
 * A chart query that could not run: Cube unreachable, rejected, or out of time. Cube's own error never
 * reaches the caller — it can name members or infrastructure — only whether it timed out.
 */
export const cubeFailure = (
  error: CubeQueryError,
  { requestId, instance }: TV3ChartOperationContext
): Response =>
  problemBadGateway(
    requestId,
    error.timedOut
      ? "The chart query took too long and was stopped. Narrow the date range or the grouping and try again."
      : "The chart query could not be run. Try again shortly.",
    instance
  );

/** The zone an organization's calendar days are cut in, as Cube reads every date range of its charts. */
export const getOrganizationReportingTimeZone = async (organizationId: string): Promise<string> =>
  getReportingTimeZone((await getOrganization(organizationId))?.displayTimeZone);

/** The query with `extraFilters` added to its filters, as far as an unvalidated query has any. */
export const withExtraFilters = (query: unknown, extraFilters: readonly TCubeFilter[]): unknown => {
  if (typeof query !== "object" || query === null) return query;
  const saved = (query as { filters?: unknown }).filters;
  return { ...query, filters: [...(Array.isArray(saved) ? saved : []), ...extraFilters] };
};

/**
 * Validate a dashboard's picks as filters of the query they narrow: alone first, under the name `picks`, so
 * a problem is named as the caller's pick rather than as the saved chart's filter; then ANDed onto the
 * (already valid) saved filters, so the query that runs keeps to the same budgets as any other —
 * `MAX_FILTER_CONDITIONS` and `MAX_ANSWER_RULES` across the saved filters and the picks together.
 */
export const validatePicks = (
  query: TChartQuery,
  extraFilters: readonly TCubeFilter[],
  dataset: TDatasetChartFields | undefined
): { ok: true; filters: TCubeFilter[] } | { ok: false; issues: InvalidParam[] } => {
  if (extraFilters.length === 0) return { ok: true, filters: [] };
  const options = { path: "picks", timeBuckets: false, legacyDateRanges: true, dataset } as const;
  const checked = validateChartQuery({ ...query, filters: extraFilters }, options);
  if (!checked.ok) return { ok: false, issues: checked.issues };
  const filters = checked.query.filters ?? [];
  const combined = validateChartQuery(narrowWithFilters(query, filters), options);
  return combined.ok ? { ok: true, filters } : { ok: false, issues: combined.issues };
};

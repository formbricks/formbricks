import "server-only";
import { MAX_DASHBOARD_WIDGETS } from "@/app/api/v3/dashboards/lib/schemas";
import {
  type InvalidParam,
  problemBadGateway,
  problemConflict,
  problemUnprocessableContent,
} from "@/app/api/v3/lib/response";
import { isNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import type { TDatasetChartFields } from "@/modules/ee/analysis/lib/field-catalog";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";
import type { TV3ChartOperationContext } from "./access";

/** The chart query validator's refusal: 422 naming every problem it found, in the query or its date range. */
export const refuseChartQuery = (
  invalidParams: InvalidParam[],
  { requestId, instance }: TV3ChartOperationContext,
  detail = "The chart query is not valid"
): Response =>
  problemUnprocessableContent(requestId, detail, {
    instance,
    invalid_params: invalidParams,
  });

/**
 * 502 when a query being written or previewed names a topic field and Hub could not answer for the dataset's
 * topics (ENG-6989): a fault upstream the caller may retry, not one in the query. `null` otherwise.
 */
export const refuseTopicsUnavailable = (
  dataset: TDatasetChartFields | undefined,
  { requestId, instance }: TV3ChartOperationContext
): Response | null =>
  dataset?.topics?.status === "unavailable"
    ? problemBadGateway(requestId, "The topics could not be loaded. Try again shortly.", instance)
    : null;

/** 409 for a name another chart in the workspace already has; names are how people find charts. */
export const chartNameTaken = ({ requestId, instance }: TV3ChartOperationContext): Response =>
  problemConflict(requestId, "A chart with this name already exists in this workspace.", instance);

/** 409 for an update checked against a type the chart no longer has. */
export const chartTypeChanged = ({ requestId, instance }: TV3ChartOperationContext): Response =>
  problemConflict(
    requestId,
    "The chart's type or query was changed meanwhile. Read the chart again and retry.",
    instance
  );

/** 409 for an add to a dashboard at the widget cap a whole-dashboard save carries. */
export const dashboardFull = ({ requestId, instance }: { requestId: string; instance?: string }): Response =>
  problemConflict(
    requestId,
    `This dashboard already holds ${MAX_DASHBOARD_WIDGETS} widgets, the most it can. Remove one first.`,
    instance
  );

/**
 * 409 for an add with no auto-placed slot left: the grid's first open slot is below its last row, so the
 * widget could not be carried by a whole-dashboard save.
 */
export const dashboardNoSpace = ({
  requestId,
  instance,
}: {
  requestId: string;
  instance?: string;
}): Response =>
  problemConflict(
    requestId,
    "The dashboard has no free space left: a new widget goes in the first open slot, and none remains above the grid's last row. Move or remove a widget first.",
    instance
  );

/** The chart types an instance offers only once its online upgrade has finished, by their name in a sentence. */
const TYPES_AFTER_UPGRADE: Partial<Record<TChartType, string>> = {
  // Reads data the 6.1 online upgrade migrates.
  matrix: "Matrix charts",
  // Newer than the online upgrade, whose old pods would fail on a chart of a type they do not know.
  response_table: "Response tables",
  key_drivers: "Key drivers charts",
};

/**
 * No chart of a type that needs the online upgrade may be created or switched to until it has finished.
 * Checked per request: activation only moves forward, and a running pod sees it from
 * the database without a redeploy.
 */
export const refuseTypeUntilUpgraded = async (
  type: TChartType | undefined,
  { requestId, instance }: TV3ChartOperationContext
): Promise<Response | null> => {
  const name = type && TYPES_AFTER_UPGRADE[type];
  if (!name || (await isNewReleaseWorkEnabled())) return null;
  return problemUnprocessableContent(requestId, `${name} are not available yet`, {
    instance,
    invalid_params: [
      {
        name: "type",
        reason: `${name} become available once this instance finishes its online upgrade. Use another chart type until then.`,
      },
    ],
  });
};

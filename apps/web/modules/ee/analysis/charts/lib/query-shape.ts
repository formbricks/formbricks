import type { TChartQuery } from "@formbricks/types/analysis";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";

/** A Response table's query is its own; every other chart type's is a Cube query (ADR-0119). */
export type TQueryShape = "cube" | "responseTable";

export const getQueryShape = (chartType: TChartType): TQueryShape =>
  chartType === "response_table" ? "responseTable" : "cube";

/** Whether a query has something to show: columns, or a measure. */
const hasContent = (query: TChartQuery): boolean =>
  isResponseTableQuery(query) ? query.columns.length > 0 : (query.measures?.length ?? 0) > 0;

/**
 * The query to go on with when the editor switches between a Response table and any other type. The two share
 * their filters and date range, so those come along; columns, measures and groupings mean nothing to the other
 * shape, which starts from what it last held (`remembered`), or empty.
 */
export const switchQueryShape = ({
  query,
  remembered,
  to,
}: {
  query: TChartQuery | undefined;
  remembered: TChartQuery | undefined;
  to: TQueryShape;
}): { query: TChartQuery; canRun: boolean } => {
  const {
    filters: _filters,
    timeDimensions: rememberedTime,
    ...own
  } = remembered ?? (to === "responseTable" ? { columns: [] } : {});
  const { filters, timeDimensions } = query ?? remembered ?? {};
  const granularity = to === "cube" ? rememberedTime?.[0]?.granularity : undefined;
  const time = timeDimensions?.map(({ granularity: _granularity, ...rest }) => ({
    ...rest,
    ...(granularity ? { granularity } : {}),
  }));
  const next: TChartQuery = {
    ...own,
    ...(filters ? { filters } : {}),
    ...(time ? { timeDimensions: time } : {}),
  };
  return { query: next, canRun: hasContent(next) };
};

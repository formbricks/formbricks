import type { TChartQuery } from "@formbricks/types/analysis";
import {
  buildKeyDriversQuery,
  parseKeyDriversState,
} from "@/modules/ee/analysis/charts/lib/key-drivers-builder";
import {
  buildResponseTableQuery,
  parseResponseTableState,
} from "@/modules/ee/analysis/charts/lib/response-table-builder";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";

/**
 * What a chart type's builder form can hold. A Response table's query is its own (ADR-0121), and Key drivers
 * holds one score by topic; every other type shares one form.
 */
export type TQueryShape = "cube" | "responseTable" | "keyDrivers";

export const getQueryShape = (chartType: TChartType): TQueryShape => {
  if (chartType === "response_table") return "responseTable";
  return chartType === "key_drivers" ? "keyDrivers" : "cube";
};

/** Whether a query has something to show: columns, or a measure. */
const hasContent = (query: TChartQuery): boolean =>
  isResponseTableQuery(query) ? query.columns.length > 0 : (query.measures?.length ?? 0) > 0;

/** What a shape starts from when it was not used before: what it can read of the query left behind. */
const startShape = (query: TChartQuery | undefined, to: TQueryShape): TChartQuery => {
  if (to === "responseTable") return buildResponseTableQuery(parseResponseTableState(undefined));
  const readable = isResponseTableQuery(query) ? undefined : query;
  if (to === "cube") return readable ?? {};
  return buildKeyDriversQuery(parseKeyDriversState(readable));
};

/**
 * The query to go on with when the editor switches to a type of another shape. They share their filters and
 * date range, so those come along; the rest starts from what the shape last held (`remembered`), or from what
 * it can read of the query left behind.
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
  const { filters: _filters, timeDimensions: rememberedTime, ...own } = remembered ?? startShape(query, to);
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

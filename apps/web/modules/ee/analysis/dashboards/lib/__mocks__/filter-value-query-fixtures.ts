import type { TCubeFilter } from "@formbricks/types/analysis";
import { type TMemoryRecord, runMemoryDimensionQuery } from "../cube-memory-test-utils";
import type { TDashboardFilter } from "../dashboard-filters";
import { type TFilterValueChart, buildFilterValueQueries, mergeFilterValues } from "../filter-value-query";

export const CLOCK = { timeZone: "UTC", now: new Date("2026-11-03T12:00:00Z") };
export const COLLECTED_AT = "FeedbackRecords.collectedAt";
export const ACCOUNT = "FeedbackRecords.valueText";
export const REGION = "FeedbackRecords.metadataCountry";
export const PRODUCT = "FeedbackRecords.sourceName";
export const CHANNEL = "FeedbackRecords.metadataSource";

export const filter = (id: string, field: string, label = id): TDashboardFilter => ({
  id: `clfi${id.padStart(21, "0")}`,
  field,
  operator: "equals",
  label,
});

export const ACCOUNT_FILTER = filter("1", ACCOUNT, "Account");
export const REGION_FILTER = filter("2", REGION, "Region");
export const PRODUCT_FILTER = filter("3", PRODUCT, "Product");
export const CHANNEL_FILTER = filter("4", CHANNEL, "Channel");
export const FILTERS = [ACCOUNT_FILTER, REGION_FILTER, PRODUCT_FILTER, CHANNEL_FILTER];

export const everyField = () => true;

export const chart = (
  datasetId: string,
  filters: TCubeFilter[] = [],
  dateRange?: [string, string]
): TFilterValueChart => ({
  datasetId,
  query: {
    measures: ["FeedbackRecords.count"],
    filters,
    ...(dateRange ? { timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange }] } : {}),
  },
});

export const record = (
  fields: Partial<Record<string, string>>,
  datasetId = "ds_a"
): TMemoryRecord & { ds: string } => ({
  ds: datasetId,
  [COLLECTED_AT]: "2026-10-01",
  ...fields,
});

/** Run the built queries against in-memory records per dataset, as Cube would, and merge them. */
export const runValues = (
  records: (TMemoryRecord & { ds: string })[],
  input: Parameters<typeof buildFilterValueQueries>[0]
) => {
  const queries = buildFilterValueQueries(input);
  const results = queries.map(({ datasetId, query }) =>
    runMemoryDimensionQuery(
      records.filter((r) => r.ds === datasetId),
      query
    )
  );
  return { queries, ...mergeFilterValues(input.filter.field, results) };
};

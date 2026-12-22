import { type TDashboardFilter } from "../dashboard-filters";

export const SOURCE = "FeedbackRecords.sourceName";

export const A = "clfi000000000000000000001";

export const B = "clfi000000000000000000002";

export const C = "clfi000000000000000000003";

export const filters: TDashboardFilter[] = [
  { id: A, field: SOURCE, operator: "equals", label: "Source" },
  { id: B, field: "FeedbackRecords.valueText", operator: "contains", label: "Answer" },
  { id: C, field: "FeedbackRecords.ed_region", operator: "equals", label: "Region" },
];

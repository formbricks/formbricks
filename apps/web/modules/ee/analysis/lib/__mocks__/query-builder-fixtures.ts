import { type ChartBuilderState, type FilterNode, isFilterGroup } from "../query-builder";

export const baseState: ChartBuilderState = {
  selectedMeasures: ["FeedbackRecords.count"],
  selectedDimensions: [],
  filters: [],
  filterLogic: "and",
  timeDimension: null,
};

/** Compare filter trees without the generated node ids. */
export const stripIds = (nodes: FilterNode[]): unknown[] =>
  nodes.map((node) =>
    isFilterGroup(node)
      ? { logic: node.logic, children: stripIds(node.children) }
      : { field: node.field, operator: node.operator, values: node.values }
  );

import { baseState, stripIds } from "./__mocks__/query-builder-fixtures";
import { describe, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import {
  type ChartBuilderState,
  type FilterNode,
  buildCubeQuery,
  isFilterGroup,
  parseQueryToState,
} from "./query-builder";

describe("query-builder", () => {
  describe("buildCubeQuery", () => {
    test("builds minimal query with measures only", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [],
        filterLogic: "and",
        timeDimension: null,
      };
      const query = buildCubeQuery(config);
      expect(query.measures).toEqual(["FeedbackRecords.count"]);
      expect(query.dimensions).toBeUndefined();
      expect(query.timeDimensions).toBeUndefined();
      expect(query.filters).toBeUndefined();
    });

    test("adds dimensions when present", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: ["FeedbackRecords.userId"],
        filters: [],
        filterLogic: "and",
        timeDimension: null,
      };
      const query = buildCubeQuery(config);
      expect(query.dimensions).toEqual(["FeedbackRecords.userId"]);
    });

    test("adds time dimension with string dateRange", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [],
        filterLogic: "and",
        timeDimension: {
          dimension: "FeedbackRecords.collectedAt",
          granularity: "day",
          dateRange: "last 30 days",
        },
      };
      const query = buildCubeQuery(config);
      expect(query.timeDimensions).toEqual([
        { dimension: "FeedbackRecords.collectedAt", granularity: "day", dateRange: "last 30 days" },
      ]);
    });

    test("adds time dimension without granularity (filter only)", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [],
        filterLogic: "and",
        timeDimension: {
          dimension: "FeedbackRecords.collectedAt",
          dateRange: "last 30 days",
        },
      };
      const query = buildCubeQuery(config);
      expect(query.timeDimensions).toEqual([
        { dimension: "FeedbackRecords.collectedAt", dateRange: "last 30 days" },
      ]);
    });

    test("adds time dimension with Date array dateRange", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [],
        filterLogic: "and",
        timeDimension: {
          dimension: "FeedbackRecords.collectedAt",
          granularity: "month",
          dateRange: [new Date("2024-01-15"), new Date("2024-06-20")],
        },
      };
      const query = buildCubeQuery(config);
      expect(query.timeDimensions).toEqual([
        {
          dimension: "FeedbackRecords.collectedAt",
          granularity: "month",
          dateRange: ["2024-01-15", "2024-06-20"],
        },
      ]);
    });

    test("adds AND filters as member filters", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [
          { id: "f1", field: "FeedbackRecords.userId", operator: "equals", values: ["positive"] },
          { id: "f2", field: "FeedbackRecords.sourceType", operator: "set", values: null },
        ],
        filterLogic: "and",
        timeDimension: null,
      };
      const query = buildCubeQuery(config);
      expect(query.filters).toEqual([
        { member: "FeedbackRecords.userId", operator: "equals", values: ["positive"] },
        { member: "FeedbackRecords.sourceType", operator: "set" },
      ]);
    });

    test("swaps FeedbackRecords.valueText to FeedbackRecords.valueId when groupByOptionId is true", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: ["FeedbackRecords.valueText"],
        filters: [{ id: "f1", field: "FeedbackRecords.fieldId", operator: "equals", values: ["el-gender"] }],
        filterLogic: "and",
        timeDimension: null,
        groupByOptionId: true,
      };
      const query = buildCubeQuery(config);
      expect(query.dimensions).toEqual(["FeedbackRecords.valueId"]);
    });

    test("leaves dimensions unchanged when groupByOptionId is false", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: ["FeedbackRecords.valueText"],
        filters: [],
        filterLogic: "and",
        timeDimension: null,
        groupByOptionId: false,
      };
      const query = buildCubeQuery(config);
      expect(query.dimensions).toEqual(["FeedbackRecords.valueText"]);
    });

    test("leaves dimensions unchanged when groupByOptionId is true but valueText not present", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: ["FeedbackRecords.userId"],
        filters: [],
        filterLogic: "and",
        timeDimension: null,
        groupByOptionId: true,
      };
      const query = buildCubeQuery(config);
      expect(query.dimensions).toEqual(["FeedbackRecords.userId"]);
    });

    test("adds OR filters wrapped in or", () => {
      const config: ChartBuilderState = {
        selectedMeasures: ["FeedbackRecords.count"],
        selectedDimensions: [],
        filters: [{ id: "f1", field: "FeedbackRecords.userId", operator: "equals", values: ["positive"] }],
        filterLogic: "or",
        timeDimension: null,
      };
      const query = buildCubeQuery(config);
      expect(query.filters).toEqual([
        {
          or: [{ member: "FeedbackRecords.userId", operator: "equals", values: ["positive"] }],
        },
      ]);
    });

    test("serializes a condition ANDed with a group of ORed conditions", () => {
      const query = buildCubeQuery({
        ...baseState,
        filters: [
          { id: "f1", field: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
          {
            id: "g1",
            logic: "or",
            children: [
              { id: "f2", field: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_Pre"] },
              { id: "f3", field: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_After"] },
            ],
          },
        ],
      });

      // Top level stays a flat AND list so Cube's appended tenant filter ANDs with the whole thing.
      expect(query.filters).toEqual([
        { member: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
        {
          or: [
            { member: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_Pre"] },
            { member: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_After"] },
          ],
        },
      ]);
    });

    test("wraps the whole expression in a single node when the top-level logic is OR", () => {
      const query = buildCubeQuery({
        ...baseState,
        filterLogic: "or",
        filters: [
          { id: "f1", field: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
          {
            id: "g1",
            logic: "and",
            children: [
              { id: "f2", field: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_Pre"] },
            ],
          },
        ],
      });

      expect(query.filters).toHaveLength(1);
      expect(query.filters?.[0]).toEqual({
        or: [
          { member: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
          { and: [{ member: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_Pre"] }] },
        ],
      });
    });

    test("prunes empty groups instead of emitting { and: [] } / { or: [] }", () => {
      const query = buildCubeQuery({
        ...baseState,
        filters: [
          { id: "f1", field: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
          { id: "g1", logic: "or", children: [] },
          { id: "g2", logic: "and", children: [{ id: "g3", logic: "or", children: [] }] },
        ],
      });

      expect(query.filters).toEqual([
        { member: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
      ]);
    });

    test("omits filters entirely when every node prunes away", () => {
      const query = buildCubeQuery({
        ...baseState,
        filterLogic: "or",
        filters: [{ id: "g1", logic: "or", children: [] }],
      });

      expect(query.filters).toBeUndefined();
    });
  });

  describe("parseQueryToState", () => {
    test("parses minimal query", () => {
      const state = parseQueryToState({ measures: ["FeedbackRecords.count"] });
      expect(state.selectedMeasures).toEqual(["FeedbackRecords.count"]);
      expect(state.selectedDimensions).toEqual([]);
      expect(state.filters).toEqual([]);
      expect(state.filterLogic).toBe("and");
      expect(state.timeDimension).toBeNull();
    });

    test("parses AND member filters", () => {
      const query = {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.userId", operator: "equals", values: ["positive"] }],
      };
      const state = parseQueryToState(query);
      expect(state.filterLogic).toBe("and");
      expect(stripIds(state.filters ?? [])).toEqual([
        { field: "FeedbackRecords.userId", operator: "equals", values: ["positive"] },
      ]);
    });

    test("parses OR filters", () => {
      const query = {
        measures: ["FeedbackRecords.count"],
        filters: [
          {
            or: [{ member: "FeedbackRecords.userId", operator: "equals", values: ["positive"] }],
          },
        ],
      };
      const state = parseQueryToState(query);
      expect(state.filterLogic).toBe("or");
      expect(stripIds(state.filters ?? [])).toEqual([
        { field: "FeedbackRecords.userId", operator: "equals", values: ["positive"] },
      ]);
    });

    test.each(["America/Los_Angeles", "UTC", "Asia/Tokyo"])(
      "keeps the days of a custom date range in %s",
      (timeZone) => {
        vi.stubEnv("TZ", timeZone);
        const timeDimensions = [
          { dimension: "FeedbackRecords.collectedAt", dateRange: ["2026-12-01", "2026-12-31"] },
        ] as TChartQuery["timeDimensions"];
        const { timeDimension } = parseQueryToState({ timeDimensions });
        expect(
          buildCubeQuery({
            selectedMeasures: [],
            selectedDimensions: [],
            filters: [],
            filterLogic: "and",
            timeDimension: timeDimension ?? null,
          }).timeDimensions
        ).toEqual(timeDimensions);
        vi.unstubAllEnvs();
      }
    );

    test("parses time dimension with granularity and dateRange", () => {
      const query: TChartQuery = {
        measures: ["FeedbackRecords.count"],
        timeDimensions: [
          {
            dimension: "FeedbackRecords.collectedAt",
            granularity: "day",
            dateRange: "last 30 days",
          },
        ],
      };
      const state = parseQueryToState(query);
      expect(state.timeDimension).toEqual({
        dimension: "FeedbackRecords.collectedAt",
        granularity: "day",
        dateRange: "last 30 days",
      });
    });

    test("parses time dimension without granularity (filter only)", () => {
      const query = {
        measures: ["FeedbackRecords.count"],
        timeDimensions: [
          {
            dimension: "FeedbackRecords.collectedAt",
            dateRange: "last 30 days",
          },
        ],
      };
      const state = parseQueryToState(query);
      expect(state.timeDimension).toEqual({
        dimension: "FeedbackRecords.collectedAt",
        dateRange: "last 30 days",
      });
    });

    test("parses a nested group into a group node instead of dropping it", () => {
      const state = parseQueryToState({
        measures: ["FeedbackRecords.count"],
        filters: [
          { member: "FeedbackRecords.fieldType", operator: "equals", values: ["ces"] },
          {
            or: [
              { member: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_Pre"] },
              { member: "FeedbackRecords.sourceName", operator: "equals", values: ["PAF_After"] },
            ],
          },
        ],
      });

      expect(state.filterLogic).toBe("and");
      expect(state.filters).toHaveLength(2);

      const [condition, group] = state.filters as FilterNode[];
      expect(isFilterGroup(condition)).toBe(false);
      if (!isFilterGroup(group)) throw new Error("expected a group node");
      expect(group.logic).toBe("or");
      expect(group.children.map((child) => (isFilterGroup(child) ? null : child.values))).toEqual([
        ["PAF_Pre"],
        ["PAF_After"],
      ]);
    });
  });
});

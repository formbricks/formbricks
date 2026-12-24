import { describe, expect, test } from "vitest";
import {
  CHART_MEASURE_COLORS,
  CHART_NOT_ENRICHED_COLOR,
  CHART_SENTIMENT_COLORS,
  PIE_MEASURE_ID_KEY,
  PIE_MEASURE_NAME_KEY,
  PIE_MEASURE_VALUE_KEY,
  buildDistributionSegments,
  formatCellValue,
  formatXAxisTick,
  prepareMeasureSliceData,
  preparePieData,
  resolveChartType,
} from "./chart-utils";

describe("chart-utils", () => {
  describe("prepareMeasureSliceData", () => {
    const label = (k: string) => `L:${k}`;

    test("pivots each measure column into its own slice", () => {
      const rows = [{ "m.joy": 1163, "m.anger": 1050, "m.fear": 3 }];
      const result = prepareMeasureSliceData(rows, ["m.joy", "m.anger", "m.fear"], label);
      expect(result).toEqual([
        {
          [PIE_MEASURE_NAME_KEY]: "L:m.joy",
          [PIE_MEASURE_ID_KEY]: "m.joy",
          [PIE_MEASURE_VALUE_KEY]: 1163,
          tooltipLabel: "L:m.joy",
        },
        {
          [PIE_MEASURE_NAME_KEY]: "L:m.anger",
          [PIE_MEASURE_ID_KEY]: "m.anger",
          [PIE_MEASURE_VALUE_KEY]: 1050,
          tooltipLabel: "L:m.anger",
        },
        {
          [PIE_MEASURE_NAME_KEY]: "L:m.fear",
          [PIE_MEASURE_ID_KEY]: "m.fear",
          [PIE_MEASURE_VALUE_KEY]: 3,
          tooltipLabel: "L:m.fear",
        },
      ]);
    });

    test("carries the response base onto every slice, summed across rows like the measures", () => {
      const rows = [
        { "m.promoterCount": 30, "m.detractorCount": 2, "m.npsCount": 40 },
        { "m.promoterCount": 7, "m.detractorCount": 0, "m.npsCount": 8 },
      ];
      const result = prepareMeasureSliceData(
        rows,
        ["m.promoterCount", "m.detractorCount"],
        label,
        "m.npsCount"
      );
      expect(result.map((row) => row["m.npsCount"])).toEqual([48, 48]);
      expect(prepareMeasureSliceData(rows, ["m.promoterCount"], label)[0]).not.toHaveProperty("m.npsCount");
    });

    // The tooltip labels each row from its dataKey, which for these slices is the internal
    // PIE_MEASURE_VALUE_KEY — without tooltipLabel it renders that raw key (ENG-2346).
    test("labels every slice for the tooltip, never leaving the internal value key exposed", () => {
      const rows = [{ "m.joy": 10, "m.anger": 2 }];
      const result = prepareMeasureSliceData(rows, ["m.joy", "m.anger"], label);
      expect(result.map((row) => row.tooltipLabel)).toEqual(["L:m.joy", "L:m.anger"]);
      expect(result.every((row) => !String(row.tooltipLabel).includes(PIE_MEASURE_VALUE_KEY))).toBe(true);
    });

    test("sums a measure across multiple rows and treats non-numeric as 0", () => {
      const rows = [
        { "m.joy": 10, "m.anger": "x" },
        { "m.joy": 5, "m.anger": 2 },
      ];
      const result = prepareMeasureSliceData(rows, ["m.joy", "m.anger"], label);
      expect(result).toEqual([
        {
          [PIE_MEASURE_NAME_KEY]: "L:m.joy",
          [PIE_MEASURE_ID_KEY]: "m.joy",
          [PIE_MEASURE_VALUE_KEY]: 15,
          tooltipLabel: "L:m.joy",
        },
        {
          [PIE_MEASURE_NAME_KEY]: "L:m.anger",
          [PIE_MEASURE_ID_KEY]: "m.anger",
          [PIE_MEASURE_VALUE_KEY]: 2,
          tooltipLabel: "L:m.anger",
        },
      ]);
    });

    // ENG-2346: the tooltip falls back to formatting a row's dataKey when the row carries no
    // `tooltipLabel`, and the slice value lives under a synthetic key that is not a Cube column —
    // so a missing label surfaced to users as the literal "__measure Value".
    test("carries the translated measure label so the tooltip never formats the synthetic value key", () => {
      const result = prepareMeasureSliceData([{ "m.joy": 236 }], ["m.joy"], label);
      expect(result[0].tooltipLabel).toBe("L:m.joy");
    });
  });

  describe("resolveChartType", () => {
    test("returns valid chart types", () => {
      expect(resolveChartType("area")).toBe("area");
      expect(resolveChartType("bar")).toBe("bar");
      expect(resolveChartType("pie")).toBe("pie");
      expect(resolveChartType("big_number")).toBe("big_number");
    });

    test("maps the retired line type onto area rather than the bar fallback", () => {
      expect(resolveChartType("line")).toBe("area");
    });

    test("defaults to bar for invalid type", () => {
      expect(resolveChartType("invalid")).toBe("bar");
      expect(resolveChartType("")).toBe("bar");
      // An inherited Object key must not resolve through the legacy alias lookup.
      expect(resolveChartType("constructor")).toBe("bar");
    });
  });

  describe("buildDistributionSegments", () => {
    test("sizes each section by its share of the total", () => {
      const result = buildDistributionSegments([
        { key: "a", label: "A", value: 30 },
        { key: "b", label: "B", value: 10 },
      ]);
      expect(result).not.toBeNull();
      expect(result!.total).toBe(40);
      expect(result!.segments.map((s) => s.percent)).toEqual([0.75, 0.25]);
    });

    test("orders sections largest first, the order preparePieData uses", () => {
      const result = buildDistributionSegments([
        { key: "small", label: "Small", value: 1 },
        { key: "big", label: "Big", value: 99 },
      ]);
      expect(result!.segments.map((s) => s.key)).toEqual(["big", "small"]);
    });

    test("keeps the caller's order for equal shares, so the palette handout is stable", () => {
      const result = buildDistributionSegments([
        { key: "a", label: "A", value: 5 },
        { key: "b", label: "B", value: 5 },
        { key: "c", label: "C", value: 5 },
      ]);
      expect(result!.segments.map((s) => s.key)).toEqual(["a", "b", "c"]);
    });

    test("drops non-positive and non-numeric entries from the total", () => {
      const result = buildDistributionSegments([
        { key: "a", label: "A", value: 10 },
        { key: "zero", label: "Zero", value: 0 },
        { key: "negative", label: "Negative", value: -5 },
        { key: "text", label: "Text", value: "n/a" },
        { key: "empty", label: "Empty", value: null },
      ]);
      expect(result!.total).toBe(10);
      expect(result!.segments.map((s) => s.key)).toEqual(["a"]);
    });

    test("returns null when nothing positive is left to show", () => {
      expect(buildDistributionSegments([])).toBeNull();
      expect(buildDistributionSegments([{ key: "a", label: "A", value: 0 }])).toBeNull();
      expect(buildDistributionSegments([{ key: "a", label: "A", value: "text" }])).toBeNull();
    });

    test("keeps semantic colors and hands the palette only to the rest", () => {
      const result = buildDistributionSegments([
        { key: "positive", label: "Positive", value: 5, color: CHART_SENTIMENT_COLORS.positive },
        { key: "other", label: "Other", value: 5 },
        { key: "another", label: "Another", value: 5 },
      ]);
      expect(result!.segments.map((s) => s.color)).toEqual([
        CHART_SENTIMENT_COLORS.positive,
        CHART_MEASURE_COLORS[0],
        CHART_MEASURE_COLORS[1],
      ]);
    });
  });

  describe("preparePieData", () => {
    test("returns null for empty or no valid numeric data", () => {
      expect(preparePieData([], "count")).toBeNull();
      expect(preparePieData([{ label: "A", count: "text" }], "count")).toBeNull();
      expect(preparePieData([{ label: "A", count: null }], "count")).toBeNull();
    });

    test("drops zero-value rows alongside non-numeric ones", () => {
      const data = [
        { sentiment: "positive", count: 10 },
        { sentiment: "neutral", count: 0 },
        { sentiment: "skip", count: "n/a" },
      ];
      const result = preparePieData(data, "count");
      expect(result).not.toBeNull();
      expect(result!.processedData).toHaveLength(1);
      expect(result!.processedData[0].sentiment).toBe("positive");
    });

    test("colours slices from the mixed measure palette for distinguishability", () => {
      const data = [
        { sentiment: "positive", count: 10 },
        { sentiment: "negative", count: 5 },
        { sentiment: "skip", count: "n/a" },
      ];
      const result = preparePieData(data, "count");
      expect(result).not.toBeNull();
      expect(result!.processedData).toHaveLength(2);
      expect(result!.processedData[0].count).toBe(10);
      expect(result!.colors[0]).toBe(CHART_MEASURE_COLORS[0]);
      expect(result!.colors[1]).toBe(CHART_MEASURE_COLORS[1]);
    });

    test("greys the not-enriched slice and colours sentiment slices semantically", () => {
      const nameKey = "FeedbackRecords.sentiment";
      const data = [
        { [nameKey]: "", count: 20 }, // biggest → sorted first → not enriched
        { [nameKey]: "positive", count: 6 },
        { [nameKey]: "negative", count: 4 },
      ];
      const result = preparePieData(data, "count", nameKey);
      expect(result).not.toBeNull();
      // gray for the empty (not-enriched) slice; sentiment slices are keyed by enum value
      expect(result!.colors[0]).toBe(CHART_NOT_ENRICHED_COLOR);
      expect(result!.colors[1]).toBe(CHART_SENTIMENT_COLORS.positive);
      expect(result!.colors[2]).toBe(CHART_SENTIMENT_COLORS.negative);
    });

    test("falls back to the palette for unknown sentiment tokens without letting semantic slices consume hues", () => {
      const nameKey = "FeedbackRecords.sentiment";
      const data = [
        { [nameKey]: "very_positive", count: 9 },
        { [nameKey]: "unexpected_token", count: 5 },
        { [nameKey]: "another_unknown", count: 3 },
      ];
      const result = preparePieData(data, "count", nameKey);
      expect(result).not.toBeNull();
      expect(result!.colors[0]).toBe(CHART_SENTIMENT_COLORS.very_positive);
      // palette indices start at 0 for the non-semantic slices
      expect(result!.colors[1]).toBe(CHART_MEASURE_COLORS[0]);
      expect(result!.colors[2]).toBe(CHART_MEASURE_COLORS[1]);
    });

    test("uses palette colours when no nameKey is provided", () => {
      const data = [{ label: "A", count: 5 }];
      const result = preparePieData(data, "count");
      expect(result!.colors[0]).toBe(CHART_MEASURE_COLORS[0]);
    });
  });

  describe("formatXAxisTick", () => {
    test("returns empty for null/undefined", () => {
      expect(formatXAxisTick(null)).toBe("");
      expect(formatXAxisTick(undefined)).toBe("");
    });

    test("formats ISO date string", () => {
      expect(formatXAxisTick("2024-06-15")).toMatch(/Jun \d+, 2024/);
    });

    test("passes through non-date string", () => {
      expect(formatXAxisTick("hello")).toBe("hello");
    });

    test("formats number as string when it parses as date, else passes through", () => {
      expect(formatXAxisTick(1.5)).toBe("1.5");
    });

    test("does not interpret bare year-shaped strings as dates", () => {
      // parseISO("1000") is a valid year-only ISO date and would render as
      // "Jan 1, 1000" — but a 4-digit numeric category label shouldn't be
      // turned into a date.
      expect(formatXAxisTick("1000")).toBe("1000");
      expect(formatXAxisTick("2024")).toBe("2024");
      expect(formatXAxisTick(1000)).toBe("1000");
    });

    test("returns empty for boolean", () => {
      expect(formatXAxisTick(true)).toBe("");
    });
  });

  describe("formatCellValue", () => {
    test("returns empty for null/undefined", () => {
      expect(formatCellValue(null)).toBe("");
      expect(formatCellValue(undefined)).toBe("");
    });

    test("formats number with locale", () => {
      expect(formatCellValue(1000)).toBe("1,000");
      expect(formatCellValue(3.14)).toBe("3.14");
    });

    test("formats ISO date string", () => {
      expect(formatCellValue("2024-01-15")).toMatch(/Jan \d+, 2024/);
    });

    test("returns string as-is when not date", () => {
      expect(formatCellValue("hello")).toBe("hello");
    });

    test("stringifies object", () => {
      expect(formatCellValue({ a: 1 })).toBe('{"a":1}');
    });

    test("converts boolean and bigint", () => {
      expect(formatCellValue(true)).toBe("true");
      expect(formatCellValue(123n)).toBe("123");
    });
  });
});

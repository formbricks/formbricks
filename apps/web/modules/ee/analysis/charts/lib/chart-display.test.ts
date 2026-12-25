import { describe, expect, test } from "vitest";
import { MAX_KEY_DRIVERS_MINIMUM_ANSWERS, ZChartConfig } from "@formbricks/types/analysis";
import {
  hasChartDisplaySettings,
  resolveChartDisplay,
  sanitizeChartDisplay,
  supportsAreaDisplay,
  supportsBarOrientation,
  supportsPieDisplay,
  supportsTimeGrouping,
} from "./chart-display";

describe("resolveChartDisplay", () => {
  test("falls back to vertical bars for charts saved before these settings existed", () => {
    const defaults = {
      barOrientation: "vertical",
      pieDisplay: "pie",
      areaDisplay: "filled",
      stacked: true,
      showEmptyValues: false,
    };
    expect(resolveChartDisplay({})).toEqual(defaults);
    expect(resolveChartDisplay(undefined)).toEqual(defaults);
    expect(resolveChartDisplay(null)).toEqual(defaults);
  });

  test("returns the saved setting", () => {
    expect(resolveChartDisplay({ barOrientation: "horizontal" })).toEqual({
      barOrientation: "horizontal",
      pieDisplay: "pie",
      areaDisplay: "filled",
      stacked: true,
      showEmptyValues: false,
    });
    expect(resolveChartDisplay({ stacked: false, showEmptyValues: true })).toMatchObject({
      stacked: false,
      showEmptyValues: true,
    });
  });
});

describe("supportsBarOrientation", () => {
  test("only bar charts have an orientation", () => {
    expect(supportsBarOrientation("bar")).toBe(true);
    expect(supportsBarOrientation("area")).toBe(false);
    expect(supportsBarOrientation("pie")).toBe(false);
    expect(supportsBarOrientation("big_number")).toBe(false);
    expect(supportsBarOrientation(undefined)).toBe(false);
  });
});

describe("sanitizeChartDisplay", () => {
  test("keeps the orientation on a bar chart", () => {
    expect(sanitizeChartDisplay({ barOrientation: "horizontal" }, "bar", undefined)).toEqual({
      barOrientation: "horizontal",
    });
  });

  test("drops the orientation for chart types that cannot use it", () => {
    expect(sanitizeChartDisplay({ barOrientation: "horizontal" }, "pie", undefined)).toEqual({});
  });

  test("preserves unrelated config fields", () => {
    expect(
      sanitizeChartDisplay({ xAxisLabel: "Question", barOrientation: "horizontal" }, "area", undefined)
    ).toEqual({
      xAxisLabel: "Question",
    });
  });

  test("returns an empty config when nothing is set", () => {
    expect(sanitizeChartDisplay(undefined, "bar", undefined)).toEqual({});
    expect(sanitizeChartDisplay({}, "bar", undefined)).toEqual({});
  });
});

describe("a Big number's comparison", () => {
  const config = { compareWith: "previousPeriod" as const };
  const query = (dateRange?: string) => ({
    measures: ["FeedbackRecords.npsScore"],
    timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", ...(dateRange ? { dateRange } : {}) }],
  });

  test("is kept with a date range, and dropped once the range is removed", () => {
    expect(sanitizeChartDisplay(config, "big_number", query("this month"))).toEqual(config);
    expect(sanitizeChartDisplay(config, "big_number", query())).toEqual({});
    expect(sanitizeChartDisplay(config, "big_number", undefined)).toEqual({});
    expect(sanitizeChartDisplay(config, "bar", query("this month"))).toEqual({});
  });
});

describe("pie display", () => {
  test("falls back to the pie for charts saved before this setting existed", () => {
    expect(resolveChartDisplay({}).pieDisplay).toBe("pie");
    expect(resolveChartDisplay(undefined).pieDisplay).toBe("pie");
  });

  test("returns the saved setting", () => {
    expect(resolveChartDisplay({ pieDisplay: "breakdown" }).pieDisplay).toBe("breakdown");
  });

  test("only a pie chart supports it", () => {
    expect(supportsPieDisplay("pie")).toBe(true);
    expect(supportsPieDisplay("bar")).toBe(false);
    expect(supportsPieDisplay(undefined)).toBe(false);
  });

  test("keeps the setting for a pie and drops it for anything else", () => {
    expect(sanitizeChartDisplay({ pieDisplay: "breakdown" }, "pie", undefined)).toEqual({
      pieDisplay: "breakdown",
    });
    // Switching a breakdown pie to a bar chart must not leave the setting behind to surprise
    // whoever switches it back.
    expect(sanitizeChartDisplay({ pieDisplay: "breakdown" }, "bar", undefined)).toEqual({});
  });

  test("each chart type keeps only its own setting", () => {
    expect(
      sanitizeChartDisplay({ barOrientation: "horizontal", pieDisplay: "breakdown" }, "pie", undefined)
    ).toEqual({
      pieDisplay: "breakdown",
    });
    expect(
      sanitizeChartDisplay({ barOrientation: "horizontal", pieDisplay: "breakdown" }, "bar", undefined)
    ).toEqual({
      barOrientation: "horizontal",
    });
  });

  test("preserves unrelated config either way", () => {
    expect(sanitizeChartDisplay({ pieDisplay: "breakdown", showLegend: true }, "pie", undefined)).toEqual({
      pieDisplay: "breakdown",
      showLegend: true,
    });
  });
});

describe("area display", () => {
  test("falls back to the filled area for charts saved before Line merged into Area", () => {
    expect(resolveChartDisplay({}).areaDisplay).toBe("filled");
    expect(resolveChartDisplay(undefined).areaDisplay).toBe("filled");
  });

  test("returns the saved setting", () => {
    expect(resolveChartDisplay({ areaDisplay: "line" }).areaDisplay).toBe("line");
  });

  test("only an area chart supports it", () => {
    expect(supportsAreaDisplay("area")).toBe(true);
    expect(supportsAreaDisplay("bar")).toBe(false);
    expect(supportsAreaDisplay("pie")).toBe(false);
    expect(supportsAreaDisplay("big_number")).toBe(false);
    expect(supportsAreaDisplay(undefined)).toBe(false);
  });

  test("keeps the setting for an area chart and drops it for anything else", () => {
    expect(sanitizeChartDisplay({ areaDisplay: "line" }, "area", undefined)).toEqual({ areaDisplay: "line" });
    expect(sanitizeChartDisplay({ areaDisplay: "line" }, "bar", undefined)).toEqual({});
  });

  test("each chart type keeps only its own setting", () => {
    expect(
      sanitizeChartDisplay({ areaDisplay: "line", barOrientation: "horizontal" }, "area", undefined)
    ).toEqual({
      areaDisplay: "line",
    });
    expect(
      sanitizeChartDisplay({ areaDisplay: "line", barOrientation: "horizontal" }, "bar", undefined)
    ).toEqual({
      barOrientation: "horizontal",
    });
  });

  test("preserves unrelated config either way", () => {
    expect(sanitizeChartDisplay({ areaDisplay: "line", showLegend: true }, "area", undefined)).toEqual({
      areaDisplay: "line",
      showLegend: true,
    });
  });
});

describe("supportsTimeGrouping", () => {
  test("big number and pie are point-in-time snapshots, not trends", () => {
    expect(supportsTimeGrouping("big_number")).toBe(false);
    expect(supportsTimeGrouping("pie")).toBe(false);
  });

  test("a table has a row per response, which no time bucket groups", () => {
    expect(supportsTimeGrouping("response_table")).toBe(false);
  });

  test("bar and area/line can show a trend over time", () => {
    expect(supportsTimeGrouping("bar")).toBe(true);
    expect(supportsTimeGrouping("area")).toBe(true);
  });

  test("defaults to supported when the chart type is unknown", () => {
    expect(supportsTimeGrouping(undefined)).toBe(true);
  });
});

describe("hasChartDisplaySettings", () => {
  test("is true only for the types that own a setting", () => {
    expect(hasChartDisplaySettings("bar")).toBe(true);
    expect(hasChartDisplaySettings("pie")).toBe(true);
    // No "line" case: main folded line into area, toggled through areaDisplay.
    expect(hasChartDisplaySettings("area")).toBe(true);
    expect(hasChartDisplaySettings("big_number")).toBe(true);
    expect(hasChartDisplaySettings(undefined)).toBe(false);
  });
});

test("keeps the minimum of a Key drivers chart, and drops it for any other type (ENG-8565)", () => {
  const config = { minimumAnswers: 50 };
  expect(sanitizeChartDisplay(config, "key_drivers", undefined)).toEqual(config);
  expect(sanitizeChartDisplay(config, "bar", undefined)).toEqual({});
});

test.each([
  [0, false],
  [1, true],
  [MAX_KEY_DRIVERS_MINIMUM_ANSWERS, true],
  [MAX_KEY_DRIVERS_MINIMUM_ANSWERS + 1, false],
])("a Key drivers minimum of %s is accepted: %s", (minimumAnswers, isAccepted) => {
  expect(ZChartConfig.safeParse({ minimumAnswers }).success).toBe(isAccepted);
});

describe("matrix display", () => {
  const matrixConfig = {
    matrixCellValue: "both" as const,
    matrixColorScale: false,
    matrixShowTotals: true,
    matrixTranspose: true,
  };

  test("a matrix has settings but no time grouping", () => {
    expect(hasChartDisplaySettings("matrix")).toBe(true);
    expect(supportsTimeGrouping("matrix")).toBe(false);
  });

  test("keeps its settings, including an explicit false, and drops them for any other type", () => {
    expect(sanitizeChartDisplay(matrixConfig, "matrix", undefined)).toEqual(matrixConfig);
    expect(sanitizeChartDisplay({ ...matrixConfig, showGrid: true }, "bar", undefined)).toEqual({
      showGrid: true,
    });
  });
});

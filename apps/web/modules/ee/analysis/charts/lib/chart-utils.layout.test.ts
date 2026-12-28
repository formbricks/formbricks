import { describe, expect, test } from "vitest";
import {
  AXIS_LABEL_GAP,
  AXIS_LABEL_LINE_HEIGHT,
  CATEGORY_AXIS_LABEL_LINES,
  CATEGORY_AXIS_MAX_SHARE,
  CATEGORY_AXIS_MIN_CEILING,
  CATEGORY_AXIS_MIN_WIDTH,
  VALUE_LABEL_MAX_PADDING,
  VALUE_LABEL_MIN_PADDING,
  formatPercentShare,
  getCategoryAxisWidth,
  getCategoryLabelBoxHeight,
  getCategoryLabelLineClamp,
  getLegendHeight,
  getRotatedAxisHeight,
  getValueLabelPadding,
  shouldRotateCategoryLabels,
  truncateLabelToBox,
  truncateRotatedLabel,
} from "./chart-utils";

describe("flipped bar axis sizing", () => {
  test("sizes the category gutter to the labels present", () => {
    // Three numeric categories used to leave ~150px of empty gutter before the bars started.
    expect(getCategoryAxisWidth(["3", "10", "25"])).toBeLessThan(CATEGORY_AXIS_MIN_CEILING / 2);
  });

  test("never drops below the floor or above the ceiling", () => {
    expect(getCategoryAxisWidth(["1"])).toBe(CATEGORY_AXIS_MIN_WIDTH);
    expect(getCategoryAxisWidth([])).toBe(CATEGORY_AXIS_MIN_WIDTH);
    expect(getCategoryAxisWidth(["How satisfied are you with the checkout experience overall?"])).toBe(
      CATEGORY_AXIS_MIN_CEILING
    );
  });

  test("takes the longest label, not the first or last", () => {
    const width = getCategoryAxisWidth(["ok", "a considerably longer label", "no"]);
    expect(width).toBe(getCategoryAxisWidth(["a considerably longer label"]));
  });

  // ENG-3223: the flat 160px cap meant widening a chart from a dashboard widget to the editor gave
  // every new pixel to the bars while the labels stayed cut at the same point.
  describe("gutter scales with the chart", () => {
    // Two real questions from the KAS pre-match survey; the longest is 45 characters.
    const LONG_LABELS = [
      "CSAT With clarity of screening procedures",
      "CSAT with AHLAN pre-match accommodation",
    ];
    const WIDGET_WIDTH = 502;
    const EDITOR_WIDTH = 924;

    test("a wider chart gets a wider gutter, up to what the longest label needs", () => {
      const needed = getCategoryAxisWidth(LONG_LABELS, 100_000);
      const inWidget = getCategoryAxisWidth(LONG_LABELS, WIDGET_WIDTH);
      const inEditor = getCategoryAxisWidth(LONG_LABELS, EDITOR_WIDTH);

      // The widget cannot fit the label, so the gutter takes its full share of the width.
      expect(inWidget).toBe(Math.floor(WIDGET_WIDTH * CATEGORY_AXIS_MAX_SHARE));
      expect(inWidget).toBeLessThan(needed);
      // The editor can, so the gutter stops at the label rather than at the share.
      expect(inEditor).toBe(needed);
      expect(inEditor).toBeLessThan(Math.floor(EDITOR_WIDTH * CATEGORY_AXIS_MAX_SHARE));
      expect(inEditor).toBeGreaterThan(inWidget);
    });

    test("leaves the plot the clear majority of the chart at any width from a widget up", () => {
      for (const chartWidth of [480, WIDGET_WIDTH, EDITOR_WIDTH, 1600]) {
        const gutter = getCategoryAxisWidth(LONG_LABELS, chartWidth);
        expect(chartWidth - gutter).toBeGreaterThanOrEqual(gutter * 2);
      }
    });

    test("a widget too narrow for a third to be worth anything keeps the gutter it had", () => {
      // A quarter-width dashboard widget; a third of it is under the flat ceiling.
      expect(getCategoryAxisWidth(LONG_LABELS, 377)).toBe(CATEGORY_AXIS_MIN_CEILING);
    });

    test("never claims more than the longest label needs, however wide the chart", () => {
      const unbounded = getCategoryAxisWidth(["Gender", "Nationality"]);
      expect(getCategoryAxisWidth(["Gender", "Nationality"], 4000)).toBe(unbounded);
      expect(unbounded).toBeLessThan(CATEGORY_AXIS_MIN_CEILING);
    });

    test("keeps the flat ceiling until the chart has been measured", () => {
      for (const unmeasured of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(getCategoryAxisWidth(LONG_LABELS, unmeasured)).toBe(CATEGORY_AXIS_MIN_CEILING);
      }
    });

    test("short labels keep the floor on any chart", () => {
      expect(getCategoryAxisWidth(["1"], 60)).toBe(CATEGORY_AXIS_MIN_WIDTH);
      expect(getCategoryAxisWidth(["1"], 4000)).toBe(CATEGORY_AXIS_MIN_WIDTH);
    });
  });

  test("reserves room for the widest value label so the longest bar keeps its number", () => {
    // The bug this guards: with no padding the label of a bar reaching the axis bound is anchored
    // at the plot edge and clipped by the SVG viewport.
    expect(getValueLabelPadding(["50", "20", "5"])).toBeGreaterThanOrEqual(VALUE_LABEL_MIN_PADDING);
    expect(getValueLabelPadding(["1,234,567"])).toBeGreaterThan(getValueLabelPadding(["5"]));
  });

  test("caps the value gutter so a huge number cannot eat the plot", () => {
    expect(getValueLabelPadding(["123,456,789,012,345"])).toBe(VALUE_LABEL_MAX_PADDING);
  });
});

describe("category label truncation", () => {
  // The gutter caps at CATEGORY_AXIS_MIN_CEILING and the tick hands the helper `axisWidth - gap`.
  const BOX_WIDTH = 152;
  // Two real questions from the KAS pre-match survey, which share nineteen leading characters.
  const CLARITY_SCREENING = "CSAT With clarity of screening procedures";
  const CLARITY_INFO = "CSAT with clarity of information";

  test("never cuts through an emoji, which is two UTF-16 units", () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const label of [`${"😀".repeat(10)} › Refunds`, "😀".repeat(30), `a${"😀".repeat(30)}`]) {
      for (const width of [14, 28, 112, 140]) {
        expect(truncateLabelToBox(label, width, 1)).not.toMatch(loneSurrogate);
      }
    }
  });

  test("leaves a label that already fits alone", () => {
    expect(truncateLabelToBox("Gender", BOX_WIDTH, 1)).toBe("Gender");
  });

  // ENG-3148: tail truncation printed the shared opening words against every bar, so a dense axis
  // read "CSAT with clarity of…" all the way down and the rows could not be told apart.
  test("keeps the distinguishing tail when labels share an opening", () => {
    const screening = truncateLabelToBox(CLARITY_SCREENING, BOX_WIDTH, 1);
    const info = truncateLabelToBox(CLARITY_INFO, BOX_WIDTH, 1);

    expect(screening).not.toBe(info);
    expect(screening.endsWith("procedures")).toBe(true);
    expect(screening).toContain("…");
  });

  test("spends the whole box: more lines cut less", () => {
    const oneLine = truncateLabelToBox(CLARITY_SCREENING, BOX_WIDTH, 1);
    const threeLines = truncateLabelToBox(CLARITY_SCREENING, BOX_WIDTH, 3);

    expect(threeLines.length).toBeGreaterThan(oneLine.length);
    expect(threeLines).toBe(CLARITY_SCREENING);
  });

  test("cuts to what the box can show, so the CSS clamp is not what the reader meets", () => {
    const capacity = Math.floor(BOX_WIDTH / 6.5);

    expect(truncateLabelToBox(CLARITY_SCREENING, BOX_WIDTH, 1).length).toBeLessThanOrEqual(capacity);
  });

  // ENG-6990: a middle cut through "Topic › Subtopic" can drop the separator and glue two halves together.
  describe("a topic path", () => {
    const PATH = "Onboarding and account setup › Two-factor authentication";

    test("cuts the topic and keeps the subtopic whole", () => {
      const cut = truncateLabelToBox(PATH, BOX_WIDTH, 2);

      expect(cut.endsWith(" › Two-factor authentication")).toBe(true);
      expect(cut).toContain("…");
      expect(cut.length).toBeLessThanOrEqual(Math.floor(BOX_WIDTH / 6.5) * 2);
    });

    test("leaves a path that fits alone", () => {
      expect(truncateLabelToBox("Billing › Refunds", BOX_WIDTH, 1)).toBe("Billing › Refunds");
    });

    test("falls back to cutting the whole label when the subtopic alone fills the box", () => {
      const cut = truncateLabelToBox("A › " + "Very long subtopic name ".repeat(4), BOX_WIDTH, 1);

      expect(cut.length).toBeLessThanOrEqual(Math.floor(BOX_WIDTH / 6.5));
      expect(cut).toContain("…");
    });

    test("a rotated axis cuts the topic and keeps the subtopic", () => {
      const cut = truncateRotatedLabel("Onboarding and account setup › Two-factor");

      expect(cut.endsWith(" › Two-factor")).toBe(true);
      expect(cut).toContain("…");
    });
  });

  test("says something rather than nothing in a box with no room", () => {
    expect(truncateLabelToBox("Nationality", 10, 1)).toBe("…");
    expect(truncateLabelToBox("Nationality", 20, 1)).toContain("…");
  });

  // recharts has not measured the axis on the first render, and a guessed cut there would stick.
  test("returns the label untouched when the box is not measured yet", () => {
    expect(truncateLabelToBox(CLARITY_SCREENING, Number.NaN, 1)).toBe(CLARITY_SCREENING);
    expect(truncateLabelToBox(CLARITY_SCREENING, 0, 1)).toBe(CLARITY_SCREENING);
    expect(truncateLabelToBox(CLARITY_SCREENING, BOX_WIDTH, 0)).toBe(CLARITY_SCREENING);
  });
});

describe("wrapped category label box", () => {
  // ENG-3148: the budget used to come from the band (plotHeight / rowCount), so the same question
  // wrapped over three lines on a sparse CES chart and clamped to one on a dense CSAT chart of the
  // same questions at the same width. Row count is out of the treatment now.
  test("gives every chart one line, whatever its row count leaves per band", () => {
    for (const band of [12, 24, 40, 56, 200, 1000]) {
      expect(getCategoryLabelLineClamp()).toBe(CATEGORY_AXIS_LABEL_LINES);
      expect(getCategoryLabelBoxHeight(band)).toBeLessThanOrEqual(AXIS_LABEL_LINE_HEIGHT);
    }
  });

  test("never overlaps the neighbouring label, however tight the band", () => {
    for (const band of [12, 24, 40, 56, 200]) {
      expect(getCategoryLabelBoxHeight(band)).toBeLessThanOrEqual(band - AXIS_LABEL_GAP);
    }
  });

  test("keeps a box worth showing when the band cannot hold a line at all", () => {
    expect(getCategoryLabelBoxHeight(4)).toBeGreaterThan(0);
  });

  test("assumes the full line before recharts has measured the axis", () => {
    expect(getCategoryLabelBoxHeight(undefined)).toBe(AXIS_LABEL_LINE_HEIGHT);
    expect(getCategoryLabelBoxHeight(Number.NaN)).toBe(AXIS_LABEL_LINE_HEIGHT);
  });
});

describe("formatPercentShare", () => {
  test("keeps one fraction digit, so a small real share is not rounded away to 0%", () => {
    // 2 records out of 500: the section is drawn and hoverable, so its label must not read "0%".
    expect(formatPercentShare(0.004, "en-US")).toBe("0.4%");
    expect(formatPercentShare(1 / 3, "en-US")).toBe("33.3%");
    expect(formatPercentShare(1, "en-US")).toBe("100.0%");
  });

  test("follows the locale's decimal separator instead of a hardcoded period", () => {
    const de = formatPercentShare(0.125, "de-DE");
    expect(de).toContain("12,5");
    expect(de).not.toContain("12.5");
  });
});

describe("crowded category axis", () => {
  test("wraps while each label keeps its minimum box, rotates below it", () => {
    expect(shouldRotateCategoryLabels(5, 800)).toBe(false);
    expect(shouldRotateCategoryLabels(25, 800)).toBe(true);
    expect(shouldRotateCategoryLabels(25, undefined)).toBe(false);
    expect(shouldRotateCategoryLabels(1, 50)).toBe(false);
  });

  test("rotated labels are cut from the middle and reserve their diagonal", () => {
    const long = "How satisfied are you with the onboarding checklist?";
    const cut = truncateRotatedLabel(long);
    expect(cut.length).toBeLessThanOrEqual(24);
    expect(cut).toContain("…");
    expect(cut.endsWith("checklist?")).toBe(true);
    expect(truncateRotatedLabel("Short")).toBe("Short");
    expect(getRotatedAxisHeight(["Short"])).toBeLessThan(getRotatedAxisHeight([long]));
  });
});

describe("getLegendHeight", () => {
  test("one row for a few entries, more rows as entries wrap", () => {
    expect(getLegendHeight(["A", "B"], 800)).toBe(36);
    const many = Array.from({ length: 30 }, (_, i) => `Source number ${i}`);
    expect(getLegendHeight(many, 800)).toBeGreaterThan(36);
  });

  test("never reserves more than its share of the chart height", () => {
    const many = Array.from({ length: 40 }, (_, i) => `Source number ${i}`);
    expect(getLegendHeight(many, 400, 300)).toBe(90);
    expect(getLegendHeight(["A"], 400, 300)).toBe(36);
  });
});

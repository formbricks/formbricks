import { describe, expect, test } from "vitest";
import {
  composeIsoDate,
  formatDatePartNumber,
  getDatePartOptions,
  getDatePartOrder,
  getMonthNames,
  keepPickableParts,
  parseIsoDateParts,
} from "./date-parts";

describe("getDatePartOrder", () => {
  test("follows the question's format", () => {
    expect(getDatePartOrder("M-d-y")).toEqual(["month", "day", "year"]);
    expect(getDatePartOrder("d-M-y")).toEqual(["day", "month", "year"]);
    expect(getDatePartOrder("y-M-d")).toEqual(["year", "month", "day"]);
  });
});

describe("composeIsoDate", () => {
  test("builds a zero-padded YYYY-MM-DD once all three parts are set", () => {
    expect(composeIsoDate({ year: 2008, month: 6, day: 5 })).toBe("2008-06-05");
  });

  test("is empty until every part is selected", () => {
    expect(composeIsoDate({ year: 2008, month: 6 })).toBe("");
    expect(composeIsoDate({ month: 6, day: 5 })).toBe("");
    expect(composeIsoDate({})).toBe("");
  });
});

describe("parseIsoDateParts", () => {
  test("reads a stored YYYY-MM-DD answer", () => {
    expect(parseIsoDateParts("1990-02-28")).toEqual({ year: 1990, month: 2, day: 28 });
  });

  test("returns no parts for an empty or non-ISO value", () => {
    expect(parseIsoDateParts(undefined)).toEqual({});
    expect(parseIsoDateParts("")).toEqual({});
    expect(parseIsoDateParts("02-28-1990")).toEqual({});
  });
});

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe("getDatePartOptions", () => {
  const wide = { minDate: "1926-01-01", maxDate: "2126-01-01" };

  test("lists years newest first within the bounds", () => {
    const { years } = getDatePartOptions({}, { minDate: "1926-01-01", maxDate: "2008-06-15" });
    expect(years[0]).toBe(2008);
    expect(years[years.length - 1]).toBe(1926);
    expect(years).toHaveLength(83);
  });

  test("offers only the leap-year days of February", () => {
    expect(getDatePartOptions({ year: 2024, month: 2 }, wide).days).toEqual(range(1, 29));
    expect(getDatePartOptions({ year: 2023, month: 2 }, wide).days).toEqual(range(1, 28));
    expect(getDatePartOptions({ year: 2100, month: 2 }, wide).days).toEqual(range(1, 28));
    expect(getDatePartOptions({ year: 2000, month: 2 }, wide).days).toEqual(range(1, 29));
  });

  test("offers every day that some year allows while the year is unpicked", () => {
    expect(getDatePartOptions({ month: 2 }, wide).days).toEqual(range(1, 29));
    expect(getDatePartOptions({ month: 4 }, wide).days).toEqual(range(1, 30));
    expect(getDatePartOptions({}, wide).days).toEqual(range(1, 31));
    expect(getDatePartOptions({}, wide).months).toEqual(range(1, 12));
  });

  test("cuts months and days at the boundary year and month", () => {
    const adultsOnly = { minDate: "1926-01-01", maxDate: "2008-06-15" };
    expect(getDatePartOptions({ year: 2008 }, adultsOnly).months).toEqual(range(1, 6));
    expect(getDatePartOptions({ year: 2008, month: 6 }, adultsOnly).days).toEqual(range(1, 15));
    expect(getDatePartOptions({ year: 2007, month: 12 }, adultsOnly).days).toEqual(range(1, 31));

    const future = { minDate: "2026-12-08", maxDate: "2027-03-01" };
    expect(getDatePartOptions({ year: 2026 }, future).months).toEqual([12]);
    expect(getDatePartOptions({ year: 2026, month: 12 }, future).days).toEqual(range(8, 31));
    expect(getDatePartOptions({}, future).months).toEqual([1, 2, 3, 12]);
  });

  test("offers only years that fit a month and day picked first", () => {
    const adultsOnly = { minDate: "1926-01-01", maxDate: "2008-06-15" };
    expect(getDatePartOptions({ month: 12, day: 31 }, adultsOnly).years[0]).toBe(2007);
    expect(getDatePartOptions({ month: 6, day: 15 }, adultsOnly).years[0]).toBe(2008);

    const leapDayYears = getDatePartOptions(
      { month: 2, day: 29 },
      { minDate: "1996-01-01", maxDate: "2008-12-31" }
    ).years;
    expect(leapDayYears).toEqual([2008, 2004, 2000, 1996]);
  });

  test("does not offer February 29 when no leap year is in range", () => {
    expect(getDatePartOptions({ month: 2 }, { minDate: "2097-01-01", maxDate: "2103-12-31" }).days).toEqual(
      range(1, 28)
    );
  });
});

describe("keepPickableParts", () => {
  const wide = { minDate: "1926-01-01", maxDate: "2126-01-01" };

  test("clears the day when the new month or year no longer has it", () => {
    expect(keepPickableParts({ year: 2024, month: 2, day: 31 }, wide)).toEqual({ year: 2024, month: 2 });
    expect(keepPickableParts({ year: 2023, month: 2, day: 29 }, wide)).toEqual({ year: 2023, month: 2 });
  });

  test("clears a month outside the bounds of the picked year, and a day no remaining month has", () => {
    const adultsOnly = { minDate: "1926-01-01", maxDate: "2008-06-15" };
    expect(keepPickableParts({ year: 2008, month: 9, day: 1 }, adultsOnly)).toEqual({ year: 2008, day: 1 });
    expect(keepPickableParts({ year: 2008, month: 6, day: 20 }, adultsOnly)).toEqual({
      year: 2008,
      month: 6,
    });
  });

  test("keeps a pickable selection as it is", () => {
    expect(keepPickableParts({ year: 2024, month: 2, day: 29 }, wide)).toEqual({
      year: 2024,
      month: 2,
      day: 29,
    });
    expect(keepPickableParts({ day: 31 }, wide)).toEqual({ day: 31 });
  });
});

describe("getMonthNames", () => {
  test("names the twelve months in the survey language", () => {
    expect(getMonthNames("en-US")).toHaveLength(12);
    expect(getMonthNames("en-US")[0]).toBe("January");
    expect(getMonthNames("de")[2]).toBe("März");
    expect(getMonthNames("ar")[0]).toBe("يناير");
  });

  test("stays Gregorian in locales whose default calendar is not", () => {
    expect(getMonthNames("ar-SA")[0]).toBe("يناير");
  });

  test("falls back to English for an unknown locale code", () => {
    expect(getMonthNames("not a locale")[0]).toBe("January");
  });
});

describe("formatDatePartNumber", () => {
  test("writes years without grouping, in the survey language's digits", () => {
    expect(formatDatePartNumber(2008, "en-US")).toBe("2008");
    expect(formatDatePartNumber(2008, "de")).toBe("2008");
    expect(formatDatePartNumber(2008, "ar-EG")).toBe("٢٠٠٨");
  });
});

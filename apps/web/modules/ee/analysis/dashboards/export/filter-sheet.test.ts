import { describe, expect, test } from "vitest";
import { buildExportContext } from "./__fixtures__/context";
import { type TExportedFilters, buildFilterSheet } from "./filter-sheet";

const context = buildExportContext();

const TOPIC = "FeedbackRecords.responseTopic";
const CHANNEL = "FeedbackRecords.ed_channel";
const properties = [
  { id: TOPIC, label: "Response topic", valueType: "string" as const },
  { id: CHANNEL, label: "Channel", valueType: "string" as const, valueLabels: { ch1: "Email" } },
];
const filter = (
  field: string,
  values: string[],
  operator: "equals" | "notEquals" | "set" | "notSet" = "equals"
) => ({
  id: `${field}-${operator}`,
  field,
  operator,
  label: field,
  values,
});

const sheetOf = (filters: Partial<TExportedFilters>, viewedAs?: string) =>
  buildFilterSheet(
    {
      dashboardName: "NPS Overview",
      viewedAs,
      filters: { dateFilter: null, locked: [], open: [], requested: [], access: [], ...filters },
      properties,
    },
    context
  );

describe("buildFilterSheet", () => {
  test("names the dashboard, when it was downloaded in the organization's zone, and whose view it is", () => {
    const { intro } = sheetOf({}, "Vera Viewer");
    expect(intro[0]).toBe("NPS Overview");
    expect(intro[1]).toContain("Dec 25, 2026");
    expect(intro[1]).toContain("America/New_York");
    expect(intro[2]).toBe("Viewed as Vera Viewer");
    expect(sheetOf({}).intro).toHaveLength(2);
  });

  test("an Open filter shows the person's pick, not its default, and All without one", () => {
    const open = [filter(TOPIC, ["Pricing"]), filter(CHANNEL, ["ch2"])];
    const { rows } = sheetOf({ open, requested: [filter(CHANNEL, ["ch1"])] });
    expect(rows.slice(1)).toEqual([
      ["Response topic", "All", "Pinned for everyone"],
      [null, "Default in the app: Pricing. Not applied to this file.", null],
      [expect.stringContaining("Channel"), "Email", "Pinned for everyone"],
    ]);
  });

  test("a filter beside an Open one on the same field is the person's own", () => {
    const { rows } = sheetOf({
      open: [filter(TOPIC, [])],
      requested: [filter(TOPIC, ["Pricing"]), filter(TOPIC, ["Booking"], "notEquals")],
      locked: [filter(CHANNEL, ["ch1"])],
    });
    expect(rows.slice(1).map(([, value, setBy]) => [value, setBy])).toEqual([
      ["Email", "Locked for everyone"],
      ["Pricing", "Pinned for everyone"],
      ["Booking", "You"],
    ]);
  });

  test("is set and is not set keep their condition, and never read All", () => {
    const { rows } = sheetOf({
      locked: [filter(CHANNEL, [], "set")],
      requested: [filter(TOPIC, [], "notSet")],
    });
    expect(rows.slice(1)).toEqual([
      ["Channel is set", null, "Locked for everyone"],
      ["Response topic is not set", null, "You"],
    ]);
  });

  test("a Dashboard Viewer's data access is on the sheet", () => {
    const { rows } = sheetOf({ access: [{ label: "Region", values: ["North"], attributeLabel: "Region" }] });
    expect(rows[1]).toEqual(["Region", "North", "Data access"]);
  });

  test.each([
    [null, "Default"],
    [{ type: "all-time" as const }, "All time"],
    [{ type: "preset" as const, value: "this month" }, "This month (Dec 1"],
    [{ type: "custom" as const, range: ["2026-12-01", "2026-12-25"] as [string, string] }, "Dec 1"],
  ])("the date range reads as the filter bar shows it: %j", (dateFilter, text) => {
    expect(sheetOf({ dateFilter }).rows[0][1]).toContain(text);
  });
});

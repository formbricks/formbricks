/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import toast from "react-hot-toast";
import { beforeEach, expect, test, vi } from "vitest";
import {
  RESPONSE_TOPIC_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
} from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { useTopicPicker } from "./use-topic-picker";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: Record<string, string>) =>
    [key.split(".").at(-1), ...Object.values(options ?? {})].join("|");
  return { useTranslation: () => ({ t }) };
});
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn() } }));

const click = (personalFilters: TDashboardFilterState[], value: string | null, isApplied = true) => {
  const view = { personalFilters, pickedOpenFilters: [], handleViewChange: vi.fn(() => isApplied) };
  const { result } = renderHook(() => useTopicPicker(view, () => "Response topic", false));
  result.current?.onPick({ dimension: TOPIC_DIMENSION_ID, value });
};
const booking: TDashboardFilterState = {
  field: RESPONSE_TOPIC_DIMENSION_ID,
  operator: "equals",
  values: ["Booking"],
};

beforeEach(() => vi.clearAllMocks());

test.each([
  ["a first Topic", [], "Booking", "topic_filter_added|Response topic|Booking"],
  ["Unclassified", [], null, "topic_filter_added|Response topic|topic_value_unclassified"],
  ["another Topic", [booking], "Pricing", "topic_filter_updated"],
  ["the picked Topic again", [booking], "Booking", "topic_filter_removed"],
])("says what clicking %s did to the dashboard", (_, personal, value, message) => {
  click(personal, value);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith(message, { duration: 5000 });
});

test("says nothing when the view had no room for the filter", () => {
  click([], "Booking", false);
  expect(toast.success).not.toHaveBeenCalled();
});

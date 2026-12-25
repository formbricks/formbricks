/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import toast from "react-hot-toast";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS, type TOpenDashboardFilter } from "../lib/dashboard-filters";
import { useOpenDashboardFilters } from "./use-open-dashboard-filters";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const OPEN: TOpenDashboardFilter = {
  id: "clof000000000000000000001",
  field: "FeedbackRecords.ed_plan_64879f7d",
  operator: "equals",
  label: "Plan",
  values: ["Pro"],
};
const own = (field: string, operator: TDashboardFilterState["operator"], values: string[]) => ({
  field: `FeedbackRecords.${field}`,
  operator,
  values,
});

const setup = ({
  personalFilters = [] as TDashboardFilterState[],
  openFilters = [OPEN],
  canEdit = true,
} = {}) => {
  const save = vi.fn().mockResolvedValue(true);
  const view = {
    personalFilters,
    pickedOpenFilters: openFilters.map((filter) => ({ filter, values: filter.values, isChanged: false })),
    handleOpenPickChange: vi.fn(() => true),
    forgetOpenPick: vi.fn(),
    dropPersonalFilters: vi.fn(),
  };
  const dashboard = { id: "d1", openFilters } as TAppDashboard;
  const { result } = renderHook(() =>
    useOpenDashboardFilters({
      dashboard,
      viewFilters: view,
      properties: [],
      fieldLabel: () => "Source",
      canEdit,
      write: { save, isSaving: false },
    })
  );
  return { result, save, view };
};

describe("useOpenDashboardFilters", () => {
  beforeEach(() => vi.clearAllMocks());

  test("pins the filters that take a value, and leaves is set with the editor", async () => {
    const source = own("sourceName", "equals", ["Web"]);
    const isSet = own("language", "set", []);
    const { result, save, view } = setup({ personalFilters: [source, isSet] });

    await act(() => result.current.pinPersonalFilters());

    expect(save).toHaveBeenCalledWith(
      { openFilters: [OPEN, { ...source, id: expect.any(String), label: "Source" }] },
      "workspace.analysis.dashboards.filters_pinned"
    );
    expect(view.dropPersonalFilters).toHaveBeenCalledWith([source]);
  });

  test("has nothing to pin while every filter can only be locked", () => {
    const { result } = setup({ personalFilters: [own("language", "set", [])] });
    expect(result.current).toMatchObject({ canPin: true, hasPinnable: false });
  });

  test("refuses to pin past the limit, and keeps the filters when the save fails", async () => {
    const personalFilters = [own("sourceName", "equals", ["Web"])];
    const full = Array.from({ length: MAX_DASHBOARD_FILTERS }, (_, index) => ({ ...OPEN, id: `o${index}` }));
    const refused = setup({ personalFilters, openFilters: full });
    await act(() => refused.result.current.pinPersonalFilters());
    expect(refused.save).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_limit_reached");

    const failed = setup({ personalFilters });
    failed.save.mockResolvedValue(false);
    await act(() => failed.result.current.pinPersonalFilters());
    expect(failed.view.dropPersonalFilters).not.toHaveBeenCalled();
  });

  test("makes picks the default, after which the editor follows it like everyone", async () => {
    const { result, save, view } = setup();
    await act(() => Promise.resolve(result.current.toolbarFilters.onMakeDefault?.(OPEN.id, ["Free"])));
    expect(save).toHaveBeenCalledWith(
      { openFilters: [{ ...OPEN, values: ["Free"] }] },
      "workspace.analysis.dashboards.default_picks_saved"
    );
    expect(view.forgetOpenPick).toHaveBeenCalledWith(OPEN.id, [{ ...OPEN, values: ["Free"] }]);
  });

  test("makes nothing the default that the editor's own view has no room for", async () => {
    const { result, save, view } = setup();
    view.handleOpenPickChange.mockReturnValue(false);
    await act(() => Promise.resolve(result.current.toolbarFilters.onMakeDefault?.(OPEN.id, ["Free"])));
    expect(save).not.toHaveBeenCalled();
  });

  test("undoing a removal keeps a filter pinned meanwhile", () => {
    const second = { ...OPEN, id: "second" };
    const { result, save } = setup({ openFilters: [OPEN, second] });
    act(() => result.current.toolbarFilters.onRemove?.(OPEN.id));
    const [, , undo] = save.mock.lastCall as [unknown, string, { onClick: () => void }];
    act(() => undo.onClick());
    const [restore] = save.mock.lastCall as [(current: Pick<TAppDashboard, "openFilters">) => unknown];
    const newer = { ...OPEN, id: "newer" };
    expect(restore({ openFilters: [second, newer] })).toEqual({ openFilters: [OPEN, second, newer] });
    expect(restore({ openFilters: [newer, OPEN] })).toEqual({ openFilters: [newer, OPEN] });
  });

  test("a viewer changes the values of a pinned field, and can neither remove it nor set its default", () => {
    const { result } = setup({ canEdit: false });
    const { filters, onRemove, onMakeDefault } = result.current.toolbarFilters;
    expect(onRemove).toBeUndefined();
    expect(onMakeDefault).toBeUndefined();
    // Named by the filter and held to its operator, though no property is listed for the field.
    expect(filters[0].property).toMatchObject({ label: "Plan", ruleOperators: ["equals"] });
  });
});

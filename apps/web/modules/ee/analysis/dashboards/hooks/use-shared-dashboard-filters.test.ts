/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import toast from "react-hot-toast";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS, type TOpenDashboardFilter } from "../lib/dashboard-filters";
import { useSharedDashboardFilters } from "./use-shared-dashboard-filters";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const stated = (id: string, field: string, values: string[]): TOpenDashboardFilter => ({
  id,
  field: `FeedbackRecords.${field}`,
  operator: "equals",
  label: "Plan",
  values,
});
const PINNED = stated("pinned", "ed_plan_64879f7d", ["Pro"]);
const LOCKED = stated("locked", "language", ["de"]);
const OWN: TDashboardFilterState = {
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  values: ["Web"],
};
const stateOf = ({ field, operator }: TOpenDashboardFilter, values: string[]) => ({
  field,
  operator,
  values,
});

/** A dashboard whose save answers with what it would then hold. */
const setup = ({
  personalFilters = [OWN],
  openFilters = [PINNED],
  filters = [LOCKED],
  canEdit = true,
  isSaved = true,
} = {}) => {
  const dashboard = { id: "d1", openFilters, filters } as unknown as TAppDashboard;
  const saves: { filters: unknown[]; openFilters: unknown[] }[] = [];
  let current = dashboard;
  const save = vi.fn((toSave: (now: TAppDashboard) => object) => {
    if (!isSaved) return Promise.resolve(null);
    current = { ...current, ...toSave(current) };
    saves.push({ filters: current.filters, openFilters: current.openFilters });
    return Promise.resolve(current);
  });
  const view = {
    personalFilters,
    pickedOpenFilters: openFilters.map((filter) => ({ filter, values: filter.values, isChanged: false })),
    handleOpenPickChange: vi.fn(() => true),
    forgetOpenPick: vi.fn(),
    dropPersonalFilter: vi.fn(),
    addPersonalFilter: vi.fn(),
  };
  const { result } = renderHook(() =>
    useSharedDashboardFilters({
      dashboard,
      viewFilters: view,
      properties: [],
      fieldLabel: () => "Source",
      canEdit,
      write: { save, isSaving: false } as never,
    })
  );
  const accept = (skipNextTime = false) =>
    act(async () => {
      result.current.confirmation.accept(skipNextTime);
      await Promise.resolve();
    });
  return { result, save, saves, view, accept };
};

const ownAsToolbar = { property: OWN.field, operator: "equals" as const, values: OWN.values };

describe("useSharedDashboardFilters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  test.each([
    ["open", "pin", "openFilters"],
    ["locked", "lock", "filters"],
  ] as const)("shares one own filter as %s, only once confirmed", async (scope, change, list) => {
    const { result, save, saves, view, accept } = setup();
    act(() => result.current.scope?.onChangeScope(ownAsToolbar, scope));

    expect(result.current.confirmation.pendingChange).toBe(change);
    expect(save).not.toHaveBeenCalled();

    await accept();
    expect(saves[0][list]).toEqual([
      list === "filters" ? LOCKED : PINNED,
      { ...OWN, id: expect.any(String), label: "Source" },
    ]);
    expect(view.dropPersonalFilter).toHaveBeenCalledWith(OWN);
  });

  test("changes nothing when the change is called off, and keeps the own filter when the save fails", async () => {
    const calledOff = setup();
    act(() => calledOff.result.current.scope?.onChangeScope(ownAsToolbar, "open"));
    act(() => calledOff.result.current.confirmation.cancel());
    expect(calledOff.result.current.confirmation.pendingChange).toBeNull();
    expect(calledOff.save).not.toHaveBeenCalled();

    const failed = setup({ isSaved: false });
    act(() => failed.result.current.scope?.onChangeScope(ownAsToolbar, "open"));
    await failed.accept();
    expect(failed.view.dropPersonalFilter).not.toHaveBeenCalled();
  });

  test("stops asking, for every kind of change, once told not to", async () => {
    const { result, saves, accept } = setup();
    act(() => result.current.scope?.onChangeScope(ownAsToolbar, "open"));
    await accept(true);
    await act(async () => {
      result.current.locked.onChange?.(0, ["fr"]);
      await Promise.resolve();
    });
    expect(result.current.confirmation.pendingChange).toBeNull();
    expect(saves[1].filters).toEqual([{ ...LOCKED, values: ["fr"] }]);
  });

  test("moves a pinned filter to locked, and a locked one to pinned, in one save", async () => {
    const { result, saves, accept } = setup();
    act(() => result.current.openFilters.onChangeScope?.(PINNED.id, ["Free"], "locked"));
    await accept();
    expect(saves[0]).toEqual({
      openFilters: [],
      filters: [LOCKED, { ...PINNED, id: expect.any(String), values: ["Free"] }],
    });

    act(() => result.current.locked.onChangeScope?.(0, ["de"], "open"));
    await accept();
    expect(saves[1].openFilters).toEqual([{ ...LOCKED, id: expect.any(String) }]);
  });

  test("gives a shared filter back to the editor alone", async () => {
    const { result, saves, view, accept } = setup();
    act(() => result.current.locked.onChangeScope?.(0, ["fr"], "own"));
    expect(result.current.confirmation.pendingChange).toBe("unshare");
    await accept();
    expect(saves[0].filters).toEqual([]);
    expect(view.addPersonalFilter).toHaveBeenCalledWith(stateOf(LOCKED, ["fr"]), [PINNED]);
  });

  test("refuses to take a filter back into a full view, before anyone loses it", () => {
    const personalFilters = Array.from({ length: MAX_DASHBOARD_FILTERS - 1 }, (_, index) => ({
      ...OWN,
      values: [`v${index}`],
    }));
    const { result } = setup({ personalFilters });
    act(() => result.current.locked.onChangeScope?.(0, ["fr"], "own"));
    expect(result.current.confirmation.pendingChange).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_limit_reached");

    // The pinned one already takes a place in that view, so it only changes hands.
    act(() => result.current.openFilters.onChangeScope?.(PINNED.id, ["Pro"], "own"));
    expect(result.current.confirmation.pendingChange).toBe("unshare");
  });

  test("refuses to share past the limit", () => {
    const openFilters = Array.from({ length: MAX_DASHBOARD_FILTERS }, (_, index) =>
      stated(`o${index}`, "language", ["de"])
    );
    const { result } = setup({ openFilters });
    act(() => result.current.scope?.onChangeScope(ownAsToolbar, "open"));
    expect(result.current.confirmation.pendingChange).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  test("undoing a removal puts the filter back in its place among the ones there by then", async () => {
    const second = { ...PINNED, id: "second" };
    const { result, save, accept } = setup({ openFilters: [PINNED, second] });
    act(() => result.current.openFilters.onRemove?.(PINNED.id));
    expect(save).not.toHaveBeenCalled();
    await accept();
    const [, , undo] = save.mock.lastCall as unknown as [unknown, string, { onClick: () => void }];
    act(() => undo.onClick());
    const [restore] = save.mock.lastCall as unknown as [(now: object) => { openFilters: unknown }];
    const newer = { ...PINNED, id: "newer" };
    expect(restore({ filters: [], openFilters: [second, newer] }).openFilters).toEqual([
      PINNED,
      second,
      newer,
    ]);
    expect(restore({ filters: [], openFilters: [newer, PINNED] }).openFilters).toEqual([newer, PINNED]);
  });

  test("sets picks as the default, after which the editor follows it like everyone", async () => {
    const { result, saves, view, accept } = setup();
    act(() => result.current.openFilters.onMakeDefault?.(PINNED.id, ["Free"]));
    expect(result.current.confirmation.pendingChange).toBe("setDefault");
    await accept();
    expect(saves[0].openFilters).toEqual([{ ...PINNED, values: ["Free"] }]);
    expect(view.forgetOpenPick).toHaveBeenCalledWith(PINNED.id, [{ ...PINNED, values: ["Free"] }]);
  });

  test("makes nothing the default that the editor's own view has no room for", () => {
    const { result, view } = setup();
    view.handleOpenPickChange.mockReturnValue(false);
    act(() => result.current.openFilters.onMakeDefault?.(PINNED.id, ["Free"]));
    expect(result.current.confirmation.pendingChange).toBeNull();
  });

  test("a viewer gets the chips without any way to change them for others", () => {
    const { result } = setup({ canEdit: false });
    const { locked, openFilters, scope } = result.current;
    expect(scope).toBeUndefined();
    expect(Object.values(locked).some((value) => typeof value === "function")).toBe(false);
    expect(Object.keys(openFilters).sort()).toEqual(["filters", "hint", "onChange"]);
    // Named by the filter and held to its operator, though no property is listed for the field.
    expect(openFilters.filters[0].property).toMatchObject({ label: "Plan", ruleOperators: ["equals"] });
  });
});

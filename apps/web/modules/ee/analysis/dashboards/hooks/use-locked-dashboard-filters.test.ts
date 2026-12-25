/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import toast from "react-hot-toast";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type TAppDashboard,
  isStaleDashboardError,
  replaceDashboard,
} from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { useDashboardFiltersWrite } from "./use-dashboard-filters-write";
import { useLockedDashboardFilters } from "./use-locked-dashboard-filters";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/modules/ee/analysis/lib/api-client", async (importActual) => ({
  ...(await importActual<typeof import("@/modules/ee/analysis/lib/api-client")>()),
  replaceDashboard: vi.fn(),
  isStaleDashboardError: vi.fn(),
}));

const dashboard: TAppDashboard = {
  id: "cldash00000000000000000001",
  workspaceId: "clws000000000000000000001",
  name: "Board",
  updatedAt: "2026-01-01T00:00:00.000Z",
  filters: [],
  openFilters: [],
  pages: [],
  widgets: [],
};

const ownFilter: TDashboardFilterState = {
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  values: ["web"],
};

const setup = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const onPersonalFiltersChange = vi.fn();
  const beginWrite = vi.fn();
  const endWrite = vi.fn();
  const { result } = renderHook(
    () =>
      useLockedDashboardFilters({
        dashboard,
        personalFilters: [ownFilter],
        fieldLabel: () => "Source",
        onPersonalFiltersChange,
        canEdit: true,
        write: useDashboardFiltersWrite({ dashboard, beginWrite, endWrite }),
      }),
    { wrapper }
  );
  return { result, onPersonalFiltersChange, beginWrite, endWrite };
};

describe("useLockedDashboardFilters: locking the person's own filters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isStaleDashboardError).mockReturnValue(false);
  });

  test("clears the person's own filters once the lock is saved, and ends the write", async () => {
    vi.mocked(replaceDashboard).mockResolvedValue(dashboard);
    const { result, onPersonalFiltersChange, beginWrite, endWrite } = setup();

    await act(() => result.current.lockPersonalFilters());

    expect(onPersonalFiltersChange).toHaveBeenCalledWith([]);
    expect(beginWrite).toHaveBeenCalledTimes(1);
    expect(endWrite).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("workspace.analysis.dashboards.filters_locked");
    expect(result.current.isSaving).toBe(false);
  });

  test("keeps the person's own filters when the save fails, and still ends the write", async () => {
    vi.mocked(replaceDashboard).mockRejectedValue(new Error("boom"));
    const { result, onPersonalFiltersChange, endWrite } = setup();

    await act(() => result.current.lockPersonalFilters());

    expect(onPersonalFiltersChange).not.toHaveBeenCalled();
    expect(endWrite).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(result.current.isSaving).toBe(false);
  });

  test("keeps the person's own filters when the dashboard changed meanwhile, and still ends the write", async () => {
    vi.mocked(replaceDashboard).mockRejectedValue(new Error("stale"));
    vi.mocked(isStaleDashboardError).mockReturnValue(true);
    const { result, onPersonalFiltersChange, endWrite } = setup();

    await act(() => result.current.lockPersonalFilters());

    expect(onPersonalFiltersChange).not.toHaveBeenCalled();
    expect(endWrite).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.dashboard_filters_stale");
  });
});

test("undoing Unlock all keeps a filter locked meanwhile", async () => {
  const locked = (id: string) => ({ ...ownFilter, id, label: "Source" });
  const board = { ...dashboard, filters: [locked("a"), locked("b")] };
  const save = vi.fn().mockResolvedValue(true);
  const { result } = renderHook(() =>
    useLockedDashboardFilters({
      dashboard: board,
      personalFilters: [],
      fieldLabel: () => "Source",
      onPersonalFiltersChange: vi.fn(),
      canEdit: true,
      write: { save, isSaving: false },
    })
  );

  await act(() => result.current.unlockAllFilters());
  const [, , undo] = save.mock.lastCall as [unknown, string, { onClick: () => void }];
  act(() => undo.onClick());

  const [restore] = save.mock.lastCall as [(current: Pick<TAppDashboard, "filters">) => unknown];
  expect(restore({ filters: [locked("new")] })).toEqual({
    filters: [locked("a"), locked("b"), locked("new")],
  });
  expect(restore({ filters: [locked("a")] })).toEqual({ filters: [locked("b"), locked("a")] });
});

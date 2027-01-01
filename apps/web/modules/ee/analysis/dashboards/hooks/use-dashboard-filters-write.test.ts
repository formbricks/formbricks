/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { type TAppDashboard, replaceDashboard } from "@/modules/ee/analysis/lib/api-client";
import { useDashboardFiltersWrite } from "./use-dashboard-filters-write";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/modules/ee/analysis/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/analysis/lib/api-client")>()),
  replaceDashboard: vi.fn(),
}));

const lock = (id: string) => ({ id, field: "f", operator: "equals", values: ["a"] }) as never;
const dashboard = {
  id: "d1",
  name: "Overview",
  updatedAt: "v0",
  widgets: [],
  filters: [],
  openFilters: [],
} as unknown as TAppDashboard;

describe("useDashboardFiltersWrite", () => {
  beforeEach(() => vi.clearAllMocks());

  test("a save made while another runs waits, and starts from what that one wrote", async () => {
    let version = 0;
    const finish: (() => void)[] = [];
    vi.mocked(replaceDashboard).mockImplementation(
      (_id, body) =>
        new Promise((resolve) => {
          version += 1;
          const written = { ...dashboard, ...body, updatedAt: `v${version}` } as never;
          finish.push(() => resolve(written));
        })
    );
    const client = new QueryClient();
    const { result } = renderHook(
      () => useDashboardFiltersWrite({ dashboard, beginWrite: vi.fn(), endWrite: vi.fn() }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client }, children),
      }
    );
    const add = (id: string) =>
      result.current.save((current) => ({ filters: [...current.filters, lock(id)] }), "saved");

    let saves: Promise<unknown> = Promise.resolve();
    await act(async () => {
      saves = Promise.all([add("one"), add("two")]);
      await vi.waitFor(() => expect(finish).toHaveLength(1));
    });
    expect(replaceDashboard).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish[0]();
      await vi.waitFor(() => expect(finish).toHaveLength(2));
      finish[1]();
      await saves;
    });

    expect(vi.mocked(replaceDashboard).mock.calls[1][1]).toMatchObject({
      expectedUpdatedAt: "v1",
      filters: [lock("one"), lock("two")],
    });
  });
});

/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import toast from "react-hot-toast";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { patchCreative } from "../lib/editor-api";
import { useCreativeStatusChange } from "./use-creative-status-change";

vi.mock("react-hot-toast", () => {
  const toastFn = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toastFn, toast: toastFn };
});

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

const openers = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../lib/popup-opener-api", () => ({
  popupOpenersQuery: ({ popupId }: { popupId: string }) => ({
    queryKey: ["popupOpeners", popupId],
    queryFn: () => Promise.resolve(openers.list),
  }),
}));

vi.mock("../lib/editor-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/editor-api")>()),
  patchCreative: vi.fn(),
}));

const CREATIVE_ID = "clcr1234567890123456789012";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    QueryClientProvider,
    { client: new QueryClient({ defaultOptions: { mutations: { retry: false } } }) },
    children
  );

const renderStatusChange = (type = "banner") =>
  renderHook(
    () => useCreativeStatusChange({ workspaceId: "clws1234567890123456789012", id: CREATIVE_ID, type }),
    {
      wrapper,
    }
  );

describe("useCreativeStatusChange", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("confirms a resume when the creative now shows Active", async () => {
    vi.mocked(patchCreative, { partial: true }).mockResolvedValue({
      displayStatus: "active",
      displayStatusReason: null,
    });
    const { result } = renderStatusChange();

    act(() => result.current.changeStatus("inProgress", "paused"));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("workspace.creatives.summary.toast_resumed")
    );
    expect(patchCreative).toHaveBeenCalledWith(CREATIVE_ID, { status: "inProgress" });
  });

  test("tells why a resumed creative stays paused instead of confirming it", async () => {
    vi.mocked(patchCreative, { partial: true }).mockResolvedValue({
      displayStatus: "paused",
      displayStatusReason: "surveyNotActive",
    });
    const { result } = renderStatusChange();

    act(() => result.current.changeStatus("inProgress", "paused"));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("workspace.creatives.summary.toast_waiting_for_survey", {
        duration: 6000,
      })
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  test("shows the server's reason when the change is refused", async () => {
    vi.mocked(patchCreative).mockRejectedValue(new Error("The creative is archived"));
    const { result } = renderStatusChange();

    act(() => result.current.changeStatus("paused"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The creative is archived"));
    expect(toast.success).not.toHaveBeenCalled();
  });

  test("pausing a Pop-up that creatives open asks first, naming them, and pauses once confirmed", async () => {
    openers.list = [
      { id: "opener-1", name: "Savings Banner", type: "banner", state: { status: "active", reason: null } },
    ];
    vi.mocked(patchCreative, { partial: true }).mockResolvedValue({
      displayStatus: "paused",
      displayStatusReason: null,
    });
    const { result } = renderStatusChange("popup");

    act(() => result.current.changeStatus("paused", "inProgress"));

    await waitFor(() => expect(result.current.takedownDialog.open).toBe(true));
    expect(result.current.takedownDialog.plan).toMatchObject({ kind: "pause", openers: openers.list });
    expect(patchCreative).not.toHaveBeenCalled();

    act(() => result.current.takedownDialog.onConfirm());

    await waitFor(() => expect(patchCreative).toHaveBeenCalledWith(CREATIVE_ID, { status: "paused" }));
  });

  test("pausing a Pop-up no creative opens asks nothing", async () => {
    openers.list = [];
    vi.mocked(patchCreative, { partial: true }).mockResolvedValue({
      displayStatus: "paused",
      displayStatusReason: null,
    });
    const { result } = renderStatusChange("popup");

    act(() => result.current.changeStatus("paused", "inProgress"));

    await waitFor(() => expect(patchCreative).toHaveBeenCalledWith(CREATIVE_ID, { status: "paused" }));
    expect(result.current.takedownDialog.open).toBe(false);
  });
});

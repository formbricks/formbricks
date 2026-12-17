/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  useCallerIpLabel,
  usePasteErrorMessage,
  useTimeIfToday,
  useTypeLabel,
} from "./webhook-trigger-labels";

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
    i18n: { language: "en-US" },
  };
  return { useTranslation: () => translation };
});

describe("useTimeIfToday", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 30, 15, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a call from today reads as a time of day", () => {
    const { result } = renderHook(() => useTimeIfToday());

    expect(result.current(new Date(2026, 10, 30, 8, 1).toISOString())).toBe("8:01 AM");
  });

  test("a call from another day has no time of day", () => {
    const { result } = renderHook(() => useTimeIfToday());

    expect(result.current(new Date(2026, 10, 29, 8, 1).toISOString())).toBeNull();
  });
});

describe("useCallerIpLabel", () => {
  test("a missing caller IP reads as unknown", () => {
    const { result } = renderHook(() => useCallerIpLabel());

    expect(result.current(null)).toBe("workspace.workflows.run_caller_unknown");
  });

  test("a known caller IP is shown as is", () => {
    const { result } = renderHook(() => useCallerIpLabel());

    expect(result.current("203.0.113.7")).toContain("203.0.113.7");
  });
});

describe("useTypeLabel and usePasteErrorMessage", () => {
  test("each variable type has its own label", () => {
    const { result } = renderHook(() => useTypeLabel());

    expect(result.current("true_false")).toBe("workspace.workflows.variable_type_boolean");
    expect(result.current("unsupported")).toBe("workspace.workflows.variable_not_supported");
  });

  test("a payload over the size limit names the limit in KB", () => {
    const { result } = renderHook(() => usePasteErrorMessage());

    expect(result.current("too_large")).toMatch(
      /^workspace\.workflows\.webhook_paste_too_large \{"size":\d+\}$/
    );
    expect(result.current("invalid_json")).toBe("workspace.workflows.webhook_paste_invalid_json");
  });
});

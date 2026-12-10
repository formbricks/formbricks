/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TKitContrastWarning } from "../../lib/contrast";
import type { TEmailContrastWarning } from "../../lib/email-contrast";
import { useContrastMessages } from "./use-contrast-messages";

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key}:${values.ratio}:${values.minimum}:${values.direction}` : key,
  };
  return { useTranslation: () => translation };
});

const CARD_TEXT: TEmailContrastWarning = {
  key: "cardText",
  against: "card",
  ratio: 3.4,
  minimum: 4.5,
  direction: "darker",
};
const BRAND_TEXT: TEmailContrastWarning = {
  key: "brandText",
  against: "button",
  ratio: 2.1,
  minimum: 4.5,
  direction: "lighter",
};

describe("useContrastMessages", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("each warned field gets its line, for the colors the editor opens with at once", () => {
    const { result } = renderHook(() => useContrastMessages([CARD_TEXT]));

    expect(result.current.messages).toEqual({
      cardText: "workspace.settings.brand_kits.editor.contrast_on_card:3.4:4.5:darker",
    });
    expect(result.current.warnings).toEqual([CARD_TEXT]);
  });

  test("a color moving mid-drag changes nothing until it rests for 400 ms", async () => {
    const { result, rerender } = renderHook(({ warnings }) => useContrastMessages(warnings), {
      initialProps: { warnings: [] as TEmailContrastWarning[] },
    });

    rerender({ warnings: [CARD_TEXT] });
    await act(() => vi.advanceTimersByTimeAsync(300));
    // A new array with the same warnings is no change: it doesn't restart the wait.
    rerender({ warnings: [{ ...CARD_TEXT }] });
    await act(() => vi.advanceTimersByTimeAsync(99));
    expect(result.current.messages).toEqual({});

    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(Object.keys(result.current.messages)).toEqual(["cardText"]);

    // Crossing back above the minimum mid-drag: the line stays until the color rests again.
    rerender({ warnings: [BRAND_TEXT] });
    await act(() => vi.advanceTimersByTimeAsync(200));
    rerender({ warnings: [] });
    await act(() => vi.advanceTimersByTimeAsync(399));
    expect(Object.keys(result.current.messages)).toEqual(["cardText"]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.messages).toEqual({});
    expect(result.current.warnings).toEqual([]);
  });

  test("only the warnings shown get a field line; every settled warning stays listed", () => {
    const light: TKitContrastWarning = {
      key: "brandColor",
      appearance: "light",
      against: "card",
      ratio: 3.4,
      minimum: 4.5,
      direction: "darker",
    };
    const dark: TKitContrastWarning = { ...light, key: "buttonTextColor", appearance: "dark" };

    const { result } = renderHook(() =>
      useContrastMessages([light, dark], (warning) => warning.appearance === "dark")
    );

    expect(Object.keys(result.current.messages)).toEqual(["buttonTextColor"]);
    expect(result.current.warnings).toEqual([light, dark]);
  });

  test("a color warned on two surfaces gets the line of the worse one, whichever comes first", () => {
    const onCard: TKitContrastWarning = {
      key: "elementHeadlineColor",
      appearance: "light",
      against: "card",
      ratio: 2.3,
      minimum: 4.5,
      direction: "darker",
    };
    const onBackground: TKitContrastWarning = { ...onCard, against: "background", ratio: 4.1 };

    for (const warnings of [
      [onCard, onBackground],
      [onBackground, onCard],
    ]) {
      const { result } = renderHook(() => useContrastMessages(warnings));
      expect(result.current.messages).toEqual({
        elementHeadlineColor: "workspace.settings.brand_kits.editor.contrast_on_card:2.3:4.5:darker",
      });
      expect(result.current.warnings).toHaveLength(2);
    }
  });
});

/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { de, enUS, es, fr, it as itLocale } from "date-fns/locale";
import { describe, expect, test } from "vitest";
import { countDateFnsLocaleListeners, registerDateFnsLocale, useDateFnsLocale } from "./locale";

// Only English is bundled (ENG-7994): the date question renders through this hook, which has to re-render
// when an on-demand locale lands and must not flash English while a newly chosen one is on its way. The
// registry and the last shown locale are module-global, so the tests run in order and each uses locales
// no earlier test registered.
describe("useDateFnsLocale", () => {
  test("returns undefined without a code, so the calendar keeps its own default", () => {
    const { result } = renderHook(() => useDateFnsLocale(undefined));
    expect(result.current).toBeUndefined();
  });

  test("renders English while a locale is on its way, then re-renders in it", () => {
    const { result } = renderHook(() => useDateFnsLocale("de-DE"));
    expect(result.current).toBe(enUS);

    act(() => registerDateFnsLocale("de", de));

    expect(result.current).toBe(de);
  });

  test("a failed load renders English", () => {
    const { result } = renderHook(() => useDateFnsLocale("ja-JP"));

    act(() => registerDateFnsLocale("ja", null));

    expect(result.current).toBe(enUS);
  });

  test("a language switch keeps the last shown locale until the next one settles", () => {
    act(() => registerDateFnsLocale("fr", fr));
    const { result, rerender } = renderHook((code: string) => useDateFnsLocale(code), {
      initialProps: "fr-FR",
    });
    expect(result.current).toBe(fr);

    rerender("es-ES");
    expect(result.current).toBe(fr);

    act(() => registerDateFnsLocale("es", es));
    expect(result.current).toBe(es);
  });

  test("a date question mounted while a switch is in flight shows the last shown locale too", () => {
    act(() => registerDateFnsLocale("it", itLocale));
    renderHook(() => useDateFnsLocale("it-IT"));

    const { result } = renderHook(() => useDateFnsLocale("nl-NL"));
    expect(result.current).toBe(itLocale);
  });

  // Read off the listener set: an unmounted hook cannot render again, so its output would pass whether
  // or not the subscription leaked.
  test("stops listening once unmounted", () => {
    const listenersBefore = countDateFnsLocaleListeners();
    const { unmount } = renderHook(() => useDateFnsLocale("ro-RO"));
    expect(countDateFnsLocaleListeners()).toBe(listenersBefore + 1);

    unmount();

    expect(countDateFnsLocaleListeners()).toBe(listenersBefore);
  });
});

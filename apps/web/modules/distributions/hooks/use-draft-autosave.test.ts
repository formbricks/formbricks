/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AUTOSAVE_DELAY_MS, useDraftAutosave } from "./use-draft-autosave";

type TProps = { patch: Record<string, unknown>; isBlocked?: boolean; enabled?: boolean };

const setup = (save: (patch: Record<string, unknown>) => Promise<unknown>, initial: TProps) =>
  renderHook(
    ({ patch, isBlocked = false, enabled = true }: TProps) =>
      useDraftAutosave({ enabled, patch, isBlocked, save }),
    { initialProps: initial }
  );

// Lets the save's promise settle inside act, so the hook's state after it is read.
const settle = () => act(async () => {});
const tick = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe("useDraftAutosave", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("saves a change once the author stops typing, then reports it saved", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = setup(save, { patch: {} });
    expect(result.current.state).toBe("idle");

    rerender({ patch: { name: "N" } });
    rerender({ patch: { name: "Ne" } });
    expect(result.current.state).toBe("pending");
    tick(AUTOSAVE_DELAY_MS - 1);
    expect(save).not.toHaveBeenCalled();

    tick(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ name: "Ne" });

    await settle();
    // The stored distribution now holds the change, so there is nothing left to send.
    rerender({ patch: {} });
    expect(result.current.state).toBe("saved");
  });

  test("doesn't save a form the API would refuse, nor while switched off", () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = setup(save, { patch: { pin: "12" }, isBlocked: true });
    tick(AUTOSAVE_DELAY_MS * 2);
    expect(save).not.toHaveBeenCalled();
    expect(result.current.state).toBe("blocked");

    rerender({ patch: { name: "N" }, enabled: false });
    tick(AUTOSAVE_DELAY_MS * 2);
    expect(save).not.toHaveBeenCalled();
  });

  test("a refused save is reported and not retried until the form changes", async () => {
    const save = vi.fn().mockRejectedValue(new Error("Slug taken"));
    const { result, rerender } = setup(save, { patch: { slug: "taken" } });

    tick(AUTOSAVE_DELAY_MS);
    await settle();
    expect(result.current.state).toBe("failed");
    expect(result.current.error?.message).toBe("Slug taken");

    tick(AUTOSAVE_DELAY_MS * 3);
    expect(save).toHaveBeenCalledTimes(1);

    rerender({ patch: { slug: "free" } });
    tick(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  test("flush saves the waiting change at once, for Publish and Back", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = setup(save, { patch: { name: "N" } });

    let saved = false;
    await act(async () => {
      saved = await result.current.flush();
    });
    expect(saved).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);

    // The debounce it replaced doesn't send it a second time.
    tick(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("flush reports a form that can't be saved", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = setup(save, { patch: { pin: "1" }, isBlocked: true });

    let saved = true;
    await act(async () => {
      saved = await result.current.flush();
    });
    expect(saved).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});

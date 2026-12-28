/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useCanvasViewport } from "./use-canvas-viewport";

const setCenter = vi.hoisted(() => vi.fn());
vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({
    getInternalNode: () => ({
      measured: { width: 100, height: 50 },
      internals: { positionAbsolute: { x: 900, y: 100 } },
    }),
    getViewport: () => ({ x: 0, y: 0, zoom: 2 }),
    setCenter,
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("closing the inspector cancels a pending pan, reopening centers the hidden step at the current zoom", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const canvasRef = { current: document.createElement("div") };
  canvasRef.current.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const { rerender } = renderHook(
    (open: boolean) =>
      useCanvasViewport({ canvasRef, openNodeId: open ? "step" : null, isInspectorVisible: open }),
    { initialProps: true }
  );
  rerender(false);
  vi.runAllTimers();
  expect(setCenter).not.toHaveBeenCalled();
  rerender(true);
  vi.runAllTimers();
  expect(setCenter).toHaveBeenCalledWith(950, 125, { zoom: 2, duration: 0 });
});

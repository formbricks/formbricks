/**
 * @vitest-environment jsdom
 */
import { buildDefinition } from "../lib/__mocks__/definition-to-flow-fixtures";
import { workflow } from "../state/__mocks__/editor-fixtures";
import { act, renderHook } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { type ReactNode, createElement } from "react";
import { expect, test, vi } from "vitest";
import {
  cutWorkflowStepIdsAtom,
  hydrateWorkflowEditorAtom,
  isCanvasLockedAtom,
  setSelectedWorkflowNodeIdAtom,
} from "../state/editor";
import { useStepClipboardShortcuts } from "./use-step-clipboard";

vi.mock("react-hot-toast", () => ({ default: { success: vi.fn() } }));

test("locking the canvas releases the cut shortcut and unlocking restores it", () => {
  const store = createStore();
  store.set(hydrateWorkflowEditorAtom, {
    workflow: { ...workflow, definition: buildDefinition() },
    flowNodes: [],
    isReadOnly: false,
  });
  store.set(setSelectedWorkflowNodeIdAtom, "action-1");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(Provider, { store }, children);
  renderHook(() => useStepClipboardShortcuts(), { wrapper });

  const cut = () => {
    const event = new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  act(() => store.set(isCanvasLockedAtom, true));
  expect(cut()).toBe(false);
  expect(store.get(cutWorkflowStepIdsAtom).size).toBe(0);

  act(() => store.set(isCanvasLockedAtom, false));
  expect(cut()).toBe(true);
  expect(store.get(cutWorkflowStepIdsAtom)).toEqual(new Set(["action-1"]));
});

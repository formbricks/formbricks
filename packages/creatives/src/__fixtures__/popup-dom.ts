import { vi } from "vitest";
import { type TRenderPopupOptions, renderPopup } from "../popup-render";
import type { TPopupItemView, TPopupView } from "../types";
import { popupView, section } from "./popup";

/** Draws Pop-ups for the DOM tests and takes them off again (`removeDrawn`, after each test). */

const handles: { remove: () => void }[] = [];

export const draw = (view: TPopupView = popupView(), options: Partial<TRenderPopupOptions> = {}) => {
  const onClose = vi.fn<TRenderPopupOptions["onClose"]>();
  const onClick = vi.fn<TRenderPopupOptions["onClick"]>();
  const handle = renderPopup(view, { onClose, onClick, ...options });
  handles.push(handle);
  const shadow = handle.host.shadowRoot;
  if (!shadow) throw new Error("expected an open shadow root");
  const dialog = shadow.querySelector<HTMLElement>(".fb-creative-popup");
  if (!dialog) throw new Error("expected the dialog");
  return {
    ...handle,
    shadow,
    dialog,
    onClose,
    onClick,
    css: shadow.querySelector("style")?.textContent ?? "",
  };
};

/** The element focused, inside shadow roots too. */
export const focused = (): Element | null => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
};

export const press = (target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    composed: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
};

/** A survey mounted the way the shell mounts it: a light-DOM child of the host, in the survey slot. */
export const mountSurvey = (host: HTMLElement): { input: HTMLInputElement; next: HTMLButtonElement } => {
  const survey = document.createElement("div");
  survey.slot = "survey";
  const input = document.createElement("input");
  const next = document.createElement("button");
  next.type = "button";
  survey.append(input, next);
  host.append(survey);
  return { input, next };
};

export const withItems = (...items: TPopupItemView[]): TPopupView =>
  popupView({ sections: [section({ items })] });

export const removeDrawn = (): void => {
  handles.splice(0).forEach((handle) => handle.remove());
  document.body.replaceChildren();
};

import { afterEach, describe, expect, test } from "vitest";
import { POPUP_STYLE, popupView } from "./__fixtures__/popup";
import { draw, focused, mountSurvey, press, removeDrawn } from "./__fixtures__/popup-dom";

/**
 * How a Pop-up holds focus and listens for Esc. jsdom follows `.focus()` calls and dispatched keys but
 * moves no focus on Tab by itself, so only the wrap at the ends is proven here; the tab order in between
 * is checked in a browser.
 */

afterEach(removeDrawn);

describe("renderPopup: Esc", () => {
  test("Esc closes while focus is in it: in its shadow tree or in the slotted survey", () => {
    const { dialog, onClose, host } = draw();
    const { input } = mountSurvey(host);

    press(dialog, "Escape");
    input.focus();
    press(input, "Escape");

    expect(onClose.mock.calls).toEqual([["escape"], ["escape"]]);
  });

  test("Esc leaves a key another handler took, and a survey dropdown drawn outside the Pop-up", () => {
    const { dialog, onClose } = draw();
    dialog.addEventListener("keydown", (event) => event.preventDefault());
    press(dialog, "Escape");

    const dropdown = document.createElement("div");
    dropdown.id = "fbjs";
    const option = document.createElement("button");
    dropdown.append(option);
    document.body.append(dropdown);
    option.focus();
    press(option, "Escape");

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("renderPopup: focus", () => {
  const opener = (): HTMLButtonElement => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    return button;
  };

  test("moves into the dialog when it opens, and back to where it was when it is removed", () => {
    const before = opener();
    const { dialog, remove } = draw();

    expect(focused()).toBe(dialog);
    remove();
    expect(document.activeElement).toBe(before);
  });

  test("comes back from the slotted survey too", () => {
    const before = opener();
    const { host, remove } = draw();
    mountSurvey(host).input.focus();

    remove();

    expect(document.activeElement).toBe(before);
  });

  test("is not taken back from the page when the visitor moved on from a non-modal Pop-up", () => {
    opener();
    const { remove } = draw(popupView({ style: { ...POPUP_STYLE, overlay: null } }));
    const elsewhere = opener();

    remove();

    expect(document.activeElement).toBe(elsewhere);
  });

  test("behind a backdrop, Tab wraps from the last control, survey included, to the X", () => {
    const { shadow, host } = draw();
    const { next } = mountSurvey(host);
    next.focus();

    const event = press(next, "Tab");

    expect(event.defaultPrevented).toBe(true);
    expect(focused()).toBe(shadow.querySelector(".fb-creative-popup-dismiss"));
  });

  test("behind a backdrop, Shift+Tab wraps from the X, or the dialog itself, to the last control", () => {
    const { shadow, host, dialog } = draw();
    const { next } = mountSurvey(host);

    press(dialog, "Tab", { shiftKey: true });
    expect(focused()).toBe(next);

    shadow.querySelector<HTMLElement>(".fb-creative-popup-dismiss")?.focus();
    press(dialog, "Tab", { shiftKey: true });
    expect(focused()).toBe(next);
  });

  test("makes the box that scrolls a Tab stop while it overflows, so a keyboard can scroll it", () => {
    const { shadow, dialog } = draw();
    const box = dialog.lastElementChild as HTMLElement | null;
    if (!box) throw new Error("expected the box that scrolls");
    const dismiss = shadow.querySelector<HTMLElement>(".fb-creative-popup-dismiss");
    // jsdom lays nothing out: the heights are set by hand.
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 1200 });

    dismiss?.focus();
    expect(press(dismiss ?? dialog, "Tab").defaultPrevented).toBe(false);
    expect(box.tabIndex).toBe(0);
    // In the wrap too: Shift+Tab from the X lands on the last stop, the box.
    press(dismiss ?? dialog, "Tab", { shiftKey: true });
    expect(focused()).toBe(box);

    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 400 });
    press(dialog, "Tab");
    expect(box.tabIndex).toBe(-1);
  });

  test("behind a backdrop, Tab between the ends is left to the browser", () => {
    const { host } = draw();
    const { input } = mountSurvey(host);
    input.focus();

    expect(press(input, "Tab").defaultPrevented).toBe(false);
  });

  test("behind a backdrop, focus that lands on the page comes back to the dialog", () => {
    const { dialog } = draw();

    opener();

    expect(focused()).toBe(dialog);
  });

  test("without a backdrop, focus moves in but is not held", () => {
    const { dialog, shadow } = draw(popupView({ style: { ...POPUP_STYLE, overlay: null } }));
    expect(focused()).toBe(dialog);

    shadow.querySelector<HTMLElement>(".fb-creative-popup-dismiss")?.focus();
    expect(press(dialog, "Tab", { shiftKey: true }).defaultPrevented).toBe(false);
    const elsewhere = opener();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("an editor preview takes no focus and listens for nothing on the page", () => {
    const before = opener();
    const { onClose, remove } = draw(popupView(), { preview: true });

    press(before, "Escape");
    expect(document.activeElement).toBe(before);
    expect(onClose).not.toHaveBeenCalled();
    remove();
    expect(document.activeElement).toBe(before);
  });
});

import { afterEach, describe, expect, test, vi } from "vitest";
import { POPUP_STYLE, popupView, section } from "./__fixtures__/popup";
import { type TRenderPopupOptions, renderPopup } from "./popup-render";
import type { TPopupItemView, TPopupView } from "./types";

/**
 * The Pop-up's DOM contract: what a visitor's browser, a screen reader and the shell rely on. jsdom
 * follows `.focus()` calls and dispatched keys, but it lays nothing out and moves no focus on Tab by
 * itself, so tab order between the ends, the layout, the phone width, the fade and the photo's crop are
 * checked in a browser (noted in the pull request); the one browser journey is the Pop-up's e2e spec.
 */

const handles: { remove: () => void }[] = [];

const draw = (view: TPopupView = popupView(), options: Partial<TRenderPopupOptions> = {}) => {
  const onClose = vi.fn();
  const onClick = vi.fn();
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
const focused = (): Element | null => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
};

const press = (target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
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
const mountSurvey = (host: HTMLElement): { input: HTMLInputElement; next: HTMLButtonElement } => {
  const survey = document.createElement("div");
  survey.slot = "survey";
  const input = document.createElement("input");
  const next = document.createElement("button");
  next.type = "button";
  survey.append(input, next);
  host.append(survey);
  return { input, next };
};

const withItems = (...items: TPopupItemView[]): TPopupView => popupView({ sections: [section({ items })] });

afterEach(() => {
  handles.splice(0).forEach((handle) => handle.remove());
  document.body.replaceChildren();
});

describe("renderPopup", () => {
  test("draws into its own shadow root at the end of the page, from a full reset", () => {
    const { host, css } = draw();

    expect(host.isConnected).toBe(true);
    expect(document.body.lastElementChild).toBe(host);
    expect(host.dataset.formbricksCreative).toBe("popup-1");
    expect(css).toMatch(/^:host\s*\{\s*all:\s*initial;?\s*\}/);
  });

  test("draws every content item with its customer-facing class, in order", () => {
    const { shadow } = draw(
      withItems(
        { id: "1", type: "image", url: "https://app.test/a.png", width: "medium", alt: "A" },
        { id: "2", type: "headline", text: "Hello" },
        { id: "3", type: "text", runs: [{ text: "Body" }] },
        { id: "4", type: "survey" },
        { id: "5", type: "button", label: "Go" }
      )
    );
    const content = shadow.querySelector(
      ".fb-creative-popup .fb-creative-popup-section > .fb-creative-popup-content"
    );

    expect(Array.from(content?.children ?? []).map((child) => child.className || child.localName)).toEqual([
      "fb-creative-popup-image",
      "fb-creative-popup-headline",
      "fb-creative-popup-text",
      "slot",
      "fb-creative-popup-button",
    ]);
    expect(shadow.querySelector(".fb-creative-popup-dismiss")).not.toBeNull();
  });

  test("puts the survey slot at the Survey item's place, and shows what the shell assigns to it", () => {
    const { shadow, host } = draw();
    const { input } = mountSurvey(host);
    const slot = shadow.querySelector("slot");

    expect(slot?.name).toBe("survey");
    expect(slot?.closest(".fb-creative-popup-section")).toBe(
      shadow.querySelectorAll(".fb-creative-popup-section")[1]
    );
    expect(slot?.assignedElements()).toEqual([input.parentElement]);
  });

  test("draws a heading as a level-2 heading and an image with its text alternative, empty when decorative", () => {
    const { shadow } = draw(
      withItems(
        { id: "1", type: "image", url: "https://app.test/a.png", width: "full", alt: "" },
        { id: "2", type: "headline", text: "Hello" }
      )
    );

    expect(shadow.querySelector("h2")?.textContent).toBe("Hello");
    const image = shadow.querySelector<HTMLImageElement>(".fb-creative-popup-image");
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.dataset.width).toBe("full");
  });

  test("draws a Section photo as a decorative image behind the content, not as a CSS url()", () => {
    const { shadow, css } = draw();
    const header = shadow.querySelector(".fb-creative-popup-section");
    const photo = header?.firstElementChild;

    expect(photo?.localName).toBe("img");
    expect(photo?.getAttribute("src")).toBe("https://app.test/header.jpg");
    expect(photo?.getAttribute("alt")).toBe("");
    expect(photo?.nextElementSibling?.className).toBe("fb-creative-popup-content");
    expect(css).not.toContain("url(");
  });

  test("draws text runs with their formatting, never as markup, and opens web links in a new tab", () => {
    const { shadow } = draw(
      withItems({
        id: "1",
        type: "text",
        runs: [
          { text: "<b>Read</b> the " },
          { text: "terms", href: "https://example.com/terms", bold: true },
          { text: ", " },
          { text: "our page", href: "/privacy" },
          { text: " or " },
          { text: "mail us", href: "mailto:help@example.com" },
          { text: " and " },
          { text: "this", href: "javascript:alert(1)" },
        ],
      })
    );
    const text = shadow.querySelector(".fb-creative-popup-text");
    const links = Array.from(text?.querySelectorAll("a") ?? []);

    expect(text?.textContent).toBe("<b>Read</b> the terms, our page or mail us and this");
    expect(text?.querySelector("b")).toBeNull();
    expect(links.map((link) => [link.getAttribute("href"), link.target, link.rel])).toEqual([
      ["https://example.com/terms", "_blank", "noopener noreferrer"],
      ["/privacy", "_blank", "noopener noreferrer"],
      ["mailto:help@example.com", "", ""],
    ]);
  });

  test("reports a press on the Button to the caller, which decides what opens", () => {
    const { shadow, onClick } = draw(withItems({ id: "1", type: "button", label: "Sign up" }));
    const button = shadow.querySelector<HTMLButtonElement>(".fb-creative-popup-button");

    button?.click();

    expect(button?.type).toBe("button");
    expect(button?.textContent).toBe("Sign up");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("draws nothing for an item it doesn't know, nor for empty texts", () => {
    const { shadow } = draw(
      withItems(
        { id: "1", type: "video" } as unknown as TPopupItemView,
        { id: "2", type: "headline", text: " " },
        { id: "3", type: "text", runs: [{ text: "" }] },
        { id: "4", type: "button", label: "Go" }
      )
    );

    expect(shadow.querySelector(".fb-creative-popup-content")?.children).toHaveLength(1);
  });

  describe("CSP", () => {
    test("sets no style attribute anywhere and parses no markup", () => {
      const { shadow, host } = draw(
        popupView({
          sections: [
            section({
              background: { type: "color", color: { light: "#ffeeaa" } },
              contentBackground: { light: "#ffffff" },
            }),
            ...popupView().sections,
          ],
        })
      );

      expect(host.hasAttribute("style")).toBe(false);
      expect(shadow.querySelectorAll("[style]")).toHaveLength(0);
    });

    test("carries the page's nonce on its one style element", () => {
      const { shadow } = draw(popupView(), { nonce: "abc123" });

      expect(
        Array.from(shadow.querySelectorAll("style")).map((style) => style.getAttribute("nonce"))
      ).toEqual(["abc123"]);
    });

    test("writes only valid author colours into its stylesheet", () => {
      const { css } = draw(
        popupView({
          sections: [
            section({
              background: { type: "color", color: { light: "#abcdef", dark: "red}*{display:none" } },
            }),
            section({ contentBackground: { light: "#123}body{x:y" } }),
          ],
        })
      );

      expect(css).toContain("background:#abcdef");
      expect(css).not.toContain("display:none");
      expect(css).not.toContain("#123}");
    });
  });

  describe("dialog semantics", () => {
    test("is a dialog named by its first Headline", () => {
      const { dialog, shadow } = draw(
        withItems({ id: "1", type: "headline", text: "First" }, { id: "2", type: "headline", text: "Second" })
      );
      const name = shadow.getElementById(dialog.getAttribute("aria-labelledby") ?? "");

      expect(dialog.getAttribute("role")).toBe("dialog");
      expect(name?.textContent).toBe("First");
      expect(dialog.hasAttribute("aria-label")).toBe(false);
    });

    test("is named by its accessible name without a Headline", () => {
      const { dialog } = draw(withItems({ id: "1", type: "survey" }));

      expect(dialog.getAttribute("aria-label")).toBe("Sign up for reminders");
      expect(dialog.hasAttribute("aria-labelledby")).toBe(false);
    });

    test("names its X in the visitor's language, Close in English without one", () => {
      expect(
        draw(popupView({ closeLabel: "Cerrar" }))
          .shadow.querySelector(".fb-creative-popup-dismiss")
          ?.getAttribute("aria-label")
      ).toBe("Cerrar");
      expect(
        draw(popupView({ closeLabel: undefined }))
          .shadow.querySelector(".fb-creative-popup-dismiss")
          ?.getAttribute("aria-label")
      ).toBe("Close");
    });

    test("is modal over a backdrop", () => {
      const { dialog, shadow } = draw();

      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(shadow.querySelector(".fb-creative-backdrop")).not.toBeNull();
    });

    test("without a backdrop is not modal and lets the page take clicks around it", () => {
      const { dialog, shadow, css } = draw(popupView({ style: { ...POPUP_STYLE, overlay: null } }));

      expect(dialog.hasAttribute("aria-modal")).toBe(false);
      expect(shadow.querySelector(".fb-creative-backdrop")).toBeNull();
      expect(shadow.querySelector<HTMLElement>(".fb-creative-layer")?.dataset.modal).toBe("false");
      expect(css).toContain(".fb-creative-layer[data-modal=false]{pointer-events:none}");
    });
  });

  describe("closing", () => {
    test("the X closes and leaves taking it off to the caller", () => {
      const { shadow, onClose, host } = draw();

      shadow.querySelector<HTMLButtonElement>(".fb-creative-popup-dismiss")?.click();

      expect(onClose).toHaveBeenCalledWith("dismiss");
      expect(host.isConnected).toBe(true);
    });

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

    test("a click on the backdrop closes only with click-outside on", () => {
      const on = draw();
      on.shadow.querySelector<HTMLElement>(".fb-creative-backdrop")?.click();
      const off = draw(popupView({ closeOnClickOutside: false }));
      off.shadow.querySelector<HTMLElement>(".fb-creative-backdrop")?.click();
      on.dialog.click();

      expect(on.onClose.mock.calls).toEqual([["backdrop"]]);
      expect(off.onClose).not.toHaveBeenCalled();
    });

    test("remove takes it off the page and stops listening; calling it twice is safe", () => {
      const { remove, host, onClose } = draw();

      remove();
      remove();
      press(document.body, "Escape");

      expect(host.isConnected).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe("focus", () => {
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

  describe("look", () => {
    test("applies the computed width, frame and items, both appearances keyed on the dialog", () => {
      const { css, dialog } = draw(popupView(), { appearance: "dark" });

      expect(dialog.dataset.appearance).toBe("dark");
      expect(css).toContain("width:480px;max-width:100%;max-height:100%");
      expect(css).toContain(".fb-creative-popup{color:#0f172a;background:#fefefe;border:0}");
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark]{color:#f8fafc;background:#0b1120;border:1px solid #334155}"
      );
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-headline{color:#e2e8f0}"
      );
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-button{color:#042f2e;background:#14b8a6;border:0}"
      );
    });

    test("draws the Sections' colours, each in both appearances, the light one kept without a dark one", () => {
      const { css } = draw(
        popupView({
          sections: [
            section({ background: { type: "color", color: { light: "#ffeeaa", dark: "#332200" } } }),
            section({ contentBackground: { light: "#ffffff" } }),
          ],
        })
      );

      expect(css).toContain(".fb-creative-popup .fb-creative-popup-section:nth-child(1){background:#ffeeaa}");
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-section:nth-child(1){background:#332200}"
      );
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-section:nth-child(2)>.fb-creative-popup-content{background:#ffffff}"
      );
    });

    test("keeps the light text colours on a surface that looks the same in dark: a photo, a colour without a dark value", () => {
      const { shadow, css } = draw(
        popupView({
          sections: [
            section({ background: { type: "photo", url: "https://app.test/a.jpg" } }),
            section({ background: { type: "color", color: { light: "#ffffff" } } }),
            section({ background: { type: "color", color: { light: "#ffffff", dark: "#000000" } } }),
            section({
              background: { type: "photo", url: "https://app.test/a.jpg" },
              contentBackground: { light: "#ffffff", dark: "#111111" },
            }),
            section(),
          ],
        }),
        { appearance: "dark" }
      );
      const kept = Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-content")).map(
        (content) => content.dataset.appearance === "light"
      );

      expect(kept).toEqual([true, true, false, false, false]);
      expect(css).toContain(
        ".fb-creative-popup[data-appearance=dark] [data-appearance=light]>.fb-creative-popup-headline{color:#1e2a5a}"
      );
    });

    test("places content left, in the middle or right, and below 768 px gives left or right content the full width", () => {
      const { shadow, css } = draw();

      expect(
        Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-section")).map(
          (s) => s.dataset.position
        )
      ).toEqual(["left", "middle"]);
      expect(css).toContain(
        "[data-position=middle]>.fb-creative-popup-content{justify-self:stretch;align-items:center;text-align:center}"
      );
      expect(css).toMatch(
        /@media \(max-width: 767\.98px\)\{[^@]*\.fb-creative-popup-section:not\(\[data-position=middle\]\)>\.fb-creative-popup-content\{justify-self:stretch;width:auto\}/
      );
    });

    test("a preview can force the phone layout, with no media query", () => {
      const { css } = draw(popupView(), { device: "phone" });

      expect(css).not.toContain("@media (max-width");
      expect(css).toContain(".fb-creative-layer{padding:12px}");
      expect(css).toContain(".fb-creative-popup-button{font-size:17px;padding:13px 20px}");
    });

    test("fades in, except for visitors who ask for less motion, and never in a preview", () => {
      expect(draw().css).toMatch(
        /@media \(prefers-reduced-motion:reduce\)\{\.fb-creative-layer\{animation:none\}\}/
      );
      expect(draw(popupView(), { preview: true }).css).not.toContain("animation");
    });

    test("renders in the survey font unless Page font is on", () => {
      expect(draw().css).toContain("font-family:Inter,Helvetica,Arial,sans-serif");
      expect(draw(popupView({ style: { ...POPUP_STYLE, pageFont: true } })).css).toMatch(
        /^:host\{all:initial;font-family:inherit\}/
      );
    });

    test("applies its own CSS last, and keeps everything it sets from passing down to the survey", () => {
      const customCss = { light: "@layer fb-survey{.fb-creative-popup slot{color:red!important}}" };
      const { css } = draw(popupView({ style: { ...POPUP_STYLE, customCss } }));

      expect(css.endsWith(customCss.light)).toBe(true);
      // Declared before the custom CSS's layers, so its `!important` wins over theirs.
      expect(css.indexOf("@layer fb-creative-popup-slot{slot{all:initial!important")).toBeLessThan(
        css.indexOf("@layer fb-survey-dark,fb-survey;")
      );
    });
  });
});

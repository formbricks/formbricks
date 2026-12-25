import { afterEach, describe, expect, test, vi } from "vitest";
import { POPUP_STYLE, popupView, section } from "./__fixtures__/popup";
import { draw, mountSurvey, press, removeDrawn, withItems } from "./__fixtures__/popup-dom";
import { POPUP_CLASS_NAMES, getAnchoredTop } from "./popup-render";
import type { TPopupItemView, TPopupSectionView } from "./types";

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * The Pop-up's DOM contract: what a visitor's browser, a screen reader and the shell rely on. jsdom
 * follows `.focus()` calls and dispatched keys, but it lays nothing out and moves no focus on Tab by
 * itself, so tab order between the ends, the layout, the phone width, the fade and the photo's crop are
 * checked in a browser (noted in the pull request); the one browser journey is the Pop-up's e2e spec.
 */

afterEach(removeDrawn);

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

  test("every class the editor lists for Custom CSS is drawn", () => {
    const { shadow } = draw(
      withItems(
        { id: "1", type: "image", url: "https://app.test/a.png", width: "medium", alt: "A" },
        { id: "2", type: "headline", text: "Hello" },
        { id: "3", type: "text", runs: [{ text: "Body" }] },
        { id: "5", type: "button", label: "Go" }
      )
    );

    for (const className of POPUP_CLASS_NAMES) {
      expect(shadow.querySelector(`.${className}`), className).not.toBeNull();
    }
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

  test("takes off an image that fails to load, leaving no broken box or alt text; a photo leaves its Section", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({
            background: { type: "photo", url: "https://app.test/header.jpg" },
            items: [{ id: "1", type: "headline", text: "Hello" }],
          }),
          section({
            items: [
              { id: "2", type: "image", url: "https://app.test/gone.png", width: "full", alt: "A photo" },
              { id: "3", type: "headline", text: "Below" },
            ],
          }),
        ],
      })
    );
    const header = shadow.querySelector(".fb-creative-popup-section");

    for (const image of Array.from(shadow.querySelectorAll("img"))) image.dispatchEvent(new Event("error"));

    expect(shadow.querySelectorAll("img")).toHaveLength(0);
    expect(shadow.textContent).not.toContain("A photo");
    expect(header?.isConnected).toBe(true);
  });

  test("takes off content a failed image leaves empty, so its spacing goes too; content with more stays", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({
            items: [{ id: "1", type: "image", url: "https://app.test/a.png", width: "full", alt: "" }],
          }),
          section({
            items: [
              { id: "2", type: "image", url: "https://app.test/b.png", width: "full", alt: "" },
              { id: "3", type: "headline", text: "Still here" },
            ],
          }),
        ],
      })
    );
    const [onlyImage, withHeadline] = Array.from(shadow.querySelectorAll(".fb-creative-popup-section"));

    for (const image of Array.from(shadow.querySelectorAll("img"))) image.dispatchEvent(new Event("error"));

    // A Section left with nothing to show goes, so the next one is the first and keeps clear of the X.
    expect(onlyImage.isConnected).toBe(false);
    expect(withHeadline.querySelector(".fb-creative-popup-content")?.textContent).toBe("Still here");
    expect(withHeadline.matches(".fb-creative-popup-section:first-child")).toBe(true);
  });

  test("a failed image in the last Section leaves the corner inset to the Section before it", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({ items: [{ id: "1", type: "headline", text: "Hello" }] }),
          section({
            items: [{ id: "2", type: "image", url: "https://app.test/a.png", width: "full", alt: "" }],
          }),
        ],
      })
    );
    const [first] = Array.from(shadow.querySelectorAll(".fb-creative-popup-section"));

    shadow.querySelector("img")?.dispatchEvent(new Event("error"));

    expect(first.matches(".fb-creative-popup-section:last-child")).toBe(true);
  });

  test("keeps each Section's colours on it when a failed image takes a Section before it off", () => {
    const { shadow, css } = draw(
      popupView({
        sections: [
          section({
            background: { type: "color", color: { light: "#ffeeaa" } },
            items: [{ id: "1", type: "image", url: "https://app.test/a.png", width: "full", alt: "" }],
          }),
          section({
            background: { type: "color", color: { light: "#1e293b" } },
            items: [{ id: "2", type: "headline", text: "Hello" }],
          }),
        ],
      })
    );
    const colourSelector = (color: string): string =>
      new RegExp(`\\.fb-creative-popup (\\S+)\\{background:${color}\\}`).exec(css)?.[1] ?? "";

    shadow.querySelector("img")?.dispatchEvent(new Event("error"));
    const sections = shadow.querySelectorAll(".fb-creative-popup-section");

    expect(sections).toHaveLength(1);
    expect(sections[0].matches(colourSelector("#1e293b"))).toBe(true);
    expect(sections[0].matches(colourSelector("#ffeeaa"))).toBe(false);
  });

  test("a Section photo that fails keeps its Section, with its frame colour, though its content is gone", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({
            background: { type: "photo", url: "https://app.test/photo.jpg" },
            items: [{ id: "1", type: "image", url: "https://app.test/a.png", width: "full", alt: "" }],
          }),
        ],
      })
    );
    const photoSection = shadow.querySelector(".fb-creative-popup-section");

    expect(photoSection?.hasAttribute("data-photo-only")).toBe(false);
    shadow.querySelector(".fb-creative-popup-image")?.dispatchEvent(new Event("error"));
    expect(photoSection?.isConnected).toBe(true);
    // Its photo is all it shows now, so the photo sizes it.
    expect(photoSection?.hasAttribute("data-photo-only")).toBe(true);
    shadow.querySelector("img")?.dispatchEvent(new Event("error"));
    // Nothing left to show at all: the Section goes, never the box that scrolls.
    expect(photoSection?.isConnected).toBe(false);
    expect(shadow.querySelector(".fb-creative-popup")?.lastElementChild?.localName).toBe("div");
  });

  test("marks a Section that shows only its photo, so the photo sizes it", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({ background: { type: "photo", url: "https://app.test/a.jpg" }, items: [] }),
          section({
            background: { type: "photo", url: "https://app.test/b.jpg" },
            items: [{ id: "1", type: "headline", text: "Hello" }],
          }),
        ],
      })
    );

    expect(
      Array.from(shadow.querySelectorAll(".fb-creative-popup-section")).map((s) =>
        s.hasAttribute("data-photo-only")
      )
    ).toEqual([true, false]);
  });

  test("a photo-only Section whose photo fails goes, leaving no empty band", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({ background: { type: "photo", url: "https://app.test/gone.jpg" }, items: [] }),
          section({ items: [{ id: "1", type: "headline", text: "Hello" }] }),
        ],
      })
    );

    shadow.querySelector("img")?.dispatchEvent(new Event("error"));

    const sections = shadow.querySelectorAll(".fb-creative-popup-section");
    expect(sections).toHaveLength(1);
    expect(sections[0].textContent).toBe("Hello");
  });

  test("marks Sections without a background, so two in a row share the space between them", () => {
    const { shadow, css } = draw(
      popupView({
        sections: [section({ background: { type: "none" } }), section({ background: { type: "none" } })],
      })
    );

    const sections = Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-section"));
    expect(sections.map(({ dataset }) => dataset.plain)).toEqual(["", ""]);
    expect(css).toContain("[data-plain]+[data-plain]>.fb-creative-popup-content{margin-top:0}");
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

  test("refuses a Pop-up with an item or a Section background it doesn't know, and adds nothing to the page", () => {
    // A drawing file older than the shell (ADR 0110): the shell catches the throw and skips the Pop-up.
    const bodyBefore = document.body.childElementCount;

    expect(() =>
      draw(
        withItems({ id: "1", type: "video" } as unknown as TPopupItemView, {
          id: "2",
          type: "button",
          label: "Go",
        })
      )
    ).toThrow('Unknown Pop-up item "video"');
    expect(() =>
      draw(
        popupView({
          sections: [
            section({ background: { type: "gradient" } as unknown as TPopupSectionView["background"] }),
          ],
        })
      )
    ).toThrow('Unknown Pop-up Section background "gradient"');
    expect(document.body.childElementCount).toBe(bodyBefore);
  });

  test("draws nothing for empty texts", () => {
    const { shadow } = draw(
      withItems(
        { id: "2", type: "headline", text: " " },
        { id: "3", type: "text", runs: [{ text: "" }] },
        { id: "4", type: "button", label: "Go" }
      )
    );

    expect(shadow.querySelector(".fb-creative-popup-content")?.children).toHaveLength(1);
  });

  describe("CSP", () => {
    test("sets no style attribute anywhere", () => {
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

    test("names the box that scrolls as the dialog only while it overflows, so the name isn't read twice", async () => {
      const named = draw(withItems({ id: "1", type: "headline", text: "First" }));
      const box = named.dialog.lastElementChild as HTMLElement;
      expect(box.hasAttribute("role")).toBe(false);
      expect(box.hasAttribute("aria-labelledby")).toBe(false);

      // jsdom lays nothing out: the heights are set by hand, then a scroll marks it again.
      Object.defineProperty(box, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(box, "scrollHeight", { configurable: true, value: 1200 });
      box.dispatchEvent(new Event("scroll"));
      // Marked on the next frame, once per frame however often it scrolls.
      await nextFrame();
      expect(box.getAttribute("role")).toBe("group");
      expect(box.getAttribute("aria-labelledby")).toBe(named.dialog.getAttribute("aria-labelledby"));
      expect(box.hasAttribute("data-more")).toBe(true);
      // The cue at the bottom edge takes the colour of the Section there, so it shows on a dark one too.
      expect(box.style.getPropertyValue("--fb-more")).not.toBe("");

      const unnamed = draw(withItems({ id: "1", type: "survey" }));
      const unnamedBox = unnamed.dialog.lastElementChild as HTMLElement;
      Object.defineProperty(unnamedBox, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(unnamedBox, "scrollHeight", { configurable: true, value: 1200 });
      unnamedBox.dispatchEvent(new Event("scroll"));
      await nextFrame();
      expect(unnamedBox.getAttribute("aria-label")).toBe("Sign up for reminders");

      // Scrolled to the end: no more below, still a named stop.
      Object.defineProperty(unnamedBox, "scrollTop", { configurable: true, value: 800 });
      unnamedBox.dispatchEvent(new Event("scroll"));
      await nextFrame();
      expect(unnamedBox.hasAttribute("data-more")).toBe(false);
      expect(unnamedBox.style.getPropertyValue("--fb-more")).toBe("");
      expect(unnamedBox.getAttribute("role")).toBe("group");
    });

    test("redraws its own texts, name and language in place for a view in another language", () => {
      const view = popupView({
        language: "en-US",
        closeLabel: "Close",
        sections: [
          section({
            items: [
              { id: "1", type: "headline", text: "Hello" },
              { id: "2", type: "survey" },
            ],
          }),
        ],
      });
      const { host, dialog, shadow, update } = draw(view);
      const { input } = mountSurvey(host);

      update?.({
        ...view,
        language: "de-DE",
        closeLabel: "Schließen",
        sections: [
          section({
            items: [
              { id: "1", type: "headline", text: "Hallo" },
              { id: "2", type: "survey" },
            ],
          }),
        ],
      });

      expect(dialog.lang).toBe("de-DE");
      expect(shadow.querySelector(".fb-creative-popup-headline")?.textContent).toBe("Hallo");
      expect(shadow.querySelector(".fb-creative-popup-dismiss")?.getAttribute("aria-label")).toBe(
        "Schließen"
      );
      expect(dialog.getAttribute("aria-labelledby")).toBe("fb-creative-popup-name");
      // The survey stays mounted, in the new slot.
      expect(input.isConnected).toBe(true);
      expect(shadow.querySelector("slot")?.assignedElements()).toEqual([input.parentElement]);
    });

    test("carries the language of its texts and takes its direction from them, not from the page", () => {
      document.documentElement.dir = "rtl";
      try {
        const { dialog } = draw(popupView({ language: "en-US" }));
        expect(dialog.lang).toBe("en-US");
        expect(dialog.dir).toBe("auto");
        // A view from an earlier shell has no language: no `lang`, the direction still its own.
        const older = draw(popupView({ language: undefined })).dialog;
        expect(older.hasAttribute("lang")).toBe(false);
        expect(older.dir).toBe("auto");
      } finally {
        document.documentElement.removeAttribute("dir");
      }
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
});

describe("keeping its place", () => {
  /** jsdom has no ResizeObserver: this one hands back its callback, so a test can say "a size changed". */
  const watchSizes = () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    return () => {
      for (const callback of callbacks) callback();
    };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("stays centred while its photo and survey load, and keeps its top once the visitor uses it", () => {
    const sizesChanged = watchSizes();
    const { shadow, dialog } = draw();
    const layer = shadow.querySelector<HTMLElement>(".fb-creative-layer");

    // A late photo or the survey's first card: nobody is using the Pop-up yet, so it re-centres.
    sizesChanged();
    expect(layer?.dataset.anchored).toBeUndefined();
    expect(dialog.style.marginTop).toBe("");

    // From the first press or key on, a new survey card keeps the dialog's top where it is.
    dialog.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    sizesChanged();
    expect(layer?.dataset.anchored).toBe("");
  });
});

describe("getAnchoredTop", () => {
  test("keeps the dialog's top, moves it up only as far as it must to fit, and never above the margin", () => {
    // A shorter card: the top stays where the taller one put it, rather than re-centring.
    expect(getAnchoredTop(167, 24, 400)).toBe(167);
    // A taller card: moved up until its bottom is in view.
    expect(getAnchoredTop(167, 24, 66)).toBe(66);
    // Taller than the room left: it sits at the margin, and scrolls inside.
    expect(getAnchoredTop(167, 24, -80)).toBe(24);
  });
});

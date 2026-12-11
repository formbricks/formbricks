/**
 * @vitest-environment jsdom
 */
import { $toggleLink, LinkNode } from "@lexical/link";
import {
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $setSelection,
  type LexicalEditor,
  ParagraphNode,
  TextNode,
  createEditor,
} from "lexical";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ButtonLinkNode } from "../components/button-link-node";
import { $setSelectedLinksShownAsButton } from "./button-link";
import { registerLinkClick } from "./link-click";
import { $generateRootNodesFromHtml } from "./root-nodes";

/** An editor on a contenteditable in the page, as the app mounts it, so it gets the browser's clicks. */
const mountEditor = (html: string): { editor: LexicalEditor; root: HTMLElement } => {
  const editor = createEditor({
    namespace: "test",
    nodes: [ParagraphNode, TextNode, LinkNode, ButtonLinkNode],
    onError: (error) => {
      throw error;
    },
  });
  const root = document.createElement("div");
  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  editor.update(() => $getRoot().append(...$generateRootNodesFromHtml(editor, html)), { discrete: true });
  return { editor, root };
};

const click = (element: Element, init: MouseEventInit = {}, type: "click" | "auxclick" = "click") => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1, ...init });
  element.dispatchEvent(event);
  return event;
};

/** The selected text once the click's update is committed (Lexical commits it in a microtask). */
const selectedText = async (editor: LexicalEditor) => {
  await Promise.resolve();
  return editor.getEditorState().read(() => $getSelection()?.getTextContent() ?? null);
};

const anchorIn = (root: HTMLElement) => root.querySelector("a") as HTMLAnchorElement;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("registerLinkClick", () => {
  test("a click on a link selects all of it and opens its popover, and does not follow it", async () => {
    const { editor, root } = mountEditor(
      '<p>Read <a href="https://example.com">the <b>full</b> report</a> today</p>'
    );
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });
    const boldWord = [...anchorIn(root).querySelectorAll("*")].find((el) => el.textContent === "full");

    const event = click(boldWord as Element);

    expect(event.defaultPrevented).toBe(true);
    expect(await selectedText(editor)).toBe("the full report");
    expect(onLinkClick).toHaveBeenCalledTimes(1);
  });

  test("the popover opens only once the selection is in the page, so the editor cannot take its focus back", async () => {
    const { editor, root } = mountEditor('<p>Hi <a data-button href="https://example.com">Start</a></p>');
    // Putting the selection in the page focuses the editor in Chrome: a popover opened before would close.
    const pageSelectionWhenOpened: string[] = [];
    const onLinkClick = vi.fn(() => pageSelectionWhenOpened.push(String(document.getSelection())));
    registerLinkClick(editor, { onLinkClick });

    expect(click(anchorIn(root)).defaultPrevented).toBe(true);
    expect(onLinkClick).not.toHaveBeenCalled();

    expect(await selectedText(editor)).toBe("Start");
    expect(pageSelectionWhenOpened).toEqual(["Start"]);
  });

  test("opens again on a click inside the link still selected from the last time", async () => {
    // After the popover saves, the link stays selected; Chrome keeps that range through the next click.
    const { editor, root } = mountEditor('<p>Hi <a href="https://example.com">Start</a></p>');
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });
    click(anchorIn(root));
    expect(await selectedText(editor)).toBe("Start");

    anchorIn(root).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 10 }));
    click(anchorIn(root), { clientX: 11, clientY: 10 });

    expect(await selectedText(editor)).toBe("Start");
    expect(onLinkClick).toHaveBeenCalledTimes(2);
  });

  test("what the popover then saves edits that link: its target, and button or link", () => {
    const { editor, root } = mountEditor('<p>Hi <a href="https://old.example.com">Start</a> now</p>');
    registerLinkClick(editor, { onLinkClick: vi.fn() });
    click(anchorIn(root));

    // What the popover's Save runs on the selection (TOGGLE_LINK_COMMAND, then the button switch).
    editor.update(
      () => {
        $toggleLink("https://new.example.com", { target: "_blank", rel: "noopener noreferrer", title: null });
        $setSelectedLinksShownAsButton(true);
      },
      { discrete: true }
    );
    const links = () => [...root.querySelectorAll("a")];
    expect(links()).toHaveLength(1);
    expect(links()[0].getAttribute("href")).toBe("https://new.example.com");
    expect(links()[0].hasAttribute("data-button")).toBe(true);
    expect(links()[0].textContent).toBe("Start");

    click(anchorIn(root));
    editor.update(() => $setSelectedLinksShownAsButton(false), { discrete: true });
    expect(links()).toHaveLength(1);
    expect(links()[0].hasAttribute("data-button")).toBe(false);
    expect(root.textContent).toBe("Hi Start now");
  });

  test("a click on plain text keeps the browser's caret and opens nothing", () => {
    const { editor, root } = mountEditor('<p>Read <a href="https://example.com">this</a> today</p>');
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });

    const event = click(root.querySelector("p > span") as Element);

    expect(event.defaultPrevented).toBe(false);
    expect(onLinkClick).not.toHaveBeenCalled();
  });

  test("a click that ends a drag across text opens nothing, so the selection stays for formatting", async () => {
    const { editor, root } = mountEditor('<p>Read <a href="https://example.com">this</a> today</p>');
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });
    // The browser selected "Read" as the pointer moved, then sends the click where it was released.
    editor.update(
      () => {
        const [read] = $getRoot().getAllTextNodes();
        const selection = $createRangeSelection();
        selection.anchor.set(read.getKey(), 0, "text");
        selection.focus.set(read.getKey(), 4, "text");
        $setSelection(selection);
      },
      { discrete: true }
    );
    root
      .querySelector("p > span")
      ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 2, clientY: 10 }));

    expect(click(anchorIn(root), { clientX: 60, clientY: 10 }).defaultPrevented).toBe(true);
    expect(onLinkClick).not.toHaveBeenCalled();
    expect(await selectedText(editor)).toBe("Read");
  });

  test.each([
    ["Shift", { shiftKey: true }],
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
  ])("a %s-click on a link opens nothing and does not follow it", (_key, init) => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });

    expect(click(anchorIn(root), init).defaultPrevented).toBe(true);
    expect(onLinkClick).not.toHaveBeenCalled();
  });

  test("a middle click on a link does not open it in a new tab", () => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    registerLinkClick(editor, { onLinkClick: vi.fn() });

    expect(click(anchorIn(root), { button: 1 }, "auxclick").defaultPrevented).toBe(true);
  });

  test("a read-only editor follows no link and opens nothing", () => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    editor.setEditable(false);
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });

    expect(click(anchorIn(root)).defaultPrevented).toBe(true);
    expect(onLinkClick).not.toHaveBeenCalled();
  });

  test("an editor that offers no link editing follows no link and leaves the caret where it is", async () => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    registerLinkClick(editor, {});

    expect(click(anchorIn(root)).defaultPrevented).toBe(true);
    expect(await selectedText(editor)).toBeNull();
  });

  test("a click on a recall chip in a link is the chip's: the link's popover stays shut", () => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    const chip = document.createElement("span");
    chip.className = "recall-node";
    anchorIn(root).append(chip);
    const onLinkClick = vi.fn();
    registerLinkClick(editor, { onLinkClick });

    click(chip);

    expect(onLinkClick).not.toHaveBeenCalled();
  });

  test("stops handling clicks once unregistered", () => {
    const { editor, root } = mountEditor('<p><a href="https://example.com">this</a></p>');
    const onLinkClick = vi.fn();
    const unregister = registerLinkClick(editor, { onLinkClick });
    unregister();

    expect(click(anchorIn(root)).defaultPrevented).toBe(false);
    expect(click(anchorIn(root), { button: 1 }, "auxclick").defaultPrevented).toBe(false);
    expect(onLinkClick).not.toHaveBeenCalled();
  });
});

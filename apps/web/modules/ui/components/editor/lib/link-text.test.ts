/**
 * @vitest-environment jsdom
 */
import { $generateHtmlFromNodes } from "@lexical/html";
import { $toggleLink, LinkNode } from "@lexical/link";
import {
  $createRangeSelection,
  $getRoot,
  $setSelection,
  type LexicalEditor,
  ParagraphNode,
  TextNode,
  createEditor,
} from "lexical";
import { describe, expect, test } from "vitest";
import { ButtonLinkNode } from "../components/button-link-node";
import { $createRecallNode, RecallNode } from "../components/recall-node";
import { $setSelectedLinksShownAsButton } from "./button-link";
import { toEditorOutputHtml } from "./exported-html";
import { $canEditSelectedLinkText, $getSelectedLinkText, $setSelectedLinkText } from "./link-text";
import { $generateRootNodesFromHtml } from "./root-nodes";

const createEditorWith = (html: string): LexicalEditor => {
  const editor = createEditor({
    namespace: "test",
    nodes: [ParagraphNode, TextNode, LinkNode, ButtonLinkNode, RecallNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(() => $getRoot().append(...$generateRootNodesFromHtml(editor, html)), { discrete: true });
  return editor;
};

const html = (editor: LexicalEditor) =>
  toEditorOutputHtml(editor.getEditorState().read(() => $generateHtmlFromNodes(editor)));

/** The links of the saved markup: target, whether a button, label, and the label's markup. */
const savedLinks = (editor: LexicalEditor) =>
  [...new DOMParser().parseFromString(html(editor), "text/html").querySelectorAll("a")].map((a) => ({
    href: a.getAttribute("href"),
    isButton: a.hasAttribute("data-button"),
    text: a.textContent,
    bold: a.querySelector("b, strong") !== null,
  }));

/** Selects `from`..`to` of the root's text nodes, by index and offset. */
const select = (editor: LexicalEditor, [fromNode, fromOffset]: number[], [toNode, toOffset]: number[]) =>
  editor.update(
    () => {
      const texts = $getRoot().getAllTextNodes();
      const selection = $createRangeSelection();
      selection.anchor.set(texts[fromNode].getKey(), fromOffset, "text");
      selection.focus.set(texts[toNode].getKey(), toOffset, "text");
      $setSelection(selection);
    },
    { discrete: true }
  );

const linkText = (editor: LexicalEditor) => editor.getEditorState().read($getSelectedLinkText);

describe("$getSelectedLinkText: what the popover's Text field opens on", () => {
  test("the whole label of the link the caret is in", () => {
    const editor = createEditorWith('<p>Hi <a href="https://a.example.com">Start <b>now</b></a> there</p>');
    select(editor, [1, 2], [1, 2]);

    expect(linkText(editor)).toBe("Start now");
  });

  test("the whole label of a button the click selected", () => {
    const editor = createEditorWith('<p>Hi <a data-button href="https://a.example.com">Start</a></p>');
    select(editor, [1, 0], [1, 5]);

    expect(linkText(editor)).toBe("Start");
  });

  test("the selected text, for a new link made from a selection", () => {
    const editor = createEditorWith("<p>Read the guide today</p>");
    select(editor, [0, 9], [0, 14]);

    expect(linkText(editor)).toBe("guide");
  });

  test("nothing when nothing is selected outside a link", () => {
    const editor = createEditorWith("<p>Read the guide</p>");
    select(editor, [0, 4], [0, 4]);

    expect(linkText(editor)).toBe("");
  });
});

describe("$setSelectedLinkText: the popover saves the Text field", () => {
  test("replaces a link's label, keeping its target, kind and the text around it", () => {
    const editor = createEditorWith('<p>Hi <a data-button href="https://a.example.com">Start</a> there</p>');
    select(editor, [1, 0], [1, 5]);

    editor.update(() => $setSelectedLinkText("Take the survey"), { discrete: true });

    expect(savedLinks(editor)).toEqual([
      { href: "https://a.example.com", isButton: true, text: "Take the survey", bold: false },
    ]);
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe("Hi Take the survey there");
  });

  test("keeps the label's formatting from its first text", () => {
    const editor = createEditorWith('<p><a href="https://a.example.com"><b>Start</b> now</a></p>');
    select(editor, [0, 1], [0, 1]);

    editor.update(() => $setSelectedLinkText("Begin"), { discrete: true });

    expect(savedLinks(editor)).toEqual([
      { href: "https://a.example.com", isButton: false, text: "Begin", bold: true },
    ]);
  });

  test("after it, the target and the button switch still apply to the same link", () => {
    const editor = createEditorWith('<p>Hi <a href="https://old.example.com">Start</a></p>');
    select(editor, [1, 0], [1, 5]);

    editor.update(
      () => {
        $toggleLink("https://new.example.com");
        $setSelectedLinkText("Go now");
        $setSelectedLinksShownAsButton(true);
      },
      { discrete: true }
    );

    expect(savedLinks(editor)).toEqual([
      { href: "https://new.example.com", isButton: true, text: "Go now", bold: false },
    ]);
  });

  test("a new link from a selection takes the edited text", () => {
    const editor = createEditorWith("<p>Read the guide today</p>");
    select(editor, [0, 9], [0, 14]);

    editor.update(
      () => {
        $toggleLink("https://a.example.com");
        $setSelectedLinkText("handbook");
      },
      { discrete: true }
    );

    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe("Read the handbook today");
    expect(savedLinks(editor)).toEqual([
      { href: "https://a.example.com", isButton: false, text: "handbook", bold: false },
    ]);
  });

  test("leaves a selection across several links alone", () => {
    const editor = createEditorWith(
      '<p><a href="https://a.example.com">One</a> and <a href="https://b.example.com">Two</a></p>'
    );
    select(editor, [0, 0], [2, 3]);

    editor.update(() => $setSelectedLinkText("Both"), { discrete: true });

    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe("One and Two");
  });
});

describe("a link whose text holds an @ recall chip (a Variable)", () => {
  const CHIP = {
    recallItem: { id: "customer.name", label: "customer.name", type: "variable" },
    fallbackValue: "",
  };

  /** "Hi <a>Welcome, [chip]</a>" with the caret in the link's text, as a click or the toolbar leaves it. */
  const editorWithChipInLink = () => {
    const editor = createEditorWith('<p>Hi <a data-button href="https://a.example.com">Welcome, </a></p>');
    editor.update(
      () => {
        const link = $getRoot().getAllTextNodes()[1].getParentOrThrow();
        link.append($createRecallNode(CHIP as never));
      },
      { discrete: true }
    );
    select(editor, [1, 0], [1, 3]);
    return editor;
  };

  test("is not offered for text editing, so its chip can't be lost", () => {
    const editor = editorWithChipInLink();

    expect(editor.getEditorState().read($canEditSelectedLinkText)).toBe(false);
  });

  test("keeps its chip and text if a text is saved anyway", () => {
    const editor = editorWithChipInLink();
    const before = editor.getEditorState().read(() => $getRoot().getTextContent());

    editor.update(() => $setSelectedLinkText("Welcome"), { discrete: true });

    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe(before);
    expect(before).toContain("#recall:customer.name/fallback:#");
  });

  test("a new link made from a selection holding a chip is not offered either", () => {
    const editor = createEditorWith("<p>Dear </p>");
    editor.update(
      () => {
        const paragraph = $getRoot().getFirstChildOrThrow<ParagraphNode>();
        paragraph.append($createRecallNode(CHIP as never));
        paragraph.select(0, paragraph.getChildrenSize());
      },
      { discrete: true }
    );

    expect(editor.getEditorState().read($canEditSelectedLinkText)).toBe(false);
  });

  test("a selection across several links is not offered: one Text can't label them all", () => {
    const editor = createEditorWith(
      '<p><a href="https://a.example.com">One</a> and <a href="https://b.example.com">Two</a></p>'
    );
    select(editor, [0, 0], [2, 3]);

    expect(editor.getEditorState().read($canEditSelectedLinkText)).toBe(false);
  });

  test("a selection across paragraphs is not offered: it becomes a link in each", () => {
    const editor = createEditorWith("<p>Read the guide</p><p>and the handbook</p>");
    select(editor, [0, 5], [1, 3]);

    expect(editor.getEditorState().read($canEditSelectedLinkText)).toBe(false);
  });

  test("a selection reaching into a link from outside it is not offered: it becomes two links", () => {
    const editor = createEditorWith('<p>Hi <a href="https://a.example.com">Start</a> there</p>');
    select(editor, [0, 0], [1, 3]);

    expect(editor.getEditorState().read($canEditSelectedLinkText)).toBe(false);
  });

  test("plain links and plain selections are offered", () => {
    const link = createEditorWith('<p><a href="https://a.example.com">Start</a></p>');
    select(link, [0, 1], [0, 1]);
    const plain = createEditorWith("<p>Read the guide</p>");
    select(plain, [0, 0], [0, 4]);

    expect(link.getEditorState().read($canEditSelectedLinkText)).toBe(true);
    expect(plain.getEditorState().read($canEditSelectedLinkText)).toBe(true);
  });
});

/**
 * @vitest-environment jsdom
 */
import { $generateHtmlFromNodes } from "@lexical/html";
import { LinkNode } from "@lexical/link";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $setSelection,
  type LexicalEditor,
  ParagraphNode,
  TextNode,
  createEditor,
} from "lexical";
import { describe, expect, test } from "vitest";
import { ButtonLinkNode } from "../components/button-link-node";
import { $isSelectionInButtonLink, $setSelectedLinksShownAsButton } from "./button-link";
import { toEditorOutputHtml } from "./exported-html";
import { $insertLinkAtCursor } from "./insert-link";
import { $generateRootNodesFromHtml } from "./root-nodes";

// A workflow email's Create invite link as a target (ADR 0082): a button takes what a link takes.
const INVITE_TARGET = "#recall:steps.invite.surveyInviteLink/fallback:#";

const createEditorWith = (html: string): LexicalEditor => {
  const editor = createEditor({
    namespace: "test",
    nodes: [ParagraphNode, TextNode, LinkNode, ButtonLinkNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(() => $getRoot().append(...$generateRootNodesFromHtml(editor, html)), { discrete: true });
  return editor;
};

const html = (editor: LexicalEditor) =>
  toEditorOutputHtml(editor.getEditorState().read(() => $generateHtmlFromNodes(editor)));

/** Puts the cursor inside the first link's text, as clicking the link does before the popover opens. */
const selectInFirstLink = (editor: LexicalEditor) =>
  editor.update(
    () => {
      const link = $getRoot()
        .getAllTextNodes()
        .find((node) => node.getParent() instanceof LinkNode);
      link?.select(1, 1);
    },
    { discrete: true }
  );

const showAsButton = (editor: LexicalEditor, asButton: boolean) =>
  editor.update(() => $setSelectedLinksShownAsButton(asButton), { discrete: true });

describe("a link shown as a button", () => {
  test("a stored button loads as a button and saves back with its marker, text and target", () => {
    const editor = createEditorWith(`<p>Hi <a data-button href="${INVITE_TARGET}">Start the survey</a></p>`);

    const saved = html(editor);
    expect(saved).toMatch(/<a [^>]*data-button[^>]*>.*Start the survey.*<\/a>/);
    expect(saved).toContain(`href="${INVITE_TARGET}"`);
  });

  test("a plain link saves without the marker", () => {
    const editor = createEditorWith('<p><a href="https://a.example.com">Read more</a></p>');

    expect(html(editor)).not.toContain("data-button");
  });

  test("the switch turns the selected link into a button and back, keeping its text and target", () => {
    const editor = createEditorWith('<p>Hi <a href="https://a.example.com">Start</a> there</p>');
    selectInFirstLink(editor);

    showAsButton(editor, true);
    expect(html(editor)).toMatch(/<a [^>]*data-button[^>]*>.*Start.*<\/a>/);
    expect(editor.getEditorState().read($isSelectionInButtonLink)).toBe(true);

    showAsButton(editor, false);
    expect(html(editor)).not.toContain("data-button");
    expect(html(editor)).toContain('href="https://a.example.com"');
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe("Hi Start there");
    expect(editor.getEditorState().read($isSelectionInButtonLink)).toBe(false);
  });

  test("a new link typed in the popover can go in as a button", () => {
    const editor = createEditorWith("<p>Hello</p>");
    editor.update(
      () => {
        $setSelection(null);
        $insertLinkAtCursor("Start the survey", INVITE_TARGET, {}, { asButton: true });
      },
      { discrete: true }
    );

    expect(html(editor)).toMatch(/<a [^>]*data-button[^>]*>.*Start the survey.*<\/a>/);
  });

  test("text outside a link is left alone", () => {
    const editor = createEditorWith("<p>Hello</p>");
    editor.update(
      () => {
        const paragraph = $createParagraphNode().append($createTextNode("plain"));
        $getRoot().append(paragraph);
        paragraph.selectEnd();
      },
      { discrete: true }
    );

    showAsButton(editor, true);
    expect(html(editor)).not.toContain("<a");
  });
});

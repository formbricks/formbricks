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
import { toEditorOutputHtml } from "./exported-html";
import { $insertLinkAtCursor } from "./insert-link";
import { $generateRootNodesFromHtml } from "./root-nodes";

// A workflow email's Create invite link as a link's target (ADR 0082): a Variable, not a web address.
const INVITE_TARGET = "#recall:steps.invite.surveyInviteLink/fallback:#";

const createEditorWith = (seed: (editor: LexicalEditor) => void): LexicalEditor => {
  const editor = createEditor({
    namespace: "test",
    nodes: [ParagraphNode, TextNode, LinkNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(() => seed(editor), { discrete: true });
  return editor;
};

const createSeededEditor = (paragraphs: string[]): LexicalEditor =>
  createEditorWith(() => {
    for (const text of paragraphs) {
      const paragraph = $createParagraphNode();
      if (text) paragraph.append($createTextNode(text));
      $getRoot().append(paragraph);
    }
  });

const insert = (editor: LexicalEditor, select: () => void) =>
  editor.update(
    () => {
      select();
      $insertLinkAtCursor("Start the survey", INVITE_TARGET, { title: "Create invite · Link" });
    },
    { discrete: true }
  );

const html = (editor: LexicalEditor) =>
  toEditorOutputHtml(editor.getEditorState().read(() => $generateHtmlFromNodes(editor)));

describe("$insertLinkAtCursor", () => {
  test("inserts a link with the typed text at the cursor, and the body keeps its Variable target", () => {
    const editor = createSeededEditor(["Answer here:  thanks"]);
    insert(editor, () => {
      const text = $getRoot().getFirstDescendant() as TextNode;
      text.select(13, 13);
    });
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe(
      "Answer here: Start the survey thanks"
    );
    expect(html(editor)).toContain(`href="${INVITE_TARGET}"`);
    expect(html(editor)).toMatch(/<a [^>]*>.*Start the survey.*<\/a>/);
  });

  test("without a cursor, puts the link on a new line at the end, reusing an empty last line", () => {
    const editor = createSeededEditor(["Hi there"]);
    insert(editor, () => $setSelection(null));
    expect(editor.getEditorState().read(() => $getRoot().getChildrenSize())).toBe(2);

    const withEmptyLine = createSeededEditor(["Hi there", ""]);
    insert(withEmptyLine, () => $setSelection(null));
    expect(withEmptyLine.getEditorState().read(() => $getRoot().getChildrenSize())).toBe(2);
  });

  test("a stored body with a Variable target loads and saves back with the same target", () => {
    const stored = `<p>Hello <a href="${INVITE_TARGET}">Start the survey</a></p>`;
    const editor = createEditorWith((current) => {
      $getRoot().append(...$generateRootNodesFromHtml(current, stored));
    });
    expect(html(editor)).toContain(`href="${INVITE_TARGET}"`);
  });
});

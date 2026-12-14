// @vitest-environment jsdom
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { $getRoot, createEditor } from "lexical";
import { describe, expect, test } from "vitest";
import { $generateRootNodesFromHtml } from "./root-nodes";
import { getVisibleTextLength } from "./visible-text-length";

const editorStateFor = (html: string) => {
  const editor = createEditor({
    nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode],
    onError: (error) => {
      throw error;
    },
  });
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      root.append(...$generateRootNodesFromHtml(editor, html));
    },
    { discrete: true }
  );
  return editor.getEditorState();
};

describe("getVisibleTextLength", () => {
  test("counts the characters a reader sees", () => {
    expect(getVisibleTextLength(editorStateFor("<p>Hello</p>"))).toBe(5);
  });

  test("an empty editor counts zero", () => {
    expect(getVisibleTextLength(editorStateFor(""))).toBe(0);
  });

  test("formatting does not count", () => {
    expect(getVisibleTextLength(editorStateFor("<p><b>Bold</b> and <i>italic</i></p>"))).toBe(15);
  });

  test("a link counts its text, not its address", () => {
    expect(
      getVisibleTextLength(
        editorStateFor('<p>Read <a href="https://example.com/a/long/path">our terms</a></p>')
      )
    ).toBe(14);
  });

  test("line and paragraph breaks do not count", () => {
    expect(getVisibleTextLength(editorStateFor("<p>One<br>two</p><p>three</p>"))).toBe(11);
  });
});

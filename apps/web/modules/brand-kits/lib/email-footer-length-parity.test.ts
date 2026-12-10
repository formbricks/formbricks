// @vitest-environment jsdom
import { $generateHtmlFromNodes } from "@lexical/html";
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { $getRoot, type LexicalEditor, createEditor } from "lexical";
import { describe, expect, test, vi } from "vitest";
import { ButtonLinkNode } from "@/modules/ui/components/editor/components/button-link-node";
import { toEditorOutputHtml } from "@/modules/ui/components/editor/lib/exported-html";
import { $generateRootNodesFromHtml } from "@/modules/ui/components/editor/lib/root-nodes";
import { getVisibleTextLength } from "@/modules/ui/components/editor/lib/visible-text-length";
import { getEmailFooterVisibleLength } from "../email-style";
import { sanitizeBrandKitEmailFooter } from "./email-footer";

vi.mock("server-only", () => ({}));
// The server sanitizer's module reads server settings, which `@/lib/env` refuses under jsdom; none of them
// bears on sanitizing.
vi.mock("@/lib/env", () => ({ env: {} }));

/**
 * One rule, two counters (ENG-7911, ENG-7913): the footer editor's counter (`getVisibleTextLength`, on the
 * Lexical state) and the server's footer limit (`getEmailFooterVisibleLength`, on the sanitized HTML) must
 * count the same text the same way, or a footer the editor shows within the limit is refused on save.
 * Each footer goes through a headless Lexical editor with the rich text editor's link nodes.
 */

const headlessEditor = (): LexicalEditor =>
  createEditor({
    nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode, ButtonLinkNode],
    onError: (error) => {
      throw error;
    },
  });

/** The editor as it loads a stored footer. */
const load = (html: string): LexicalEditor => {
  const editor = headlessEditor();
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      root.append(...$generateRootNodesFromHtml(editor, html));
    },
    { discrete: true }
  );
  return editor;
};

/**
 * What the footer editor hands the kit draft for its state (`registerContentWriteBack`). It keeps typed text
 * escaped (`keepEscapedText`): the server parses the footer as HTML again.
 */
const exported = (editor: LexicalEditor): string =>
  editor
    .getEditorState()
    .read(() => toEditorOutputHtml($generateHtmlFromNodes(editor), { keepEscapedText: true }));

const FOOTERS: Record<string, string> = {
  "plain text": "<p>Electrolux AB, Stockholm</p>",
  formatting: "<p><b>Bold</b>, <strong>strong</strong>, <i>italic</i> and <em>em</em></p>",
  "a link counts its text, not its address":
    '<p>Read <a href="https://example.com/a/long/path?x=1&amp;y=2">our terms</a> first</p>',
  "line and paragraph breaks": "<p>One<br>two</p>\n<p>three</p>",
  entities: "<p>Fish &amp; chips &lt;3 &gt; &quot;quoted&quot; it&#39;s &#x41;&#66;</p>",
  "a non-breaking space": "<p>Electrolux&nbsp;AB</p>",
  "text that looks like a tag": "<p>&lt;Acme&gt; Inc.</p>",
  "emoji and other surrogate pairs": "<p>Thanks 👋🏽 and 𝒳 and &#x1F600;</p>",
  "accented and non-Latin text": "<p>Grüße · 東京 · Ελλάδα</p>",
};

describe("footer visible length: the editor's counter and the server's limit agree", () => {
  test.each(Object.entries(FOOTERS))("%s, as the editor loads a stored footer", (_name, html) => {
    const stored = sanitizeBrandKitEmailFooter(html);
    if (stored === null) throw new Error("The fixture has no visible text");

    expect(getVisibleTextLength(load(stored).getEditorState())).toBe(getEmailFooterVisibleLength(stored));
  });

  test.each(Object.entries(FOOTERS))("%s, as the editor saves what it shows", (_name, html) => {
    const editor = load(html);
    const stored = sanitizeBrandKitEmailFooter(exported(editor));
    if (stored === null) throw new Error("The fixture has no visible text");

    expect(getEmailFooterVisibleLength(stored)).toBe(getVisibleTextLength(editor.getEditorState()));
  });
});

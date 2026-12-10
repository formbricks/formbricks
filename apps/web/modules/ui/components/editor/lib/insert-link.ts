import { $createLinkNode, type LinkAttributes } from "@lexical/link";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
} from "lexical";

/**
 * Inserts a link with `text` at the cursor, replacing a selected range: the link button's "Text"
 * when nothing was selected. The popover calls it after focus has left the editor, which keeps its
 * last cursor until another editor takes it. With no cursor at all (the editor was never focused) the
 * link goes on a line of its own at the end, reusing an empty last paragraph. Call inside
 * `editor.update`.
 */
export const $insertLinkAtCursor = (text: string, url: string, attributes: LinkAttributes = {}): void => {
  const link = $createLinkNode(url, attributes).append($createTextNode(text));
  const selection = $getSelection();
  if ($isRangeSelection(selection)) {
    selection.insertNodes([link]);
    return;
  }

  const root = $getRoot();
  const last = root.getLastChild();
  const paragraph = $isParagraphNode(last) && last.isEmpty() ? last : $createParagraphNode();
  if (paragraph !== last) root.append(paragraph);
  paragraph.append(link);
};

import { $isLinkNode, type LinkNode } from "@lexical/link";
import { $findMatchingParent, mergeRegister } from "@lexical/utils";
import {
  $createRangeSelection,
  $getNearestNodeFromDOMNode,
  $isTextNode,
  $onUpdate,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_LOW,
  type LexicalEditor,
} from "lexical";

/** The link element a click inside the editor landed on; a recall chip in a link is the chip's. */
const getClickedAnchor = (editor: LexicalEditor, target: EventTarget | null): HTMLAnchorElement | null => {
  if (!(target instanceof Element) || target.closest(".recall-node")) return null;
  const anchor = target.closest("a");
  return anchor && editor.getRootElement()?.contains(anchor) ? anchor : null;
};

/** A click that only puts the caret somewhere: the main button, no Shift (extend) or Cmd/Ctrl/Alt. */
const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

/** Selects all of a link's text, as the author would by dragging across it. */
const $selectLink = (link: LinkNode): void => {
  const first = link.getFirstDescendant();
  const last = link.getLastDescendant();
  if (!$isTextNode(first) || !$isTextNode(last)) {
    link.select(0, link.getChildrenSize());
    return;
  }
  const selection = $createRangeSelection();
  selection.anchor.set(first.getKey(), 0, "text");
  selection.focus.set(last.getKey(), last.getTextContentSize(), "text");
  $setSelection(selection);
};

/**
 * What a click on a link in the editor does. It never follows the link (a new tab included), editable or
 * not. With `onLinkClick` (an editor that edits links), a plain click on a link in an editable editor selects
 * all of it and, once that selection is committed, calls `onLinkClick`, which opens the link popover on it, as
 * a click on a recall chip opens its fallback. A click that ends a drag across text keeps that selection; a
 * click elsewhere keeps the caret where the browser put it. Returns the unregister function.
 */
export const registerLinkClick = (
  editor: LexicalEditor,
  { onLinkClick }: Readonly<{ onLinkClick?: () => void }>
): (() => void) => {
  // A middle click opens a link in a new tab; Lexical has no command for it.
  const preventAuxClick = (event: MouseEvent) => {
    if (getClickedAnchor(editor, event.target)) event.preventDefault();
  };

  return mergeRegister(
    editor.registerCommand(
      CLICK_COMMAND,
      // Lexical dispatches the click (also when read-only) inside an update, after the browser moved the caret.
      (event) => {
        const anchor = getClickedAnchor(editor, event.target);
        if (!anchor) return false;
        event.preventDefault();
        if (!onLinkClick || !editor.isEditable() || !isPlainClick(event)) return false;
        // The browser's selection, not the editor's: its `selectionchange` (which the editor reads) is
        // dispatched later, so the editor may still hold the selection from before this click.
        const domSelection = anchor.ownerDocument.getSelection();
        if (domSelection && !domSelection.isCollapsed) return false;
        const node = $getNearestNodeFromDOMNode(anchor);
        const link = node && $findMatchingParent(node, $isLinkNode);
        if (!link) return false;
        $selectLink(link);
        // Only once the selection is committed: committing puts it in the page, which focuses the editor in
        // Chrome. A popover open by then would lose its focus to the editor and close.
        $onUpdate(onLinkClick);
        // Other click handlers (a recall chip's) still see it.
        return false;
      },
      COMMAND_PRIORITY_LOW
    ),
    editor.registerRootListener((root, previousRoot) => {
      previousRoot?.removeEventListener("auxclick", preventAuxClick);
      root?.addEventListener("auxclick", preventAuxClick);
    })
  );
};

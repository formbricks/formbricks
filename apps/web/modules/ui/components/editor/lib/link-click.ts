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

/** How far the pointer may move between press and release for it to stay a click, not a drag. */
const DRAG_DISTANCE_PX = 4;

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
  // Where the button went down, to tell a click from the end of a drag. Neither selection tells: Lexical reads
  // the browser's only after the click, and a click inside a selected range keeps that range until then too.
  let pressedAt: { x: number; y: number } | null = null;
  const recordPress = (event: MouseEvent) => {
    pressedAt = { x: event.clientX, y: event.clientY };
  };
  const isDrag = (event: MouseEvent): boolean => {
    const pressed = pressedAt;
    pressedAt = null;
    return (
      pressed !== null && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > DRAG_DISTANCE_PX
    );
  };

  // Lexical dispatches the click (also when read-only) inside an update, after the browser moved the caret.
  const $openClickedLink = (event: MouseEvent): void => {
    const anchor = getClickedAnchor(editor, event.target);
    if (!anchor) return;
    event.preventDefault();
    if (isDrag(event) || !onLinkClick || !editor.isEditable() || !isPlainClick(event)) return;
    const node = $getNearestNodeFromDOMNode(anchor);
    const link = node && $findMatchingParent(node, $isLinkNode);
    if (!link) return;
    $selectLink(link);
    // Only once the selection is committed: committing puts it in the page, which focuses the editor in
    // Chrome. A popover open by then would lose its focus to the editor and close.
    $onUpdate(onLinkClick);
  };

  return mergeRegister(
    editor.registerCommand(
      CLICK_COMMAND,
      (event) => {
        $openClickedLink(event);
        // Never handled here: other click handlers (a recall chip's) still see it.
        return false;
      },
      COMMAND_PRIORITY_LOW
    ),
    editor.registerRootListener((root, previousRoot) => {
      previousRoot?.removeEventListener("auxclick", preventAuxClick);
      previousRoot?.removeEventListener("mousedown", recordPress);
      root?.addEventListener("auxclick", preventAuxClick);
      root?.addEventListener("mousedown", recordPress);
    })
  );
};

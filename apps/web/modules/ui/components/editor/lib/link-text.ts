import type { LinkNode } from "@lexical/link";
import { $getNearestBlockElementAncestorOrThrow } from "@lexical/utils";
import {
  $createTextNode,
  $getSelection,
  $isDecoratorNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  type LexicalNode,
} from "lexical";
import { $getLinkOf, $getSelectedLinks } from "./button-link";

/** The one link the selection is in, both its ends inside it; null otherwise. */
const $getTheSelectedLink = (): LinkNode | null => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  const links = $getSelectedLinks();
  if (links.length !== 1) return null;
  const [link] = links;
  const inLink = (node: LexicalNode) => $getLinkOf(node)?.is(link) ?? false;
  return inLink(selection.anchor.getNode()) && inLink(selection.focus.getNode()) ? link : null;
};

/** Only text a single-line field can show and give back: an @ recall chip or a line break would be lost. */
const isPlainLabelPart = (node: LexicalNode): boolean => !$isDecoratorNode(node) && !$isLineBreakNode(node);

/**
 * Whether the popover may edit the text of the link the selection is in, or of the new link the selection
 * becomes: not when it holds an @ recall chip (a Variable) or a line break, which a text field would drop.
 * A new link's text is offered only for a selection within one paragraph that touches no link: across
 * paragraphs or links, the selection becomes several links, and one Text can't label them
 * ({@link $setSelectedLinkText} would drop it). Call inside `editor.read` or `editor.update`.
 */
export const $canEditSelectedLinkText = (): boolean => {
  const link = $getTheSelectedLink();
  if (link) return link.getChildren().every(isPlainLabelPart);
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return true;
  const isInOneBlock = $getNearestBlockElementAncestorOrThrow(selection.anchor.getNode()).is(
    $getNearestBlockElementAncestorOrThrow(selection.focus.getNode())
  );
  return isInOneBlock && $getSelectedLinks().length === 0 && selection.getNodes().every(isPlainLabelPart);
};

/**
 * The text the link popover's "Text" field opens on: the whole label of the link the selection is in (a
 * click selects all of it; the toolbar's caret may sit anywhere in it), else the selected text a new link is
 * made of; empty without a selection. Call inside `editor.read` or `editor.update`.
 */
export const $getSelectedLinkText = (): string => {
  const link = $getTheSelectedLink();
  if (link) return link.getTextContent();
  const selection = $getSelection();
  return $isRangeSelection(selection) ? selection.getTextContent() : "";
};

/**
 * Gives the one link the selection is in `text` as its label, with the format of its first text (bold
 * stays bold), and selects that label, so a later change (the button switch) still finds the link. A
 * selection across several links, and a link holding a chip or a line break ({@link $canEditSelectedLinkText}),
 * are left alone. Call inside `editor.update`, after the link is set.
 */
export const $setSelectedLinkText = (text: string): void => {
  const link = $getTheSelectedLink();
  if (!link || link.getTextContent() === text || !link.getChildren().every(isPlainLabelPart)) return;
  const label = $createTextNode(text);
  const first = link.getFirstDescendant();
  if ($isTextNode(first)) {
    label.setFormat(first.getFormat());
    label.setStyle(first.getStyle());
  }
  const previous = link.getChildren();
  // The selection moves to the new label before the old one goes, so it never points at a removed node.
  link.append(label);
  label.select(0, text.length);
  for (const child of previous) child.remove();
};

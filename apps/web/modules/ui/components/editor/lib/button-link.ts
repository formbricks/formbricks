import { $createLinkNode, $isLinkNode, type LinkNode } from "@lexical/link";
import { $findMatchingParent } from "@lexical/utils";
import { $getSelection, $isRangeSelection, type LexicalNode } from "lexical";
import { $createButtonLinkNode, $isButtonLinkNode } from "../components/button-link-node";

/** The link `node` is, or is in; null outside any link. */
export const $getLinkOf = (node: LexicalNode): LinkNode | null => $findMatchingParent(node, $isLinkNode);

/** Every link the selection is in or covers. */
export const $getSelectedLinks = (): LinkNode[] => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return [];
  const links = new Map<string, LinkNode>();
  for (const node of [selection.anchor.getNode(), selection.focus.getNode(), ...selection.getNodes()]) {
    const link = $getLinkOf(node);
    if (link) links.set(link.getKey(), link);
  }
  return [...links.values()];
};

/** Whether the selection is in a link shown as a button: the popover's "Show as button" opens on it. */
export const $isSelectionInButtonLink = (): boolean => $getSelectedLinks().some($isButtonLinkNode);

/**
 * Shows each link the selection is in as a button, or as a plain link: the link is swapped for the other
 * kind with the same target, attributes and text. Call inside `editor.update`, after the link is set.
 */
export const $setSelectedLinksShownAsButton = (asButton: boolean): void => {
  for (const link of $getSelectedLinks()) {
    if ($isButtonLinkNode(link) === asButton) continue;
    const attributes = { rel: link.getRel(), target: link.getTarget(), title: link.getTitle() };
    const replacement = asButton
      ? $createButtonLinkNode(link.getURL(), attributes)
      : $createLinkNode(link.getURL(), attributes);
    link.replace(replacement, true);
  }
};

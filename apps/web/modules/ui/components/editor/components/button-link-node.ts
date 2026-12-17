import { type LinkAttributes, LinkNode, type SerializedLinkNode } from "@lexical/link";
import {
  $applyNodeReplacement,
  type DOMConversionMap,
  type DOMConversionOutput,
  type EditorConfig,
  type LexicalNode,
  type RangeSelection,
} from "lexical";

/** The attribute that marks a link the email shows as a button (ENG-7920). */
export const BUTTON_LINK_ATTRIBUTE = "data-button";

const getAttributes = (link: LinkNode): LinkAttributes => ({
  rel: link.getRel(),
  target: link.getTarget(),
  title: link.getTitle(),
});

const convertButtonAnchor = (domNode: HTMLElement): DOMConversionOutput => {
  // As Lexical's own link conversion: an anchor with nothing in it is no link.
  if (!domNode.textContent && domNode.children.length === 0) return { node: null };
  return {
    node: $createButtonLinkNode(domNode.getAttribute("href") ?? "", {
      rel: domNode.getAttribute("rel"),
      target: domNode.getAttribute("target"),
      title: domNode.getAttribute("title"),
    }),
  };
};

/**
 * A link shown as a button: stored as the same link with a marker, `<a data-button href="…">Label</a>`.
 * It is a `LinkNode`, so its text and target are edited as a link's, and everything that finds a link
 * (the toolbar, the link popover, Lexical's link commands) finds it too. The server sends it as a
 * button in the email's Brand and Brand text.
 */
export class ButtonLinkNode extends LinkNode {
  static getType(): string {
    return "button-link";
  }

  static clone(node: ButtonLinkNode): ButtonLinkNode {
    return new ButtonLinkNode(node.__url, getAttributes(node), node.__key);
  }

  static importJSON(serializedNode: SerializedLinkNode): ButtonLinkNode {
    return $createButtonLinkNode().updateFromJSON(serializedNode);
  }

  static importDOM(): DOMConversionMap | null {
    return {
      // Above the link's own priority (1), and only for a marked anchor: any other stays a link.
      a: (domNode: HTMLElement) =>
        domNode.hasAttribute(BUTTON_LINK_ATTRIBUTE) ? { conversion: convertButtonAnchor, priority: 2 } : null,
    };
  }

  // The exported markup comes from here as well (Lexical exports a node's `createDOM`), so it carries
  // the marker.
  createDOM(config: EditorConfig): HTMLAnchorElement {
    const element = super.createDOM(config) as HTMLAnchorElement;
    element.setAttribute(BUTTON_LINK_ATTRIBUTE, "");
    return element;
  }

  insertNewAfter(_selection: RangeSelection, restoreSelection = true): ButtonLinkNode {
    const button = $createButtonLinkNode(this.__url, getAttributes(this));
    this.insertAfter(button, restoreSelection);
    return button;
  }
}

export const $createButtonLinkNode = (url = "", attributes: LinkAttributes = {}): ButtonLinkNode =>
  $applyNodeReplacement(new ButtonLinkNode(url, attributes));

export const $isButtonLinkNode = (node: LexicalNode | null | undefined): node is ButtonLinkNode =>
  node instanceof ButtonLinkNode;

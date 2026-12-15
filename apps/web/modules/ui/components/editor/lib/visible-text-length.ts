import { $getRoot, type EditorState } from "lexical";

/**
 * How many characters of text a reader sees in the editor: the text of every text node, links counted
 * by their text. Formatting, link addresses, line and paragraph breaks don't count, and neither do recall
 * chips, whose text is only known when the message is sent. Counted like `String.length`, as a stored
 * limit is checked.
 */
export const getVisibleTextLength = (editorState: EditorState): number =>
  editorState.read(() =>
    $getRoot()
      .getAllTextNodes()
      .reduce((length, node) => length + node.getTextContentSize(), 0)
  );

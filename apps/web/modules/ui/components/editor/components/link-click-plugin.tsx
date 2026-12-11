"use client";

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect } from "react";
import { registerLinkClick } from "../lib/link-click";

/**
 * A click on a link never follows it; with `onLinkClick`, a click on a link selects it and opens its popover,
 * as a click on a recall chip opens its fallback (`registerLinkClick`). Keep `onLinkClick` stable.
 */
export const LinkClickPlugin = ({ onLinkClick }: Readonly<{ onLinkClick?: () => void }>) => {
  const [editor] = useLexicalComposerContext();
  useEffect(() => registerLinkClick(editor, { onLinkClick }), [editor, onLinkClick]);
  return null;
};

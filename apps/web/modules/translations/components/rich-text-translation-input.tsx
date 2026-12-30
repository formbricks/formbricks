"use client";

import { useEffect, useRef, useState } from "react";
import { Editor } from "@/modules/ui/components/editor";
import type { TextEditorProps } from "@/modules/ui/components/editor/components/editor";
import { isBlankTranslation } from "../lib/translation-texts";

/** The rich-text editor as the owner of the texts uses it elsewhere: its toolbar, recall and limits. */
export type TRichTextOptions = Omit<
  TextEditorProps,
  "getText" | "setText" | "firstRender" | "setFirstRender" | "updateTemplate" | "editable" | "id"
> & {
  /** The stored text as HTML the editor reads, when it may be something else (old surveys hold Markdown). */
  readonly toEditorHtml?: (value: string) => string;
  /** The editor's HTML as the owner stores it, when storing changes it. Applying it twice changes nothing. */
  readonly toStoredHtml?: (html: string) => string;
};

interface RichTextTranslationInputProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** The id of the element naming the field. */
  readonly labelledBy: string;
  readonly isDisabled: boolean;
  readonly options: TRichTextOptions;
}

export const RichTextTranslationInput = ({
  value,
  onChange,
  labelledBy,
  isDisabled,
  options: { toEditorHtml, toStoredHtml, ...editorProps },
}: RichTextTranslationInputProps) => {
  const [firstRender, setFirstRender] = useState(true);
  const [editorKey, setEditorKey] = useState(0);
  // The editor reads its text once, on mount. A value it did not write itself (an AI translation) mounts
  // it again; its own edits must not, or typing would lose the cursor.
  const lastWritten = useRef(value);

  useEffect(() => {
    if (value === lastWritten.current) return;
    lastWritten.current = value;
    setEditorKey((key) => key + 1);
    setFirstRender(true);
  }, [value]);

  return (
    <Editor
      key={editorKey}
      {...editorProps}
      id={labelledBy}
      firstRender={firstRender}
      setFirstRender={setFirstRender}
      getText={() => (toEditorHtml ? toEditorHtml(value) : value)}
      setText={(html: string) => {
        const stored = toStoredHtml ? toStoredHtml(html) : html;
        // An emptied editor keeps a wrapper like "<p><br></p>", which would count as translated.
        const next = isBlankTranslation(stored, true) ? "" : stored;
        lastWritten.current = next;
        onChange(next);
      }}
      editable={!isDisabled}
    />
  );
};

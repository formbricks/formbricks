import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { getVisibleTextLength } from "../lib/visible-text-length";

interface CharacterLimitFooterProps {
  readonly max: number;
  /** Id of the visible count, which the editor's input points at with `aria-describedby`. */
  readonly countId: string;
  readonly onCountChange?: (count: number) => void;
}

/**
 * The bar under the editor's text with "{count}/{max}" of visible text (see `getVisibleTextLength`).
 * Over the limit the count turns red, and a polite live region says what the limit is: once when the text
 * goes over, not on every keystroke.
 */
export const CharacterLimitFooter = ({ max, countId, onCountChange }: CharacterLimitFooterProps) => {
  const { t } = useTranslation();
  const [editor] = useLexicalComposerContext();
  const [count, setCount] = useState(() => getVisibleTextLength(editor.getEditorState()));
  const isOverLimit = count > max;

  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        setCount(getVisibleTextLength(editorState));
      }),
    [editor]
  );

  useEffect(() => {
    onCountChange?.(count);
  }, [count, onCountChange]);

  return (
    <div className="flex justify-end rounded-b-md border-t border-slate-200 bg-slate-50 px-2.5 py-1 text-xs">
      <span id={countId} className={cn("tabular-nums", isOverLimit ? "text-error" : "text-slate-500")}>
        {/* Same wording as the AI-create prompt's counter. */}
        {t("workspace.surveys.ai_create.characters", { count, max })}
      </span>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {isOverLimit ? t("workspace.settings.brand_kits.name_too_long", { max }) : ""}
      </span>
    </div>
  );
};

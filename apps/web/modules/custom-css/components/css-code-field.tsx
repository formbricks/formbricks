"use client";

import {
  type ChangeEvent,
  type KeyboardEvent,
  type Ref,
  type UIEvent,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { Textarea } from "@/modules/ui/components/textarea";
import {
  type TCodeEdit,
  type TCodeLineMark,
  type TCssSuggestionContext,
  applyCodeEdit,
  countLines,
  getCaretPosition,
  getCssSuggestionEdit,
  getCssSuggestions,
  getSoftTabEdit,
} from "./lib/code-field";

// Matches `text-xs leading-5` and `py-2` below: every line is 20px tall, starting 8px down.
const LINE_HEIGHT_PX = 20;
const PADDING_TOP_PX = 8;
const PADDING_LEFT_PX = 12;
const SUGGESTION_LIST_WIDTH_PX = 288;

const haveSameTops = (a: number[], b: number[]): boolean =>
  a.length === b.length && a.every((top, index) => top === b[index]);

export interface TCssCodeFieldHandle {
  /** Replaces the whole text as if typed, so the browser's undo can bring the old text back. */
  replaceAll: (text: string) => void;
}

interface CssCodeFieldProps {
  id: string;
  value: string;
  /** Absent for a read-only field. */
  onChange?: (value: string) => void;
  marks?: ReadonlyMap<number, TCodeLineMark>;
  invalid?: boolean;
  placeholder?: string;
  rows: number;
  resizable?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  /** How to leave the field by keyboard; its `id` belongs in `aria-describedby`. */
  keyboardHint?: { id: string; text: string };
  handleRef?: Ref<TCssCodeFieldHandle>;
  /**
   * Offer the survey's styling hooks, states and variables while typing. Off where the CSS isn't
   * written for the survey card, such as a creative's own CSS (ENG-4005).
   */
  offersSuggestions?: boolean;
  /**
   * Wrap long lines instead of scrolling sideways, for a narrow column. Only without suggestions, whose
   * list is placed by column.
   */
  wrapLines?: boolean;
}

interface TOpenSuggestions extends TCssSuggestionContext {
  caret: number;
  active: number;
  top: number;
  left: number;
}

/**
 * The Custom CSS field (ENG-3723): a monospace textarea with a line-number gutter that marks lines
 * with an error in red and lines with a removed rule in amber. Tab indents by two spaces; Escape, then
 * Tab, leaves the field. Typing an attribute selector or a `--fb-` variable offers the survey's styling
 * hooks, states and theme variables at the caret, unless `offersSuggestions` is off.
 */
export const CssCodeField = ({
  id,
  value,
  onChange,
  marks,
  invalid = false,
  placeholder,
  rows,
  resizable = true,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  keyboardHint,
  handleRef,
  offersSuggestions = true,
  wrapLines = false,
}: Readonly<CssCodeFieldProps>) => {
  const listboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const bandsRef = useRef<HTMLDivElement>(null);
  const charRef = useRef<HTMLSpanElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  // Set by Escape so the next Tab leaves the field instead of indenting.
  const releaseTab = useRef(false);
  // An edit the field applies itself (indent, suggestion, upload) offers no suggestions.
  const isApplyingEdit = useRef(false);
  const [suggestions, setSuggestions] = useState<TOpenSuggestions | null>(null);
  const isEditable = onChange !== undefined;
  const markEntries = [...(marks ?? new Map<number, TCodeLineMark>())];
  const lineCount = countLines(value);
  const wraps = wrapLines && !offersSuggestions;
  // Wrapped, a line can take several rows: a hidden copy of the text, one block per line and as wide as
  // the textarea's text, gives each line's top and the total height, so the gutter and marks follow.
  const mirrorRef = useRef<HTMLDivElement>(null);
  const [wrappedTops, setWrappedTops] = useState<number[] | null>(null);
  const measureWrappedLines = useCallback(() => {
    const textarea = textareaRef.current;
    const mirror = mirrorRef.current;
    if (!wraps || !textarea || !mirror) return;
    mirror.style.width = `${textarea.clientWidth}px`;
    const tops = Array.from(mirror.children, (block) => (block as HTMLElement).offsetTop);
    setWrappedTops((current) => (current && haveSameTops(current, tops) ? current : tops));
  }, [wraps]);
  // After every render, since an edit can change how the lines wrap; unchanged tops keep the state as is.
  useLayoutEffect(measureWrappedLines);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!wraps || !textarea) return undefined;
    const observer = new ResizeObserver(measureWrappedLines);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [wraps, measureWrappedLines]);

  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    if (!selection || !textareaRef.current) return;
    pendingSelection.current = null;
    textareaRef.current.setSelectionRange(selection[0], selection[1]);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the pending selection is applied once the new value is rendered
  }, [value]);

  const applyEdit = (edit: TCodeEdit) => {
    const textarea = textareaRef.current;
    if (!textarea || !onChange) return;
    setSuggestions(null);
    textarea.focus();
    textarea.setSelectionRange(edit.from, edit.to);
    // Applied as typed text so the change lands on the browser's undo stack, which a new `value`
    // would wipe. `execCommand` is the only way to do that; where it is missing, the edit is still
    // applied, just without undo. Deprecated, but no standard API replaces it yet, hence the NOSONARs.
    isApplyingEdit.current = true;
    const typed =
      edit.insert === ""
        ? // oxlint-disable-next-line typescript/no-deprecated -- only execCommand keeps the edit on the undo stack
          document.execCommand("delete") // NOSONAR(typescript:S1874)
        : // oxlint-disable-next-line typescript/no-deprecated -- only execCommand keeps the edit on the undo stack
          document.execCommand("insertText", false, edit.insert); // NOSONAR(typescript:S1874)
    isApplyingEdit.current = false;
    if (typed) {
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
      return;
    }
    pendingSelection.current = [edit.selectionStart, edit.selectionEnd];
    onChange(applyCodeEdit(textarea.value, edit));
  };

  useImperativeHandle(handleRef, () => ({
    replaceAll: (text: string) =>
      applyEdit({
        from: 0,
        to: textareaRef.current?.value.length ?? 0,
        insert: text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
  }));

  const openSuggestions = (text: string, caret: number) => {
    const textarea = textareaRef.current;
    const context = getCssSuggestions(text, caret);
    if (!context || !textarea) {
      setSuggestions(null);
      return;
    }
    const { line, column } = getCaretPosition(text, context.from);
    const charWidth = charRef.current ? charRef.current.getBoundingClientRect().width / 10 : 7.2;
    const left = PADDING_LEFT_PX + column * charWidth - textarea.scrollLeft;
    setSuggestions({
      ...context,
      caret,
      active: 0,
      top: PADDING_TOP_PX + (line + 1) * LINE_HEIGHT_PX - textarea.scrollTop,
      left: Math.max(0, Math.min(left, textarea.clientWidth - SUGGESTION_LIST_WIDTH_PX)),
    });
  };

  const acceptSuggestion = (index: number) => {
    if (!suggestions) return;
    applyEdit(getCssSuggestionEdit(value, suggestions.caret, suggestions, suggestions.suggestions[index]));
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    releaseTab.current = false;
    onChange?.(event.target.value);
    const { selectionStart, selectionEnd } = event.target;
    const isTyping = !isApplyingEdit.current && (event.nativeEvent as InputEvent).inputType === "insertText";
    if (offersSuggestions && isTyping && selectionStart === selectionEnd) {
      openSuggestions(event.target.value, selectionStart);
    } else setSuggestions(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions) {
      const count = suggestions.suggestions.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSuggestions({ ...suggestions, active: (suggestions.active + step + count) % count });
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        acceptSuggestion(suggestions.active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSuggestions(null);
        return;
      }
      setSuggestions(null);
    }

    if (event.key === "Escape") {
      releaseTab.current = true;
      return;
    }
    if (event.key === "Tab" && isEditable && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (releaseTab.current) {
        releaseTab.current = false;
        return;
      }
      event.preventDefault();
      const { selectionStart, selectionEnd } = event.currentTarget;
      applyEdit(getSoftTabEdit(value, selectionStart, selectionEnd, event.shiftKey));
      return;
    }
    releaseTab.current = false;
  };

  const handleScroll = (event: UIEvent<HTMLTextAreaElement>) => {
    // Moved by hand rather than through state, so scrolling a long stylesheet re-renders nothing.
    const offset = `translateY(${-event.currentTarget.scrollTop}px)`;
    if (gutterRef.current) gutterRef.current.style.transform = offset;
    if (bandsRef.current) bandsRef.current.style.transform = offset;
    setSuggestions(null);
  };

  const lineTop = (line: number) => PADDING_TOP_PX + (wrappedTops?.[line - 1] ?? (line - 1) * LINE_HEIGHT_PX);
  // The rows a line takes: one unless it wraps.
  const lineHeight = (line: number) => {
    const next = wrappedTops?.[line];
    const own = wrappedTops?.[line - 1];
    return next !== undefined && own !== undefined ? next - own : LINE_HEIGHT_PX;
  };
  const lines = value.split("\n");
  const activeOptionId = suggestions ? `${listboxId}-${suggestions.active}` : undefined;

  return (
    <div
      className={cn(
        "group/code relative flex rounded-md border font-mono text-xs leading-5",
        isEditable ? "bg-white" : "bg-slate-50",
        invalid ? "border-red-500" : "border-slate-300",
        "focus-within:ring-2 focus-within:ring-slate-400 focus-within:ring-offset-1"
      )}>
      <div
        aria-hidden
        className="relative shrink-0 overflow-hidden rounded-l-md border-r border-slate-200 bg-slate-50 select-none"
        style={{ width: `${String(lineCount).length + 2.5}ch` }}>
        {/* Out of the flow, so the gutter takes the field's height instead of setting it. */}
        <div ref={gutterRef} className="absolute inset-x-0 top-0">
          {wraps ? (
            Array.from({ length: lineCount }, (_, index) => (
              <span
                key={index}
                className="absolute inset-x-0 h-5 pr-2 text-right text-slate-400"
                style={{ top: lineTop(index + 1) }}>
                {index + 1}
              </span>
            ))
          ) : (
            <pre className="m-0 py-2 pr-2 text-right font-mono text-slate-400">
              {Array.from({ length: lineCount }, (_, index) => index + 1).join("\n")}
            </pre>
          )}
          {markEntries.map(([line, mark]) => (
            <span
              key={line}
              className={cn(
                "absolute inset-x-0 h-5 pr-2 text-right",
                mark === "error"
                  ? "bg-red-100 font-bold text-red-700"
                  : "bg-amber-100 font-semibold text-amber-700"
              )}
              style={{ top: lineTop(line) }}>
              {line}
            </span>
          ))}
        </div>
      </div>

      <div className="relative min-w-0 flex-1">
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-r-md">
          <div ref={bandsRef} className="relative">
            {markEntries.map(([line, mark]) => (
              <div
                key={line}
                className={cn("absolute inset-x-0", mark === "error" ? "bg-red-50" : "bg-amber-50")}
                style={{ top: lineTop(line), height: lineHeight(line) }}
              />
            ))}
          </div>
        </div>
        <span ref={charRef} aria-hidden className="invisible absolute">
          0000000000
        </span>
        {wraps && (
          <div
            ref={mirrorRef}
            aria-hidden
            className="invisible absolute top-0 left-0 px-3 font-mono text-xs leading-5 break-all whitespace-pre-wrap [tab-size:2]">
            {lines.map((line, index) => (
              // A space keeps an empty line one row tall. A line's position is its only identity.
              <div key={index}>{line || " "}</div> // NOSONAR
            ))}
          </div>
        )}
        <Textarea
          ref={textareaRef}
          id={id}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onScroll={handleScroll}
          onBlur={() => setSuggestions(null)}
          onClick={() => setSuggestions(null)}
          readOnly={!isEditable}
          rows={rows}
          wrap={wraps ? "soft" : "off"}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={invalid}
          aria-describedby={ariaDescribedBy}
          aria-autocomplete={isEditable && offersSuggestions ? "list" : undefined}
          aria-controls={suggestions ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
          // Sizes are restated: the forms plugin's textarea defaults would put the text off the gutter's lines.
          className={cn(
            "relative block rounded-l-none border-0 font-mono text-xs leading-5 [tab-size:2] shadow-none outline-none focus:ring-0 focus:ring-offset-0 dark:text-slate-800",
            wraps ? "break-all whitespace-pre-wrap" : "whitespace-pre",
            resizable ? "min-h-24 resize-y" : "min-h-0",
            !isEditable && "cursor-default text-slate-600 dark:text-slate-600"
          )}
        />
        {isEditable && keyboardHint && (
          // Read with the field, shown only while it has focus: Tab indents, so this says how to leave.
          <p
            id={keyboardHint.id}
            className="pointer-events-none absolute right-5 bottom-1.5 rounded bg-white/90 px-1.5 font-sans text-[11px] leading-4 text-slate-500 opacity-0 transition-opacity group-focus-within/code:opacity-100">
            {keyboardHint.text}
          </p>
        )}
        {suggestions && (
          <ul
            id={listboxId}
            // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- a styled, positioned suggestion popup for the code editor; <datalist> and <select> cannot render it
            role="listbox"
            className="absolute z-20 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg"
            style={{ top: suggestions.top, left: suggestions.left, width: SUGGESTION_LIST_WIDTH_PX }}>
            {suggestions.suggestions.map((suggestion, index) => (
              <li
                key={suggestion}
                id={`${listboxId}-${index}`}
                // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- an item of the suggestion listbox above
                role="option"
                aria-selected={index === suggestions.active}
                ref={(element) => {
                  if (index === suggestions.active) element?.scrollIntoView({ block: "nearest" });
                }}
                // Taken on press, with the default prevented, so focus stays in the field and typing goes
                // on. Keyboard users never focus the options: the field moves through them (arrows,
                // Enter) and points at the active one with `aria-activedescendant`.
                onMouseDown={(event) => {
                  event.preventDefault();
                  acceptSuggestion(index);
                }}
                className="cursor-pointer truncate px-3 py-1 text-slate-700 aria-selected:bg-slate-100 aria-selected:text-slate-900">
                {suggestion}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

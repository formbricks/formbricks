"use client";

import { Command as CommandPrimitive } from "cmdk";
import { PlusIcon, X } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Command, CommandGroup, CommandItem, CommandList } from "@/modules/ui/components/command";
import { Badge } from "@/modules/ui/components/multi-select/badge";
import {
  type TCreateOption,
  getCreateCandidate,
  splitPastedInput,
  splitTypedInput,
} from "@/modules/ui/components/multi-select/lib/typed-input";
import { addChips, hasChip } from "@/modules/ui/components/tags-combobox/lib/chips";
import { NO_AUTOFILL_PROPS } from "@/modules/ui/lib/no-autofill";
import { cn } from "@/modules/ui/lib/utils";

/** The chip for typed `value`: the chosen one, else a matching option, else the text itself. */
const toTypedOption = <T extends string>(
  chosen: readonly TOption<T>[],
  value: string,
  resolve: (value: T) => TOption<T> | undefined
): TOption<T> =>
  chosen.find((s) => s.value === value) ?? resolve(value as T) ?? { value: value as T, label: value };

interface TOption<T> {
  value: T;
  label: string;
  /** Optional secondary line shown under the label in the dropdown (e.g. a field description). */
  description?: string;
  /** Optional section heading. Consecutive options with the same group render under one header;
   * order the options array to control section order. */
  group?: string;
  /** Optional icon shown in a box beside the section heading (take from the first option in a group). */
  groupIcon?: React.ReactNode;
  disabled?: boolean;
  /** Chosen and can't be removed here: its chip has no remove button and Backspace skips it. */
  locked?: boolean;
  icon?: React.ReactNode;
  /** Optional control shown inside the option's chip once chosen, before its remove button (e.g. rename). */
  badgeAction?: React.ReactNode;
}

interface MultiSelectProps<T extends string, K extends TOption<T>["value"][]> {
  options: TOption<T>[];
  value?: K;
  onChange?: (selected: K) => void;
  disabled?: boolean;
  placeholder?: string;
  containerClassName?: string;
  /** Focus the input on mount, which opens the options list. */
  focusOnMount?: boolean;
  /**
   * Lets the person add a value that is not among `options`: while typing, an "Add …" entry appears, and a
   * chosen value no option matches still shows as a chip. For free-text lists such as a Member attribute's
   * values, where `options` are only suggestions.
   */
  creatable?: boolean;
  /**
   * With `creatable`: a comma or semicolon typed ends a value, and pasted text with separators
   * (`Denmark; Finland`) becomes one chip per value, as in the tags field (ENG-7248).
   */
  splitOnSeparators?: boolean;
  /** Caps the characters of the input, e.g. a value's maximum length. */
  inputMaxLength?: number;
  /** Stops offering options once this many are chosen. */
  maxSelected?: number;
  /** The input's id and label, for a field with a visible `<label>`. */
  inputId?: string;
  ariaLabelledBy?: string;
  /** The input's accessible name. cmdk labels its input itself, over an `ariaLabelledBy`. */
  label?: string;
  /** Shows the chips alone: no input, no remove buttons. */
  readOnly?: boolean;
  /**
   * Shown in the open list when there is nothing to offer (no options left, or none matching the typed
   * text), so a focused field never looks like a free-text input. Without it the list stays closed.
   */
  emptyMessage?: string;
}

export function MultiSelect<T extends string, K extends TOption<T>["value"][]>(
  props: Readonly<MultiSelectProps<T, K>>
) {
  const {
    options,
    value,
    onChange,
    disabled = false,
    placeholder,
    containerClassName,
    focusOnMount,
    creatable = false,
    splitOnSeparators = false,
    inputMaxLength,
    maxSelected,
    inputId,
    ariaLabelledBy,
    label,
    readOnly = false,
    emptyMessage,
  } = props;
  const { t } = useTranslation();

  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount]);

  // A chosen value no option matches is dropped, unless the field is creatable: then it is a typed value.
  const resolveOption = React.useCallback(
    (val: T): TOption<T> | undefined =>
      options.find((o) => o.value === val) ?? (creatable ? { value: val, label: val } : undefined),
    [options, creatable]
  );

  const [selected, setSelected] = React.useState<TOption<T>[]>(() => {
    if (value) {
      return value.map((val) => resolveOption(val)).filter((o): o is TOption<T> => !!o);
    }
    return [];
  });

  const [open, setOpen] = React.useState(false);
  const [inputValue, setInputValue] = React.useState("");
  const [position, setPosition] = React.useState<{ top: number; left: number; width: number } | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [portalContainer, setPortalContainer] = React.useState<HTMLElement | null>(null);

  // Track if changes are user-initiated (not from value prop)
  const isUserInitiatedRef = React.useRef(false);

  React.useEffect(() => {
    if (value) {
      const newSelected = value.map((val) => resolveOption(val)).filter((o): o is TOption<T> => !!o);
      // Only update if different (avoid unnecessary updates)
      const currentValues = selected.map((s) => s.value);
      const newValues = newSelected.map((s) => s.value);
      if (
        currentValues.length !== newValues.length ||
        currentValues.some((val, idx) => val !== newValues[idx])
      ) {
        isUserInitiatedRef.current = false; // Mark as prop-initiated
        setSelected(newSelected);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncs the `value` prop into local state; `selected` is only read for comparison, depending on it would re-run on every user selection
  }, [value, options, resolveOption]);

  // Sync user-initiated selected changes to parent via onChange (deferred to avoid render issues)
  const prevSelectedRef = React.useRef(selected);
  React.useEffect(() => {
    // Only call onChange if change was user-initiated and selected actually changed
    if (isUserInitiatedRef.current && prevSelectedRef.current !== selected) {
      const selectedValues = selected.map((s) => s.value) as K;
      const prevValues = prevSelectedRef.current.map((s) => s.value) as K;
      // Check if values actually changed
      if (
        selectedValues.length !== prevValues.length ||
        selectedValues.some((val, idx) => val !== prevValues[idx])
      ) {
        // Use queueMicrotask to defer the onChange call after render
        queueMicrotask(() => {
          onChange?.(selectedValues);
        });
      }
      prevSelectedRef.current = selected;
      isUserInitiatedRef.current = false; // Reset flag
    } else if (!isUserInitiatedRef.current) {
      // Update ref even if not user-initiated to track state
      prevSelectedRef.current = selected;
    }
  }, [selected, onChange]);

  const handleUnselect = React.useCallback(
    (option: TOption<T>) => {
      if (disabled || option.locked) return;
      isUserInitiatedRef.current = true; // Mark as user-initiated
      setSelected((prev) => prev.filter((s) => s.value !== option.value));
    },
    [disabled]
  );

  const isFull = maxSelected !== undefined && selected.length >= maxSelected;

  const handleSelect = (option: TOption<T> | TCreateOption) => {
    if (disabled || readOnly || isFull) return;
    if ("isCreate" in option) {
      isUserInitiatedRef.current = true; // Mark as user-initiated
      setSelected((prev) => [...prev, { value: option.value as T, label: option.value }]);
      setInputValue("");
      return;
    }
    if (option.disabled) return;
    isUserInitiatedRef.current = true; // Mark as user-initiated
    setSelected((prev) => [...prev, option]);
    setInputValue("");
  };

  // Appends typed values as chips: trimmed, without blanks or case-insensitive repeats, up to the caps.
  const addTypedValues = (texts: readonly string[]) => {
    if (disabled || readOnly) return;
    isUserInitiatedRef.current = true;
    setSelected((prev) => {
      const values = addChips(
        prev.map((s) => s.value as string),
        texts,
        { maxValues: maxSelected, maxLength: inputMaxLength }
      );
      if (values.length === prev.length) return prev;
      return values.map((v) => toTypedOption(prev, v, resolveOption));
    });
  };

  const splitsTyping = creatable && splitOnSeparators;

  const handleInputChange = (next: string) => {
    if (!splitsTyping) {
      setInputValue(next);
      return;
    }
    const { commit, rest } = splitTypedInput(next);
    if (commit.length > 0) addTypedValues(commit);
    setInputValue(rest);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (!splitsTyping) return;
    const { selectionStart, selectionEnd } = e.currentTarget;
    const values = splitPastedInput(
      inputValue,
      e.clipboardData.getData("text"),
      selectionStart ?? inputValue.length,
      selectionEnd ?? selectionStart ?? inputValue.length
    );
    if (!values) return;
    e.preventDefault();
    addTypedValues(values);
    setInputValue("");
  };

  const handleKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const input = inputRef.current;
      if (!input || disabled) return;

      if ((e.key === "Delete" || e.key === "Backspace") && input.value === "") {
        // The last chip that may be removed, read from the options as passed (they carry `locked`).
        const isLocked = (chosen: TOption<T>) =>
          (options.find((o) => o.value === chosen.value) ?? chosen).locked === true;
        const lastRemovable = selected.findLastIndex((chosen) => !isLocked(chosen));
        if (lastRemovable === -1) return;
        isUserInitiatedRef.current = true; // Mark as user-initiated
        setSelected((prev) => prev.filter((_, index) => index !== lastRemovable));
      }

      if (e.key === "Escape") {
        input.blur();
      }
    },
    [disabled, options, selected]
  );

  const selectedValues = React.useMemo(() => selected.map((option) => option.value), [selected]);
  const selectableOptions = React.useMemo(() => {
    return options
      .filter((o) => !(creatable ? hasChip(selectedValues, o.value) : selectedValues.includes(o.value)))
      .filter((o) => {
        if (!inputValue) return true;
        const needle = inputValue.toLowerCase();
        // Match label, group, and description so e.g. "emotion", "count", or a word from the
        // description all surface the option.
        return [o.label, o.group, o.description].some((field) => field?.toLowerCase().includes(needle));
      });
  }, [options, selectedValues, inputValue, creatable]);

  const createCandidate = React.useMemo(
    () => (creatable ? getCreateCandidate(inputValue, selectedValues, selectableOptions) : null),
    [creatable, inputValue, selectedValues, selectableOptions]
  );

  // Cluster consecutive options that share a `group` into labelled sections, preserving the caller's
  // ordering. Options without a group form a single unlabelled section. Because empty groups are
  // never created, filtering hides section headers that have no matches.
  const optionGroups = React.useMemo(() => {
    const groups: { key: string; label?: string; icon?: React.ReactNode; options: TOption<T>[] }[] = [];
    for (const option of selectableOptions) {
      const last = groups[groups.length - 1];
      if (last && last.label === option.group) {
        last.options.push(option);
      } else {
        groups.push({
          key: option.group ?? "__ungrouped__",
          label: option.group,
          icon: option.groupIcon,
          options: [option],
        });
      }
    }
    return groups;
  }, [selectableOptions]);

  const hasEntries = selectableOptions.length > 0 || createCandidate !== null;
  const isDropdownVisible =
    open && (hasEntries || emptyMessage !== undefined) && !disabled && !readOnly && !isFull;

  // Escape with the dropdown open closes only the dropdown. A Radix dialog around this component
  // listens for Escape on `document` in the capture phase, before the React handler above runs, so
  // stopping propagation there is too late. Claiming the key one step earlier (on the window via
  // `globalThis`, capture) and preventing its default works because Radix skips dismissing on a
  // default-prevented event. With the dropdown hidden, Escape still reaches the dialog.
  const isDropdownRendered = isDropdownVisible && position !== null;
  React.useEffect(() => {
    if (!isDropdownRendered) return undefined;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== inputRef.current) return;
      event.preventDefault();
      inputRef.current?.blur();
    };
    globalThis.addEventListener("keydown", handleEscape, true);
    return () => globalThis.removeEventListener("keydown", handleEscape, true);
  }, [isDropdownRendered]);

  // Calculate position for dropdown when opening
  React.useEffect(() => {
    if (!open || !containerRef.current) {
      setPosition(null);
      return undefined;
    }

    const updatePosition = () => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      // Inside a popover the list is placed relative to it, since a popover is moved by a transform.
      const popover = containerRef.current
        .closest("[data-radix-popper-content-wrapper]")
        ?.getBoundingClientRect();
      setPosition({
        top: rect.bottom - (popover?.top ?? 0),
        left: rect.left - (popover?.left ?? 0),
        width: rect.width,
      });
    };

    updatePosition();
    // The field grows when its chips wrap, and the list would then cover the input.
    const sizeObserver = new ResizeObserver(updatePosition);
    sizeObserver.observe(containerRef.current);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    return () => {
      sizeObserver.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  React.useEffect(() => {
    if (!containerRef.current) return;

    // In modal contexts (Radix dialog), rendering inside body can make dropdown non-interactive.
    const dialogContent = containerRef.current.closest("[role='dialog']");
    setPortalContainer((dialogContent as HTMLElement) ?? document.body);
  }, []);

  return (
    <Command
      label={label}
      onKeyDown={handleKeyDown}
      // We filter options ourselves via `selectableOptions` (keyed off `inputValue`). cmdk's built-in
      // filter double-filters the already-pruned list and goes stale on backspace — options removed by
      // our filter unmount, and when they re-mount cmdk doesn't re-include them until the next keystroke,
      // so search only appeared to react to added letters. Disabling it makes our memo the sole filter.
      shouldFilter={false}
      className={`relative overflow-visible bg-white ${disabled ? "cursor-not-allowed opacity-50" : ""}`}>
      <div
        ref={containerRef}
        className={cn(
          `border-input ring-offset-background group rounded-md border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-offset-2`,
          disabled ? "pointer-events-none" : "focus-within:ring-ring",
          containerClassName ?? ""
        )}>
        <div className="flex flex-wrap gap-1">
          {/* Each chip reads its option as currently passed, so a renamed label shows without reselecting. */}
          {selected
            .map((chosen) => options.find((o) => o.value === chosen.value) ?? chosen)
            .map((option) => (
              <Badge
                key={option.value}
                className="max-w-full rounded-md"
                title={option.description ?? option.label}>
                {option.icon ? (
                  <span className="mr-1 inline-flex shrink-0 items-center">{option.icon}</span>
                ) : null}
                <span className="truncate">{option.label}</span>
                {disabled ? null : option.badgeAction}
                {readOnly || option.locked ? null : (
                  <button
                    type="button"
                    aria-label={t("common.remove_item", { item: option.label })}
                    className="ring-offset-background ml-1 rounded-full outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        handleUnselect(option);
                      }
                    }}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={() => handleUnselect(option)}>
                    <X className="text-muted-foreground hover:text-foreground size-3" />
                  </button>
                )}
              </Badge>
            ))}
          {readOnly ? null : (
            <CommandPrimitive.Input
              ref={inputRef}
              {...NO_AUTOFILL_PROPS}
              id={inputId}
              aria-labelledby={ariaLabelledBy}
              maxLength={inputMaxLength}
              value={inputValue}
              onValueChange={handleInputChange}
              onPaste={handlePaste}
              onBlur={() => setOpen(false)}
              onFocus={() => setOpen(true)}
              placeholder={placeholder}
              disabled={disabled}
              className="placeholder:text-muted-foreground h-5 flex-1 border-0 bg-transparent pl-2 text-sm outline-hidden"
            />
          )}
        </div>
      </div>
      {isDropdownVisible &&
        position &&
        globalThis.window !== undefined &&
        portalContainer &&
        createPortal(
          <div
            className="fixed z-100"
            style={{
              top: `${position.top}px`,
              left: `${position.left}px`,
              width: `${position.width}px`,
            }}>
            <CommandList className="max-h-none overflow-visible border-0">
              <div className="text-popover-foreground max-h-64 w-full overflow-auto rounded-md border border-slate-300 bg-white shadow-md outline-hidden animate-in">
                {optionGroups.map((group) => (
                  <CommandGroup
                    key={group.key}
                    heading={
                      group.label ? (
                        <span className="flex items-center gap-2">
                          {group.icon ? (
                            <span className="inline-flex size-5 items-center justify-center rounded-md bg-slate-100 text-slate-500">
                              {group.icon}
                            </span>
                          ) : null}
                          {group.label}
                        </span>
                      ) : undefined
                    }>
                    {group.options.map((option) => (
                      <CommandItem
                        key={option.value}
                        disabled={option.disabled}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onSelect={() => handleSelect(option)}
                        className={cn(
                          "items-start gap-2",
                          option.disabled ? "cursor-not-allowed" : "cursor-pointer"
                        )}>
                        {option.icon ? (
                          <span className="mt-0.5 inline-flex items-center">{option.icon}</span>
                        ) : null}
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-slate-900">{option.label}</span>
                          {option.description ? (
                            <span className="mt-0.5 text-xs font-normal text-slate-400">
                              {option.description}
                            </span>
                          ) : null}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
                {!hasEntries && emptyMessage ? (
                  <p className="px-3 py-2.5 text-sm text-slate-500">{emptyMessage}</p>
                ) : null}
                {createCandidate ? (
                  <CommandGroup>
                    <CommandItem
                      key={`create-${createCandidate.value}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onSelect={() => handleSelect(createCandidate)}
                      className="cursor-pointer items-start gap-2">
                      <PlusIcon className="mt-0.5 size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                      <span className="truncate text-slate-900">
                        {t("common.tags_field.add_new_value", { value: createCandidate.value })}
                      </span>
                    </CommandItem>
                  </CommandGroup>
                ) : null}
              </div>
            </CommandList>
          </div>,
          portalContainer
        )}
    </Command>
  );
}

"use client";

import { type ReactNode, createContext, useContext, useEffect, useRef } from "react";
import type { TStylingColorKey } from "@formbricks/types/dark-palette";

interface TColorFieldAttention {
  /** The line under each warned field in the appearance being edited, e.g. "3.4 : 1 on the card". */
  messages: Partial<Record<TStylingColorKey, string>>;
  /** The field a warning entry asked to focus. */
  focusKey: TStylingColorKey | null;
  /** Called once that field has focus, so the request is handled once. */
  onFocused: () => void;
}

const ColorFieldAttentionContext = createContext<TColorFieldAttention | null>(null);

/**
 * Lets a contrast warning mark color fields (amber border and its ratio) and move focus to one, without
 * every styling card passing it down. Without a provider the fields render as before.
 */
export const ColorFieldAttentionProvider = ({
  children,
  ...value
}: Readonly<TColorFieldAttention & { children: ReactNode }>) => (
  <ColorFieldAttentionContext.Provider value={value}>{children}</ColorFieldAttentionContext.Provider>
);

/** The field a warning entry asked to focus, for containers that must open first. */
export const useColorFieldFocusKey = (): TStylingColorKey | null =>
  useContext(ColorFieldAttentionContext)?.focusKey ?? null;

/**
 * A color field's warning line, and a ref for its wrapper: when a warning entry asks for this field, its
 * input gets focus as soon as it is rendered (also when its panel or section opens for it).
 */
export const useColorFieldAttention = (key: TStylingColorKey | undefined) => {
  const attention = useContext(ColorFieldAttentionContext);
  const ref = useRef<HTMLDivElement>(null);
  const shouldFocus = attention !== null && key !== undefined && attention.focusKey === key;
  const onFocused = attention?.onFocused;

  useEffect(() => {
    if (!shouldFocus) return;
    const input = ref.current?.querySelector("input");
    if (!input) return;
    input.focus();
    input.scrollIntoView?.({ block: "center" });
    onFocused?.();
  }, [shouldFocus, onFocused]);

  return { ref, message: key ? attention?.messages[key] : undefined };
};

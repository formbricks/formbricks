"use client";

import { useDebouncedValue } from "@/lib/use-debounced-value";
import type { TKitContrastWarning } from "../../lib/contrast";
import { useContrastFieldMessage } from "./kit-contrast-warning";

/** Long enough to outlast a drag in the color picker, as the survey's dark contrast warnings wait. */
const CONTRAST_SETTLE_MS = 400;

type TContrastMessageWarning = Pick<TKitContrastWarning, "ratio" | "minimum" | "direction" | "against"> & {
  key: string;
};

/**
 * The contrast warnings of the kit editor's Style or Email tab once the colors rest, and the line each
 * warned field shows ("3.4 : 1 on the card, needs 4.5 : 1. Make it darker."). Recomputed on every picker
 * move, a warning crossing its threshold would appear and vanish mid-drag. Debounced as a string, not the
 * array: callers hand over a new array every render, which would never settle.
 *
 * `isShown` picks the warnings that get a field line (the Style tab's current appearance); `warnings` keeps
 * them all.
 */
export const useContrastMessages = <TWarning extends TContrastMessageWarning>(
  warnings: readonly TWarning[],
  isShown: (warning: TWarning) => boolean = () => true
): { warnings: TWarning[]; messages: Partial<Record<TWarning["key"], string>> } => {
  const settled = useDebouncedValue(JSON.stringify(warnings), CONTRAST_SETTLE_MS);
  const getFieldMessage = useContrastFieldMessage();
  const settledWarnings = JSON.parse(settled) as TWarning[];
  const messages = Object.fromEntries(
    settledWarnings.filter(isShown).map((warning) => [warning.key, getFieldMessage(warning)])
  ) as Partial<Record<TWarning["key"], string>>;
  return { warnings: settledWarnings, messages };
};

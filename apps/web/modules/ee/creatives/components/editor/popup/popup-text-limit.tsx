"use client";

import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

/** The share of a cap from which the count shows: far below it, a count is noise. */
const SHOW_FROM = 0.8;

/** Whether `PopupTextLimit` draws anything for a text of `length`; an input points at it only then. */
export const showsPopupTextLimit = (length: number, max: number): boolean => length >= max * SHOW_FROM;

/**
 * "{count}/{max}" under a capped plain text once it nears its cap, as the rich text editor counts a Text.
 * The input stops at the cap (`maxLength`), so at the cap the line says so instead of cutting silently.
 */
export const PopupTextLimit = ({
  id,
  length,
  max,
}: Readonly<{ id?: string; length: number; max: number }>) => {
  const { t } = useTranslation();
  if (!showsPopupTextLimit(length, max)) return null;
  const isAtLimit = length >= max;
  return (
    <p id={id} className={cn("mt-1 text-xs tabular-nums", isAtLimit ? "text-amber-700" : "text-slate-500")}>
      {isAtLimit
        ? t("workspace.creatives.popup.text_at_limit", { max })
        : t("common.character_count", { count: length, max })}
    </p>
  );
};
